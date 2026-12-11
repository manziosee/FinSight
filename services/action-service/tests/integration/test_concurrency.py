"""Two people pressing the button at once, on a real PostgreSQL (needs Docker)."""

from __future__ import annotations

import asyncio

import httpx
import pytest
from action_service import main
from action_service.ledger_client import LedgerClient

from finsight_common.auth import Principal, get_principal

pytestmark = pytest.mark.integration

INVOICE = {
    "id": "inv1",
    "type": "invoice",
    "status": "open",
    "flagged": False,
    "amount_minor": 100,
    "open_minor": 100,
    "currency": "RWF",
    "occurred_at": "2026-11-03T00:00:00Z",
}


async def test_simultaneous_requests_and_approvals_count_once(db, monkeypatch) -> None:
    settled: list[str] = []

    async def ledger(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            settled.append(request.url.path)
            await asyncio.sleep(0.05)
        return httpx.Response(200, json=INVOICE)

    async def publish(_event) -> None:
        return None

    monkeypatch.setattr(main, "db", db)
    monkeypatch.setattr(main.bus, "publish", publish)
    monkeypatch.setattr(
        main, "ledger", LedgerClient("http://l", transport=httpx.MockTransport(ledger))
    )
    scopes = {"actions:execute", "actions:approve", "transactions:read"}
    who = {"name": "maker"}
    main.app.dependency_overrides[get_principal] = lambda: Principal(who["name"], "t1", scopes)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app), base_url="http://t"
        ) as http:
            body = {"action": "mark_invoice_paid", "params": {"target_id": "inv1"}}
            asked = await asyncio.gather(
                *(http.post("/v1/actions/execute", json={**body, "dry_run": False}) for _ in "abc")
            )
            assert sorted(r.status_code for r in asked) == [200, 409, 409]
            id_ = next(r.json()["action_id"] for r in asked if r.is_success)
            who["name"] = "checker"
            decided = await asyncio.gather(
                *(http.post(f"/v1/actions/requests/{id_}/approve", json={}) for _ in "abc")
            )
            assert sorted(r.status_code for r in decided) == [200, 409, 409]
            assert len(settled) == 1
    finally:
        main.app.dependency_overrides.clear()
