"""The customer directory and statements."""

from __future__ import annotations

import datetime as dt

import httpx
import pytest
from fastapi import FastAPI
from reconciliation_service.counterparties_api import build_router
from reconciliation_service.models import Match, ReconciliationRun, StoredRecord

from finsight_common.auth import Principal, get_principal
from finsight_common.db import Database
from finsight_common.errors import install_exception_handlers

NOW = dt.datetime.now(dt.UTC)


def _rec(id_: str, type_: str, amount: int, party: str | None, age: int, **kw) -> StoredRecord:
    base = {
        "tenant_id": "t1",
        "currency": "RWF",
        "counterparty": party,
        "counterparty_name": party.title() if party else None,
        "occurred_at": NOW - dt.timedelta(days=age),
        "ingestion_id": "ing",
        "direction": "inbound",
        "applied_minor": 0,
        "matched": False,
        "raw": {},
    }
    return StoredRecord(id=id_, type=type_, amount_minor=amount, **{**base, **kw})


def _match(id_: str, payment: str, invoice: str, status: str = "auto") -> Match:
    return Match(
        id=id_,
        run_id="run1",
        tenant_id="t1",
        payment_id=payment,
        invoice_id=invoice,
        invoice_ids=[invoice],
        confidence=0.9,
        explanation="",
        status=status,
    )


@pytest.fixture
async def api(tmp_path):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/parties.db")
    await db.create_all()
    async with db.session() as s:
        s.add_all(
            [
                _rec("k1", "invoice", 1000, "kigali foods", 40, matched=True, applied_minor=1000),
                _rec("k2", "invoice", 500, "kigali foods", 95, applied_minor=200),
                _rec("k3", "invoice", 50, "kigali foods", 3),
                _rec("u1", "invoice", 900, "umoja/café", 10),
                _rec("s1", "payout", 70, "rent co", 5, direction="outbound"),
                _rec("x1", "invoice", 33, None, 5),
                # A bank line that spells the customer differently, and one with no name
                _rec("p1", "payment", 1000, "kgl foods ltd", 30),
                _rec("p2", "payment", 200, None, 20),
                _rec("p3", "payment", 11, "umoja/café", 1),
                _rec("usd", "invoice", 5, "umoja/café", 1, currency="USD"),
                _rec("other", "invoice", 1, "kigali foods", 1, tenant_id="t2"),
                ReconciliationRun(id="run1", tenant_id="t1"),
                _match("m1", "p1", "k1"),
                _match("m2", "p2", "k2"),
                _match("m3", "p3", "k3", status="rejected"),
            ]
        )
    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(build_router(db))
    who = {"p": Principal("alice", "t1", {"transactions:read"})}
    app.dependency_overrides[get_principal] = lambda: who["p"]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://t"
    ) as client:
        client.who = who  # type: ignore[attr-defined]
        yield client
    await db.dispose()


async def test_directory_puts_the_biggest_debt_first(api) -> None:
    body = (await api.get("/v1/counterparties")).json()
    assert body["currencies"] == ["RWF", "USD"] and body["currency"] == "RWF"
    # p1's own spelling is not a separate customer: it paid Kigali Foods' invoice
    assert [p["key"] for p in body["items"]] == ["umoja/café", "kigali foods", "rent co"]
    assert body["total"] == 3 and body["owing"] == 2
    assert body["open_minor"] == 900 + 300 + 50
    assert body["open_over_30_days_minor"] == 300
    assert body["unnamed_open_minor"] == 33

    kigali = body["items"][1]
    assert kigali["name"] == "Kigali Foods"
    assert (kigali["invoices"], kigali["invoiced_minor"]) == (3, 1550)
    assert (kigali["open_invoices"], kigali["open_minor"]) == (2, 350)
    assert kigali["oldest_days"] == 95
    assert [a["open_minor"] for a in kigali["aging"]] == [50, 0, 0, 300]
    assert kigali["money_in_minor"] == 1200
    assert kigali["average_days_to_pay"] == 42.5  # 10 days and 75 days
    assert kigali["last_payment_at"].startswith((NOW - dt.timedelta(days=20)).date().isoformat())
    # a rejected match says nothing about how fast someone pays
    assert body["items"][0]["average_days_to_pay"] is None
    assert body["items"][2]["money_out_minor"] == 70


async def test_directory_filters_and_pages(api) -> None:
    async def keys(**params) -> list[str]:
        body = (await api.get("/v1/counterparties", params=params)).json()
        assert body["open_minor"] >= 5  # the headline never depends on the filter
        return [p["key"] for p in body["items"]]

    assert await keys(q="FOODS kig") == ["kigali foods"]
    assert await keys(owing=True) == ["umoja/café", "kigali foods"]
    assert await keys(limit=1, offset=1) == ["kigali foods"]
    assert await keys(currency="usd") == ["umoja/café"]


async def test_statement_adds_up(api) -> None:
    resp = await api.get("/v1/counterparties/statement", params={"key": "kigali foods"})
    body = resp.json()
    assert [i["id"] for i in body["invoices"]] == ["k2", "k1", "k3"]
    assert [i["status"] for i in body["invoices"]] == ["partially_paid", "paid", "open"]
    assert [i["paid_minor"] for i in body["invoices"]] == [200, 1000, 0]
    assert sum(i["open_minor"] for i in body["invoices"]) == body["counterparty"]["open_minor"]
    assert [p["id"] for p in body["payments"]] == ["p2", "p1"]
    assert (
        sum(p["amount_minor"] for p in body["payments"]) == body["counterparty"]["money_in_minor"]
    )
    slash = await api.get(
        "/v1/counterparties/statement", params={"key": "umoja/café", "currency": "USD"}
    )
    assert slash.json()["counterparty"]["open_minor"] == 5


async def test_stays_inside_the_workspace(api) -> None:
    async def status(key: str) -> int:
        return (await api.get("/v1/counterparties/statement", params={"key": key})).status_code

    assert await status("nobody") == 404
    api.who["p"] = Principal("new", "empty", {"transactions:read"})
    empty = (await api.get("/v1/counterparties")).json()
    assert empty["items"] == [] and empty["currency"] is None
    assert await status("kigali foods") == 404
    api.who["p"] = Principal("eve", "t1", {"graph:read"})
    assert (await api.get("/v1/counterparties")).status_code == 403
