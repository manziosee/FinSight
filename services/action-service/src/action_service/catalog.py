"""What FinSight can do for you, who has to agree, and how each action is carried out."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from action_service.ledger_client import LedgerClient
from finsight_common.errors import ConflictError


@dataclass(frozen=True)
class Context:
    ledger: LedgerClient
    auth: dict[str, str]
    record_id: str | None
    subject: dict
    note: str | None


@dataclass(frozen=True)
class Action:
    label: str
    description: str
    scopes: tuple[str, ...]
    requires_approval: bool
    execute: Callable[[Context], Awaitable[dict]]
    needs_record: bool = True
    # Raises ConflictError when the action makes no sense for this record.
    check: Callable[[dict], None] = lambda _record: None


def money(minor: int, currency: str) -> str:
    """API amounts are scaled by 100 in every currency; RWF and UGX show no decimals."""
    decimals = 0 if currency in ("RWF", "UGX") else 2
    return f"{currency} {minor / 100:,.{decimals}f}"


def reminder_draft(record: dict) -> dict[str, str]:
    name = record.get("counterparty") or "Customer"
    ref = record.get("reference")
    invoice = f"invoice {ref}" if ref else "your invoice"
    issued = str(record["occurred_at"])[:10]
    owed = money(record["open_minor"], record["currency"])
    part_paid = record["open_minor"] < record["amount_minor"]
    total = money(record["amount_minor"], record["currency"])
    balance = f"The remaining balance is {owed} of {total}." if part_paid else f"It is for {owed}."
    return {
        "to": name,
        "subject": f"Payment reminder: {ref or 'open invoice'} ({owed})",
        "body": (
            f"Hello {name},\n\n"
            f"This is a friendly reminder that {invoice}, issued on {issued}, is still open. "
            f"{balance}\n\n"
            "If you have already paid, thank you, and please send us the payment reference so we "
            "can update our records. Otherwise, could you let us know when to expect payment?\n\n"
            "Kind regards"
        ),
    }


def _must_be_open_invoice(record: dict) -> None:
    if record["type"] != "invoice":
        raise ConflictError("choose an invoice for this action")
    if record["status"] == "paid":
        raise ConflictError("this invoice is already paid")


def _must_be_settled(record: dict) -> None:
    if not record.get("settled"):
        raise ConflictError("only an invoice that was marked as paid can be reopened")


def _must_be_flagged(record: dict) -> None:
    if not record["flagged"]:
        raise ConflictError("this transaction isn't flagged")


def _change(verb: str, done: str) -> Callable[[Context], Awaitable[dict]]:
    async def run(ctx: Context) -> dict:
        await ctx.ledger.change(ctx.record_id or "", verb, ctx.auth, ctx.note)
        return {"message": done}

    return run


async def _remind(ctx: Context) -> dict:
    # Re-read the invoice: it may have been (part) paid while the request waited.
    record = await ctx.ledger.record(ctx.record_id or "", ctx.auth)
    _must_be_open_invoice(record)
    return {
        "message": "The reminder is approved and ready to send. FinSight does not send email.",
        "draft": reminder_draft(record),
    }


async def _reconcile(ctx: Context) -> dict:
    run = await ctx.ledger.run_reconciliation(ctx.auth)
    return {
        "message": f"Reconciliation finished: {run['matched']} matched, "
        f"{run['unmatched']} unmatched.",
        "run_id": run["run_id"],
    }


CATALOG: dict[str, Action] = {
    "send_payment_reminder": Action(
        label="Payment reminder",
        description="Prepare a reminder for an unpaid invoice, ready to send once approved.",
        scopes=("actions:execute", "transactions:read"),
        requires_approval=True,
        execute=_remind,
        check=_must_be_open_invoice,
    ),
    "mark_invoice_paid": Action(
        label="Mark invoice as paid",
        description="Close an invoice that was paid outside your uploaded files, such as cash.",
        scopes=("actions:execute", "transactions:read"),
        requires_approval=True,
        execute=_change("settle", "The invoice is now marked as paid."),
        check=_must_be_open_invoice,
    ),
    "reopen_invoice": Action(
        label="Reopen invoice",
        description="Undo an invoice that was marked as paid by mistake.",
        scopes=("actions:execute", "transactions:read"),
        requires_approval=True,
        execute=_change("reopen", "The invoice is open again."),
        check=_must_be_settled,
    ),
    "flag_transaction": Action(
        label="Flag for follow-up",
        description="Mark a transaction so your team takes a second look.",
        scopes=("actions:execute", "transactions:read"),
        requires_approval=False,
        execute=_change("flag", "The transaction is flagged for follow-up."),
    ),
    "clear_flag": Action(
        label="Clear flag",
        description="Remove the follow-up flag from a transaction.",
        scopes=("actions:execute", "transactions:read"),
        requires_approval=False,
        execute=_change("unflag", "The flag is cleared."),
        check=_must_be_flagged,
    ),
    "create_reconciliation_run": Action(
        label="Run reconciliation",
        description="Match payments to invoices again across all your records.",
        scopes=("actions:execute", "reconciliation:run"),
        requires_approval=False,
        execute=_reconcile,
        needs_record=False,
    ),
}
