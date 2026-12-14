"""Ledger endpoints: browse every record, cash insights, and the internal hooks that
action-service calls to carry out an approved action."""

from __future__ import annotations

import datetime as dt
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from finsight_common.auth import Principal, require_scopes
from finsight_common.db import Database
from finsight_common.errors import ConflictError, NotFoundError
from reconciliation_service.ledger import (
    cash_insights,
    days_to_pay,
    ledger_filters,
    open_minor,
    status_of,
    totals_query,
)
from reconciliation_service.models import Match, ReconciliationRun, StoredRecord

CanRead = Annotated[Principal, Depends(require_scopes("transactions:read"))]
CanApprove = Annotated[Principal, Depends(require_scopes("actions:approve"))]
CanRequest = Annotated[Principal, Depends(require_scopes("actions:execute"))]
Status = Literal["open", "partially_paid", "paid", "matched", "unmatched", "recorded"]


class LedgerRecord(BaseModel):
    id: str
    type: str
    direction: str
    source: str | None = None
    occurred_at: dt.datetime
    counterparty: str | None = None
    counterparty_id: str | None = None
    reference: str | None = None
    description: str | None = None
    amount_minor: int
    open_minor: int = Field(description="Still owed; 0 for anything but an unpaid invoice.")
    currency: str
    status: Status
    flagged: bool


class LedgerTotals(BaseModel):
    currency: str
    count: int
    money_in_minor: int
    money_out_minor: int
    invoiced_minor: int
    open_minor: int


class LedgerPage(BaseModel):
    items: list[LedgerRecord]
    total: int
    limit: int
    offset: int
    totals: list[LedgerTotals]


class LinkedRecord(BaseModel):
    match_id: str
    record: LedgerRecord
    match_type: str
    confidence: float
    explanation: str
    status: str


class Settlement(BaseModel):
    at: dt.datetime
    by: str | None = None
    note: str | None = None


class LedgerDetail(LedgerRecord):
    ingestion_id: str
    original_row: dict
    settled: Settlement | None = None
    flag: Settlement | None = None
    linked: list[LinkedRecord]


class MonthPoint(BaseModel):
    month: str
    invoiced_minor: int
    money_in_minor: int
    money_out_minor: int


class AgingBucket(BaseModel):
    bucket: str
    open_minor: int
    invoices: int


class Debtor(BaseModel):
    name: str
    open_minor: int
    invoices: int
    oldest_days: int


class CashInsights(BaseModel):
    currencies: list[str] = Field(description="Every currency in the books, most used first.")
    currency: str | None
    as_of: dt.date
    invoiced_minor: int = 0
    collected_minor: int = 0
    open_minor: int = 0
    open_over_30_days_minor: int = 0
    money_in_minor: int = 0
    money_out_minor: int = 0
    collection_rate: float | None = None
    average_days_to_pay: float | None = None
    monthly: list[MonthPoint] = Field(default_factory=list)
    aging: list[AgingBucket] = Field(default_factory=list)
    top_debtors: list[Debtor] = Field(default_factory=list)


class NoteBody(BaseModel):
    note: str | None = Field(default=None, max_length=500)


def _fields(r: StoredRecord) -> dict:
    return {
        "id": r.id,
        "type": r.type,
        "direction": r.direction or "unknown",
        "source": r.source,
        "occurred_at": r.occurred_at,
        "counterparty": r.counterparty_name or r.counterparty,
        "counterparty_id": r.counterparty_id,
        "reference": r.reference,
        "description": r.description,
        "amount_minor": r.amount_minor,
        "open_minor": open_minor(r),
        "currency": r.currency,
        "status": status_of(r),
        "flagged": r.flagged_at is not None,
    }


async def _record(
    session: AsyncSession, principal: Principal, record_id: str, *, lock: bool = False
) -> StoredRecord:
    r = await session.get(StoredRecord, record_id, with_for_update=lock)
    if r is None or r.tenant_id != principal.tenant_id:
        raise NotFoundError("transaction not found")
    return r


async def _latest_run_id(session: AsyncSession, tenant_id: str) -> str | None:
    return (
        await session.execute(
            select(ReconciliationRun.id)
            .where(ReconciliationRun.tenant_id == tenant_id)
            .order_by(ReconciliationRun.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def currencies_of(session: AsyncSession, tenant_id: str) -> list[str]:
    """Every currency in the books, most used first."""
    return list(
        (
            await session.execute(
                select(StoredRecord.currency)
                .where(StoredRecord.tenant_id == tenant_id)
                .group_by(StoredRecord.currency)
                .order_by(func.count().desc(), StoredRecord.currency)
            )
        ).scalars()
    )


async def matched_pairs(session: AsyncSession, tenant_id: str) -> list[tuple[str, list[str]]]:
    """(payment, its invoices) from the latest run, leaving out rejected matches."""
    run_id = await _latest_run_id(session, tenant_id)
    rows = await session.execute(
        select(Match.payment_id, Match.invoice_ids).where(
            Match.run_id == run_id, Match.status != "rejected"
        )
    )
    return [(pid, iids or []) for pid, iids in rows.all()]


def build_router(db: Database) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/transactions", response_model=LedgerPage, tags=["transactions"])
    async def list_transactions(
        principal: CanRead,
        q: Annotated[
            str | None, Query(max_length=100, description="Customer, reference or text")
        ] = None,
        type: Annotated[str | None, Query(max_length=32)] = None,
        status: Annotated[list[Status] | None, Query(description="Repeat for several")] = None,
        currency: Annotated[str | None, Query(min_length=3, max_length=3)] = None,
        flagged: bool | None = None,
        date_from: Annotated[dt.date | None, Query(alias="from")] = None,
        date_to: Annotated[dt.date | None, Query(alias="to")] = None,
        sort: Literal["newest", "oldest", "largest", "smallest"] = "newest",
        limit: Annotated[int, Query(ge=1, le=500)] = 50,
        offset: Annotated[int, Query(ge=0)] = 0,
    ) -> LedgerPage:
        """Every record in the books, filtered, with per-currency totals for the whole filter."""
        where = ledger_filters(
            principal.tenant_id,
            q=q,
            type_=type,
            statuses=status or (),
            currency=currency,
            flagged=flagged,
            date_from=date_from,
            date_to=date_to,
        )
        order = {
            "newest": StoredRecord.occurred_at.desc(),
            "oldest": StoredRecord.occurred_at.asc(),
            "largest": StoredRecord.amount_minor.desc(),
            "smallest": StoredRecord.amount_minor.asc(),
        }[sort]
        async with db.session() as session:
            rows = (
                (
                    await session.execute(
                        select(StoredRecord)
                        .where(*where)
                        .order_by(order, StoredRecord.id)
                        .limit(limit)
                        .offset(offset)
                    )
                )
                .scalars()
                .all()
            )
            totals = [
                LedgerTotals(
                    currency=cur,
                    count=n,
                    money_in_minor=int(money_in),
                    money_out_minor=int(money_out),
                    invoiced_minor=int(invoiced),
                    open_minor=int(owed),
                )
                for cur, n, money_in, money_out, invoiced, owed in (
                    await session.execute(totals_query(where))
                ).all()
            ]
        return LedgerPage(
            items=[LedgerRecord(**_fields(r)) for r in rows],
            total=sum(t.count for t in totals),
            limit=limit,
            offset=offset,
            totals=totals,
        )

    # Declared before /{record_id} so "insights" is never read as a record id.
    @router.get("/v1/transactions/insights", response_model=CashInsights, tags=["transactions"])
    async def insights(
        principal: CanRead,
        currency: Annotated[str | None, Query(min_length=3, max_length=3)] = None,
        months: Annotated[int, Query(ge=1, le=24)] = 6,
    ) -> CashInsights:
        """Invoiced vs received by month, how old unpaid invoices are, and who owes the most."""
        today = dt.datetime.now(dt.UTC).date()
        tenant = StoredRecord.tenant_id == principal.tenant_id
        async with db.session() as session:
            currencies = await currencies_of(session, principal.tenant_id)
            chosen = currency.upper() if currency else (currencies[0] if currencies else None)
            if chosen is None:
                return CashInsights(currencies=[], currency=None, as_of=today)
            # Only the needed columns, without the original rows. Aggregating in Python keeps
            # the rules in one tested place; move to SQL if a workspace outgrows ~200k records.
            rows = (
                await session.execute(
                    select(
                        StoredRecord.id,
                        StoredRecord.type,
                        StoredRecord.direction,
                        StoredRecord.amount_minor,
                        StoredRecord.applied_minor,
                        StoredRecord.matched,
                        StoredRecord.counterparty,
                        StoredRecord.counterparty_name,
                        StoredRecord.occurred_at,
                    ).where(tenant, StoredRecord.currency == chosen)
                )
            ).all()
            pairs = await matched_pairs(session, principal.tenant_id)
        waits = list(days_to_pay({r.id: r.occurred_at for r in rows}, pairs).values())
        return CashInsights(
            currencies=currencies,
            currency=chosen,
            as_of=today,
            **cash_insights(rows, today=today, months=months, days_to_pay=waits),
        )

    @router.get("/v1/transactions/{record_id}", response_model=LedgerDetail, tags=["transactions"])
    async def get_transaction(record_id: str, principal: CanRead) -> LedgerDetail:
        """One record, the original row it came from, and what it was matched with."""
        async with db.session() as session:
            r = await _record(session, principal, record_id)
            run_id = await _latest_run_id(session, principal.tenant_id)
            matches = [
                m
                for m in (
                    await session.execute(
                        select(Match).where(
                            Match.run_id == run_id,
                            Match.tenant_id == principal.tenant_id,
                            or_(
                                Match.payment_id == record_id,
                                Match.invoice_id == record_id,
                                Match.match_type == "split",  # its other invoices are in JSON
                            ),
                        )
                    )
                )
                .scalars()
                .all()
                if record_id in (m.payment_id, *(m.invoice_ids or [m.invoice_id]))
            ]
            linked_ids = {
                i
                for m in matches
                for i in (m.payment_id, *(m.invoice_ids or [m.invoice_id]))
                if i != record_id
            }
            others = {
                o.id: o
                for o in (
                    await session.execute(
                        select(StoredRecord).where(
                            StoredRecord.id.in_(linked_ids),
                            StoredRecord.tenant_id == principal.tenant_id,
                        )
                    )
                ).scalars()
            }
        return LedgerDetail(
            **_fields(r),
            ingestion_id=r.ingestion_id,
            original_row=r.raw or {},
            settled=Settlement(at=r.settled_at, by=r.settled_by, note=r.settled_note)
            if r.settled_at
            else None,
            flag=Settlement(at=r.flagged_at, by=r.flagged_by, note=r.flag_reason)
            if r.flagged_at
            else None,
            linked=[
                LinkedRecord(
                    match_id=m.id,
                    record=LedgerRecord(**_fields(others[i])),
                    match_type=m.match_type,
                    confidence=m.confidence,
                    explanation=m.explanation,
                    status=m.status,
                )
                for m in matches
                for i in (m.payment_id, *(m.invoice_ids or [m.invoice_id]))
                if i != record_id and i in others
            ],
        )

    # --- internal: carrying out approved actions -------------------------------------------
    # Not routed by the gateway, so only reachable on the private network. The caller's own
    # token still decides the workspace and the permission.

    @router.post("/internal/records/{record_id}/settle", include_in_schema=False)
    async def settle(record_id: str, body: NoteBody, principal: CanApprove) -> LedgerRecord:
        async with db.session() as session:
            r = await _record(session, principal, record_id, lock=True)
            if r.type != "invoice":
                raise ConflictError("only an invoice can be marked as paid")
            if r.settled_at is None:  # repeating a settlement is harmless
                if r.matched:
                    raise ConflictError("this invoice is already paid")
                r.matched = True
                r.settled_at = dt.datetime.now(dt.UTC)
                r.settled_by = principal.subject
                r.settled_note = body.note
        return LedgerRecord(**_fields(r))

    @router.post("/internal/records/{record_id}/reopen", include_in_schema=False)
    async def reopen(record_id: str, body: NoteBody, principal: CanApprove) -> LedgerRecord:
        async with db.session() as session:
            r = await _record(session, principal, record_id, lock=True)
            if r.settled_at is None:
                raise ConflictError("only an invoice that was marked as paid can be reopened")
            r.settled_at = r.settled_by = r.settled_note = None
            r.matched = r.applied_minor >= r.amount_minor
        return LedgerRecord(**_fields(r))

    @router.post("/internal/records/{record_id}/flag", include_in_schema=False)
    async def flag(record_id: str, body: NoteBody, principal: CanRequest) -> LedgerRecord:
        async with db.session() as session:
            r = await _record(session, principal, record_id, lock=True)
            r.flagged_at = dt.datetime.now(dt.UTC)
            r.flagged_by = principal.subject
            r.flag_reason = body.note
        return LedgerRecord(**_fields(r))

    @router.post("/internal/records/{record_id}/unflag", include_in_schema=False)
    async def unflag(record_id: str, body: NoteBody, principal: CanRequest) -> LedgerRecord:
        async with db.session() as session:
            r = await _record(session, principal, record_id, lock=True)
            r.flagged_at = r.flagged_by = r.flag_reason = None
        return LedgerRecord(**_fields(r))

    return router
