"""Maker-checker: one person asks, a different one approves, then it happens, once."""

from __future__ import annotations

import datetime as dt

import httpx
import pytest
from action_service import main
from action_service.catalog import reminder_draft
from action_service.ledger_client import LedgerClient
from action_service.models import ActionRequest

from finsight_common.auth import Principal, get_principal
from finsight_common.db import Database

ANALYST = {"actions:execute", "transactions:read", "reconciliation:run"}
ADMIN = ANALYST | {"actions:approve"}
INVOICE = {
    "id": "inv1",
    "type": "invoice",
    "status": "open",
    "flagged": False,
    "counterparty": "Kigali Foods",
    "reference": "INV-440",
    "amount_minor": 120_000_000,
    "open_minor": 120_000_000,
    "currency": "RWF",
    "occurred_at": "2026-11-03T00:00:00Z",
}


class _Ledger:
    """Stands in for reconciliation-service and remembers what it was asked to change."""

    def __init__(self) -> None:
        self.record = dict(INVOICE)
        self.changes: list[str] = []
        self.auth: set[str | None] = set()
        self.fail: int | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.auth.add(request.headers.get("authorization"))
        path = request.url.path
        if path == "/v1/reconciliation/run":
            return httpx.Response(200, json={"run_id": "r1", "matched": 3, "unmatched": 1})
        if request.method == "GET":
            known = path.endswith("/inv1")
            return httpx.Response(200 if known else 404, json=self.record if known else {})
        if self.fail:
            return httpx.Response(self.fail, json={"detail": "this invoice is already paid"})
        self.changes.append(path.rsplit("/", 1)[1])
        return httpx.Response(200, json=self.record)


@pytest.fixture
async def world(tmp_path, monkeypatch):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/actions.db")
    await db.create_all()
    fake = _Ledger()
    monkeypatch.setattr(main, "db", db)
    monkeypatch.setattr(
        main, "ledger", LedgerClient("http://ledger", transport=httpx.MockTransport(fake))
    )

    async def publish(_event) -> None:
        return None

    monkeypatch.setattr(main.bus, "publish", publish)
    current = {"p": Principal("maker", "t1", set(ANALYST))}
    main.app.dependency_overrides[get_principal] = lambda: current["p"]

    class World:
        ledger = fake
        database = db

        def __init__(self, http: httpx.AsyncClient) -> None:
            self.http = http

        def act_as(self, name: str, scopes=ADMIN, tenant: str = "t1") -> None:
            current["p"] = Principal(name, tenant, set(scopes))

        async def ask(self, action="mark_invoice_paid", target="inv1", dry_run=False):
            return await self.http.post(
                "/v1/actions/execute",
                json={
                    "action": action,
                    "params": {"target_id": target, "note": "Paid in cash"},
                    "dry_run": dry_run,
                },
                headers={"authorization": "Bearer caller-token"},
            )

        async def decide(self, id_: str, verb: str, note=None):
            return await self.http.post(f"/v1/actions/requests/{id_}/{verb}", json={"note": note})

        async def queue(self, state="all") -> dict:
            return (await self.http.get(f"/v1/actions/requests?state={state}")).json()

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://t"
    ) as http:
        yield World(http)
    main.app.dependency_overrides.clear()
    await db.dispose()


async def test_nothing_changes_until_someone_else_approves(world) -> None:
    asked = (await world.ask()).json()
    assert asked["status"] == "pending_approval"
    assert world.ledger.changes == []

    # the maker can't approve, even as an admin
    world.act_as("maker")
    assert (await world.decide(asked["action_id"], "approve")).status_code == 403
    assert (await world.queue())["items"][0]["can_decide"] is False
    # an analyst can't approve at all
    world.act_as("colleague", ANALYST)
    assert (await world.decide(asked["action_id"], "approve")).status_code == 403
    assert world.ledger.changes == []

    world.act_as("checker")
    row = (await world.queue("waiting"))["items"][0]
    assert row["can_decide"] and row["subject"]["reference"] == "INV-440"
    assert row["note"] == "Paid in cash"
    done = (await world.decide(asked["action_id"], "approve", "checked the receipt")).json()
    assert done["status"] == "completed" and done["decided_by"] == "checker"
    assert world.ledger.changes == ["settle"]

    # a second approval does nothing
    assert (await world.decide(asked["action_id"], "approve")).status_code == 409
    assert world.ledger.changes == ["settle"]
    assert (await world.queue("waiting"))["total"] == 0


async def test_reject_and_cancel(world) -> None:
    first = (await world.ask()).json()["action_id"]
    world.act_as("checker")
    assert (await world.decide(first, "cancel")).status_code == 403
    rejected = (await world.decide(first, "reject", "no receipt")).json()
    assert rejected["status"] == "rejected" and rejected["decision_note"] == "no receipt"
    assert (await world.decide(first, "approve")).status_code == 409

    world.act_as("maker")
    second = (await world.ask()).json()["action_id"]
    assert (await world.decide(second, "reject")).status_code == 403
    assert (await world.decide(second, "cancel")).json()["status"] == "cancelled"
    assert world.ledger.changes == []


async def test_failed_action_is_kept_and_can_be_retried(world) -> None:
    id_ = (await world.ask()).json()["action_id"]
    world.act_as("checker")
    world.ledger.fail = 409
    failed = (await world.decide(id_, "approve")).json()
    assert failed["status"] == "failed" and "already paid" in failed["error"]
    assert (await world.queue("waiting"))["waiting"] == 1
    world.ledger.fail = None
    assert (await world.decide(id_, "approve")).json()["status"] == "completed"


async def test_interrupted_approval_can_be_resumed_later(world) -> None:
    id_ = (await world.ask()).json()["action_id"]
    world.act_as("checker")
    for age, expected in ((dt.timedelta(seconds=5), 409), (dt.timedelta(minutes=5), 200)):
        async with world.database.session() as s:
            row = await s.get(ActionRequest, id_)
            row.status, row.decided_at = "approved", dt.datetime.now(dt.UTC) - age
        assert (await world.decide(id_, "approve")).status_code == expected


async def test_same_request_twice_is_refused_while_waiting(world) -> None:
    assert (await world.ask()).status_code == 200
    again = await world.ask()
    assert again.status_code == 409 and "already asked" in again.json()["detail"]


async def test_workspaces_are_isolated(world) -> None:
    id_ = (await world.ask()).json()["action_id"]
    world.act_as("outsider", tenant="t2")
    assert (await world.decide(id_, "approve")).status_code == 404
    assert (await world.queue())["total"] == 0


async def test_request_is_checked_before_it_is_stored(world) -> None:
    assert (await world.ask(target="gone")).status_code == 404
    for bad in ("", "../x", "a/b", "x" * 65):
        assert (await world.ask(target=bad)).status_code == 400
    assert (await world.ask(action="wire_money")).status_code == 404
    world.ledger.record["status"] = "paid"
    assert (await world.ask()).status_code == 409
    world.ledger.record["type"] = "payment"
    assert (await world.ask(action="send_payment_reminder")).status_code == 409
    assert (await world.queue())["total"] == 0


async def test_dry_run_previews_without_storing(world) -> None:
    body = (await world.ask(action="send_payment_reminder", dry_run=True)).json()
    assert body["status"] == "dry_run" and "INV-440" in body["result"]["draft"]["subject"]
    assert (await world.queue())["total"] == 0


async def test_low_risk_actions_run_at_once_with_the_callers_token(world) -> None:
    flagged = (await world.ask(action="flag_transaction")).json()
    assert flagged["status"] == "completed" and world.ledger.changes == ["flag"]
    assert world.ledger.auth == {"Bearer caller-token"}
    run = (await world.ask(action="create_reconciliation_run")).json()
    assert "3 matched" in run["detail"]
    page = await world.queue("waiting")
    assert page["total"] == 0 and (await world.queue("done"))["total"] == 2


async def test_reminder_uses_the_balance_at_approval_time(world) -> None:
    id_ = (await world.ask(action="send_payment_reminder")).json()["action_id"]
    world.ledger.record.update(status="partially_paid", open_minor=20_000_000)
    world.act_as("checker")
    done = (await world.decide(id_, "approve")).json()
    assert "RWF 200,000 of RWF 1,200,000" in done["result"]["draft"]["body"]


def test_reminder_wording() -> None:
    draft = reminder_draft({**INVOICE, "currency": "USD", "counterparty": None, "reference": None})
    assert draft["to"] == "Customer" and "USD 1,200,000.00" in draft["subject"]
    assert "None" not in draft["body"]
