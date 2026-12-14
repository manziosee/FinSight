"""Customers and suppliers: what each one owes, how fast they pay, and their statement."""

from __future__ import annotations

import datetime as dt
from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field
from sqlalchemy import select

from finsight_common.db import Database
from finsight_common.errors import NotFoundError
from reconciliation_service.ledger import (
    DOCUMENT_TYPES,
    counterparty_directory,
    counterparty_keys,
    open_minor,
    status_of,
)
from reconciliation_service.ledger_api import (
    AgingBucket,
    CanRead,
    Status,
    currencies_of,
    matched_pairs,
)
from reconciliation_service.models import StoredRecord

Currency = Annotated[str | None, Query(min_length=3, max_length=3)]

# Only what the directory adds up, without the original rows.
_COLUMNS = (
    StoredRecord.id,
    StoredRecord.type,
    StoredRecord.direction,
    StoredRecord.amount_minor,
    StoredRecord.applied_minor,
    StoredRecord.matched,
    StoredRecord.counterparty,
    StoredRecord.counterparty_name,
    StoredRecord.occurred_at,
    StoredRecord.reference,
    StoredRecord.description,
)


class Counterparty(BaseModel):
    key: str = Field(description="Identifies the counterparty; pass it to the statement.")
    name: str
    invoices: int
    invoiced_minor: int
    open_invoices: int
    open_minor: int = Field(description="Still owed to you.")
    open_over_30_days_minor: int
    oldest_days: int | None = Field(description="Age of the oldest unpaid invoice.")
    aging: list[AgingBucket]
    average_days_to_pay: float | None
    money_in_minor: int
    money_out_minor: int
    last_payment_at: dt.datetime | None


class CounterpartyPage(BaseModel):
    currencies: list[str]
    currency: str | None
    as_of: dt.date
    items: list[Counterparty] = Field(default_factory=list)
    total: int = 0
    limit: int
    offset: int
    owing: int = Field(default=0, description="How many owe you money, before any filter.")
    open_minor: int = 0
    open_over_30_days_minor: int = 0
    unnamed_open_minor: int = Field(
        default=0, description="Owed on invoices that don't say who the customer is."
    )


class StatementLine(BaseModel):
    id: str
    occurred_at: dt.datetime
    reference: str | None
    description: str | None
    amount_minor: int
    paid_minor: int
    open_minor: int
    age_days: int
    status: Status


class StatementPayment(BaseModel):
    id: str
    occurred_at: dt.datetime
    reference: str | None
    description: str | None
    amount_minor: int


class Statement(BaseModel):
    currency: str
    as_of: dt.date
    counterparty: Counterparty
    invoices: list[StatementLine] = Field(description="Oldest first.")
    payments: list[StatementPayment] = Field(description="Received from them, newest first.")


def build_router(db: Database) -> APIRouter:
    router = APIRouter(tags=["counterparties"])

    async def load(tenant_id: str, currency: str | None):
        """(currencies, chosen currency, its records, matched pairs) for a workspace."""
        async with db.session() as session:
            currencies = await currencies_of(session, tenant_id)
            chosen = currency.upper() if currency else (currencies[0] if currencies else None)
            rows = (
                await session.execute(
                    select(*_COLUMNS).where(
                        StoredRecord.tenant_id == tenant_id, StoredRecord.currency == chosen
                    )
                )
            ).all()
            return currencies, chosen, rows, await matched_pairs(session, tenant_id)

    @router.get("/v1/counterparties", response_model=CounterpartyPage)
    async def list_counterparties(
        principal: CanRead,
        q: Annotated[str | None, Query(max_length=100, description="Part of a name")] = None,
        currency: Currency = None,
        owing: Annotated[bool, Query(description="Only those who owe you money")] = False,
        limit: Annotated[int, Query(ge=1, le=500)] = 50,
        offset: Annotated[int, Query(ge=0)] = 0,
    ) -> CounterpartyPage:
        """Everyone you trade with in one currency, the largest amount owed first."""
        today = dt.datetime.now(dt.UTC).date()
        currencies, chosen, rows, pairs = await load(principal.tenant_id, currency)
        everyone = counterparty_directory(rows, pairs, today=today)
        unnamed = everyone.pop("", None)
        words = (q or "").casefold().split()
        found = sorted(
            (
                p
                for p in everyone.values()
                if (p["open_minor"] or not owing)
                and all(w in p["name"].casefold() or w in p["key"] for w in words)
            ),
            key=lambda p: (-p["open_minor"], p["name"].casefold(), p["key"]),
        )
        return CounterpartyPage(
            currencies=currencies,
            currency=chosen,
            as_of=today,
            items=[Counterparty(**p) for p in found[offset : offset + limit]],
            total=len(found),
            limit=limit,
            offset=offset,
            owing=sum(1 for p in everyone.values() if p["open_minor"]),
            open_minor=sum(p["open_minor"] for p in everyone.values()),
            open_over_30_days_minor=sum(p["open_over_30_days_minor"] for p in everyone.values()),
            unnamed_open_minor=unnamed["open_minor"] if unnamed else 0,
        )

    # The key is a query parameter because names may hold spaces, slashes or accents.
    @router.get("/v1/counterparties/statement", response_model=Statement)
    async def statement(
        principal: CanRead,
        key: Annotated[str, Query(min_length=1, max_length=255)],
        currency: Currency = None,
    ) -> Statement:
        """Every invoice for one customer, what was paid on it, and what is still owed."""
        today = dt.datetime.now(dt.UTC).date()
        _, chosen, rows, pairs = await load(principal.tenant_id, currency)
        party = counterparty_directory(rows, pairs, today=today).get(key)
        if party is None or chosen is None:
            raise NotFoundError("no records for this customer in this currency")
        keys = counterparty_keys(rows, pairs)
        theirs = sorted((r for r in rows if keys[r.id] == key), key=lambda r: (r.occurred_at, r.id))
        return Statement(
            currency=chosen,
            as_of=today,
            counterparty=Counterparty(**party),
            invoices=[
                StatementLine(
                    id=r.id,
                    occurred_at=r.occurred_at,
                    reference=r.reference,
                    description=r.description,
                    amount_minor=r.amount_minor,
                    paid_minor=r.amount_minor - open_minor(r),
                    open_minor=open_minor(r),
                    age_days=max(0, (today - r.occurred_at.date()).days),
                    status=status_of(r),
                )
                for r in theirs
                if r.type == "invoice"
            ],
            payments=[
                StatementPayment(
                    id=r.id,
                    occurred_at=r.occurred_at,
                    reference=r.reference,
                    description=r.description,
                    amount_minor=r.amount_minor,
                )
                for r in reversed(theirs)
                if r.type not in DOCUMENT_TYPES and r.direction != "outbound"
            ],
        )

    return router
