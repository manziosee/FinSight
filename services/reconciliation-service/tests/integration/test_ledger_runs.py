"""Reconciliation runs and reviews keep the ledger right (needs Docker)."""

from __future__ import annotations

import datetime as dt

import httpx
import pytest
from fastapi import FastAPI
from reconciliation_service import main
from reconciliation_service.ledger_api import build_router
from reconciliation_service.models import StoredRecord

from finsight_common.auth import Principal, get_principal
from finsight_common.errors import install_exception_handlers

pytestmark = pytest.mark.integration

SCOPES = {"transactions:read", "reconciliation:run", "reconciliation:read", "actions:approve"}


def _rec(id_: str, type_: str, amount: int, ref: str, party: str) -> StoredRecord:
    return StoredRecord(
        id=id_,
        tenant_id="t1",
        type=type_,
        amount_minor=amount,
        currency="RWF",
        reference=ref,
        counterparty=party,
        occurred_at=dt.datetime.now(dt.UTC),
        ingestion_id="i",
        direction="inbound",
    )


@pytest.fixture
async def api(db, monkeypatch):
    async def publish(_event) -> None:
        return None

    monkeypatch.setattr(main, "db", db)
    monkeypatch.setattr(main.bus, "publish", publish)
    app = FastAPI()
    install_exception_handlers(app)
    # The service's own ledger routes are bound to the real database, so these come first.
    app.include_router(build_router(db))
    app.include_router(main.app.router)
    app.dependency_overrides[get_principal] = lambda: Principal("ann", "t1", SCOPES)
    async with db.session() as s:
        s.add_all(
            [
                # 4 billion minor units: more than a 32-bit column can hold
                _rec("inv1", "invoice", 4_000_000_000, "INV-1", "kigalifoods"),
                _rec("pay1", "payment", 4_000_000_000, "INV-1", "kigalifoods"),
                _rec("inv2", "invoice", 70_000, "INV-2", "umoja"),
            ]
        )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://t"
    ) as client:
        yield client


async def _status(api, id_: str) -> str:
    return (await api.get(f"/v1/transactions/{id_}")).json()["status"]


async def test_settled_invoices_survive_later_runs(api) -> None:
    run = (await api.post("/v1/reconciliation/run", json={})).json()
    assert run["matched"] == 1 and await _status(api, "inv1") == "paid"
    assert await _status(api, "inv2") == "open"

    assert (await api.post("/internal/records/inv2/settle", json={"note": "cash"})).is_success
    again = (await api.post("/v1/reconciliation/run", json={})).json()
    assert await _status(api, "inv2") == "paid"
    assert "inv2" not in {u["record_id"] for u in again["unmatched_items"]}
    assert (await api.get("/v1/reconciliation/summary")).json()["open_invoices"] == []


async def test_rejecting_a_match_reopens_the_invoice(api) -> None:
    run = (await api.post("/v1/reconciliation/run", json={})).json()
    match_id = run["matches"][0]["id"]
    resp = await api.post(
        f"/v1/reconciliation/matches/{match_id}/review", json={"decision": "reject"}
    )
    assert resp.is_success
    assert await _status(api, "inv1") == "open" and await _status(api, "pay1") == "unmatched"


async def test_correcting_a_match_moves_the_payment(api) -> None:
    run = (await api.post("/v1/reconciliation/run", json={})).json()
    await api.post(
        f"/v1/reconciliation/matches/{run['matches'][0]['id']}/review",
        json={"decision": "correct", "corrected_invoice_id": "inv2"},
    )
    assert await _status(api, "inv1") == "open"
    assert await _status(api, "inv2") == "paid" and await _status(api, "pay1") == "matched"
