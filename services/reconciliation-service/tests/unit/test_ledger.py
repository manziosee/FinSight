"""The ledger: statuses, filters, totals, insights, and the internal action hooks."""

from __future__ import annotations

import datetime as dt

import httpx
import pytest
from fastapi import FastAPI
from reconciliation_service.ledger import cash_insights, corrected_date, facts_from_raw
from reconciliation_service.ledger_api import build_router
from reconciliation_service.models import Match, ReconciliationRun, StoredRecord

from finsight_common.auth import Principal, get_principal
from finsight_common.db import Database
from finsight_common.errors import install_exception_handlers

DAY = dt.datetime(2026, 12, 1, 9, 0, tzinfo=dt.UTC)
APPROVER = {"transactions:read", "actions:execute", "actions:approve"}


def _rec(id_: str, type_: str, amount: int, **kw) -> StoredRecord:
    base = {
        "tenant_id": "t1",
        "currency": "RWF",
        "reference": None,
        "counterparty": None,
        "occurred_at": DAY,
        "ingestion_id": "ing",
        "direction": "inbound",
        "applied_minor": 0,
        "matched": False,
        "raw": {},
    }
    return StoredRecord(id=id_, type=type_, amount_minor=amount, **{**base, **kw})


@pytest.fixture
async def api(tmp_path):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/ledger.db")
    await db.create_all()
    async with db.session() as s:
        s.add_all(
            [
                # 30 million RWF: would overflow a 32-bit amount column
                _rec(
                    "inv1",
                    "invoice",
                    3_000_000_000,
                    reference="INV-440",
                    counterparty="kigalifoods",
                    counterparty_name="Kigali Foods",
                ),
                _rec(
                    "inv2",
                    "invoice",
                    1000,
                    applied_minor=400,
                    reference="INV-441",
                    occurred_at=DAY - dt.timedelta(days=45),
                ),
                _rec("inv3", "invoice", 500, matched=True, applied_minor=500),
                _rec("pay1", "payment", 500, matched=True, occurred_at=DAY + dt.timedelta(days=4)),
                _rec("pay2", "payment", 70, description="50% deposit"),
                _rec("fee1", "fee", 20, direction="outbound"),
                _rec("usd1", "payment", 9, currency="USD"),
                _rec("other", "invoice", 1, tenant_id="t2"),
                ReconciliationRun(id="run1", tenant_id="t1"),
                Match(
                    id="m1",
                    run_id="run1",
                    tenant_id="t1",
                    payment_id="pay1",
                    invoice_id="inv3",
                    invoice_ids=["inv3"],
                    confidence=0.97,
                    explanation="same amount",
                    status="auto",
                ),
            ]
        )
    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(build_router(db))
    who = {"p": Principal("alice", "t1", set(APPROVER))}
    app.dependency_overrides[get_principal] = lambda: who["p"]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://t"
    ) as client:
        client.who = who  # type: ignore[attr-defined]
        yield client
    await db.dispose()


async def _ids(api, **params) -> set[str]:
    resp = await api.get("/v1/transactions", params=params)
    assert resp.status_code == 200, resp.text
    return {r["id"] for r in resp.json()["items"]}


async def test_lists_only_this_workspace_with_statuses(api) -> None:
    body = (await api.get("/v1/transactions")).json()
    status = {r["id"]: r["status"] for r in body["items"]}
    assert status == {
        "inv1": "open",
        "inv2": "partially_paid",
        "inv3": "paid",
        "pay1": "matched",
        "pay2": "unmatched",
        "fee1": "recorded",
        "usd1": "unmatched",
    }
    assert body["total"] == 7
    rwf = next(t for t in body["totals"] if t["currency"] == "RWF")
    assert rwf == {
        "currency": "RWF",
        "count": 6,
        "money_in_minor": 570,
        "money_out_minor": 20,
        "invoiced_minor": 3_000_001_500,
        "open_minor": 3_000_000_600,
    }


async def test_filters_search_and_paging(api) -> None:
    assert await _ids(api, q="kigali 440") == {"inv1"}
    assert await _ids(api, q="50%") == {"pay2"}  # % is text, not a wildcard
    assert await _ids(api, status=["open", "partially_paid"]) == {"inv1", "inv2"}
    assert await _ids(api, type="fee") == {"fee1"}
    assert await _ids(api, currency="usd") == {"usd1"}
    assert await _ids(api, **{"to": "2026-11-30"}) == {"inv2"}
    assert "pay1" in await _ids(api, **{"from": "2026-12-05", "to": "2026-12-05"})
    first = (await api.get("/v1/transactions", params={"limit": 3, "sort": "largest"})).json()
    assert first["total"] == 7 and [r["id"] for r in first["items"]][:2] == ["inv1", "inv2"]
    rest = (
        await api.get("/v1/transactions", params={"limit": 50, "offset": 3, "sort": "largest"})
    ).json()
    assert len(rest["items"]) == 4
    assert (await api.get("/v1/transactions", params={"status": "nope"})).status_code == 422


async def test_detail_shows_what_it_was_matched_with(api) -> None:
    body = (await api.get("/v1/transactions/pay1")).json()
    assert [x["record"]["id"] for x in body["linked"]] == ["inv3"]
    assert (await api.get("/v1/transactions/other")).status_code == 404


async def test_settle_reopen_and_flag(api) -> None:
    done = await api.post("/internal/records/inv2/settle", json={"note": "cash"})
    assert done.json()["status"] == "paid" and done.json()["open_minor"] == 0
    detail = (await api.get("/v1/transactions/inv2")).json()
    assert detail["settled"]["by"] == "alice" and detail["settled"]["note"] == "cash"
    assert (await api.post("/internal/records/inv2/settle", json={})).status_code == 200
    back = (await api.post("/internal/records/inv2/reopen", json={})).json()
    assert back["status"] == "partially_paid" and back["open_minor"] == 600

    # paid by a matched payment, or not an invoice at all
    assert (await api.post("/internal/records/inv3/settle", json={})).status_code == 409
    assert (await api.post("/internal/records/inv3/reopen", json={})).status_code == 409
    assert (await api.post("/internal/records/pay2/settle", json={})).status_code == 409

    assert (await api.post("/internal/records/pay2/flag", json={"note": "who?"})).json()["flagged"]
    assert await _ids(api, flagged=True) == {"pay2"}
    await api.post("/internal/records/pay2/unflag", json={})
    assert await _ids(api, flagged=True) == set()


async def test_internal_hooks_check_scope_and_workspace(api) -> None:
    assert (await api.post("/internal/records/other/settle", json={})).status_code == 404
    api.who["p"] = Principal("bob", "t1", APPROVER - {"actions:approve"})
    assert (await api.post("/internal/records/inv1/settle", json={})).status_code == 403
    api.who["p"] = Principal("eve", "t1", {"graph:read"})
    assert (await api.get("/v1/transactions")).status_code == 403


async def test_insights_endpoint(api) -> None:
    body = (await api.get("/v1/transactions/insights")).json()
    assert body["currency"] == "RWF" and body["currencies"] == ["RWF", "USD"]
    assert body["open_minor"] == 3_000_000_600
    assert body["average_days_to_pay"] == 4.0
    assert body["top_debtors"][0]["name"] == "Kigali Foods"
    api.who["p"] = Principal("new", "empty", set(APPROVER))
    empty = (await api.get("/v1/transactions/insights")).json()
    assert empty["currency"] is None and empty["monthly"] == []


def test_insights_months_and_aging() -> None:
    today = dt.date(2026, 1, 31)
    rows = [
        _rec("a", "invoice", 100, occurred_at=dt.datetime(2026, 1, 1, tzinfo=dt.UTC)),
        _rec("b", "invoice", 200, occurred_at=dt.datetime(2025, 12, 31, tzinfo=dt.UTC)),
        _rec("c", "invoice", 400, occurred_at=dt.datetime(2025, 8, 1, tzinfo=dt.UTC)),
        _rec("d", "payment", 50, occurred_at=dt.datetime(2025, 12, 5, tzinfo=dt.UTC)),
        _rec("e", "fee", 7, direction="outbound", occurred_at=dt.datetime(2026, 1, 2)),
        _rec("f", "order", 999),
    ]
    out = cash_insights(rows, today=today, months=3)
    assert [m["month"] for m in out["monthly"]] == ["2025-11", "2025-12", "2026-01"]
    assert out["monthly"][1] == {
        "month": "2025-12",
        "invoiced_minor": 200,
        "money_in_minor": 50,
        "money_out_minor": 0,
    }
    # exactly 30 days is still "0-30"; nothing is counted twice
    assert [b["open_minor"] for b in out["aging"]] == [100, 200, 0, 400]
    assert out["open_minor"] == 700 and out["open_over_30_days_minor"] == 600
    assert out["money_out_minor"] == 7 and out["collection_rate"] == 0.0
    assert cash_insights([], today=today)["collection_rate"] is None


def test_facts_recovered_from_original_rows() -> None:
    assert facts_from_raw(
        "payment", {"Amount": "850000", "Description": "ABC", "Customer": ""}
    ) == {
        "direction": "inbound",
        "description": "ABC",
        "counterparty_name": None,
    }
    assert facts_from_raw("payment", {"amount": "-5,000"})["direction"] == "outbound"
    assert facts_from_raw("payment", {"Debit": "10", "Credit": ""})["direction"] == "outbound"
    assert facts_from_raw("fee", None)["direction"] == "outbound"


def test_swapped_iso_dates_are_put_right_once() -> None:
    raw = {"Date": "2026-12-02"}
    wrong = dt.datetime(2026, 2, 12, 22, 0, tzinfo=dt.UTC)
    right = dt.datetime(2026, 12, 2, 22, 0, tzinfo=dt.UTC)
    assert corrected_date(raw, wrong) == right
    assert corrected_date(raw, wrong - dt.timedelta(days=1)) == right - dt.timedelta(days=1)
    assert corrected_date(raw, right) is None
    for fine in ("2026-12-20", "2026-11-11", "02/12/2026", "", None):
        assert corrected_date({"Date": fine}, wrong) is None
    assert corrected_date({"Due note": "2026-12-02"}, wrong) is None
    assert corrected_date(None, wrong) is None
