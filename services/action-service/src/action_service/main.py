from __future__ import annotations

import datetime as dt
import re
import uuid
from typing import Annotated, Literal

from fastapi import Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from action_service import __version__
from action_service.catalog import CATALOG, Action, Context, reminder_draft
from action_service.config import get_settings
from action_service.ledger_client import LedgerClient
from action_service.models import (
    APPROVED,
    CANCELLED,
    COMPLETED,
    FAILED,
    PENDING,
    REJECTED,
    ActionRequest,
)
from finsight_common.app import create_app
from finsight_common.auth import Principal, require_scopes
from finsight_common.db import Database
from finsight_common.errors import (
    AuthorizationError,
    ConflictError,
    FinSightError,
    NotFoundError,
)
from finsight_common.events import AuditRecorded, EventEnvelope
from finsight_common.logging import get_logger
from finsight_common.messaging import KafkaConnection, KafkaEventBus

settings = get_settings()
log = get_logger("action-service")
db = Database(settings.action_db_dsn)
ledger = LedgerClient(settings.reconciliation_url)
bus = KafkaEventBus(
    KafkaConnection.from_settings(settings), client_id="action-service", group_id="action-service"
)
# An approval left half-done (the process died mid-way) can be approved again after this.
_STUCK_AFTER = dt.timedelta(minutes=2)
_RECORD_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")

CanRequest = Annotated[Principal, Depends(require_scopes("actions:execute"))]
CanApprove = Annotated[Principal, Depends(require_scopes("actions:approve"))]


async def _audit_publisher(event: EventEnvelope[AuditRecorded]) -> None:
    await bus.publish(event)


async def _startup() -> None:
    if not settings.is_production:
        await db.create_all()
    await bus.start()


async def _shutdown() -> None:
    await bus.stop()
    await ledger.close()
    await db.dispose()


app = create_app(
    settings=settings,
    version=__version__,
    title="FinSight Action Service",
    description=(
        "Actions on your books with maker-checker control: one person asks, a different "
        "person approves, and only then is the action carried out."
    ),
    ready_checks={"database": db.ping},
    on_startup=_startup,
    on_shutdown=_shutdown,
    audit_publisher=_audit_publisher,
)


class CatalogEntry(BaseModel):
    label: str
    description: str
    scopes: list[str]
    requires_approval: bool
    needs_record: bool


class ExecuteBody(BaseModel):
    action: str = Field(examples=["mark_invoice_paid"])
    params: dict = Field(
        default_factory=dict,
        description="`target_id`: the transaction or invoice. `note`: why, for the approver.",
        examples=[{"target_id": "rec_0f3a", "note": "Paid in cash on 4 December"}],
    )
    dry_run: bool = Field(
        default=True, description="Check the request and preview it without submitting anything."
    )


class ActionResult(BaseModel):
    action_id: str
    action: str
    status: str
    requires_approval: bool
    detail: str
    result: dict = Field(default_factory=dict)


class Subject(BaseModel):
    type: str | None = None
    counterparty: str | None = None
    reference: str | None = None
    amount_minor: int | None = None
    open_minor: int | None = None
    currency: str | None = None
    occurred_at: str | None = None


class RequestOut(BaseModel):
    id: str
    action: str
    label: str
    record_id: str | None
    subject: Subject
    note: str | None
    status: Literal["pending_approval", "approved", "completed", "failed", "rejected", "cancelled"]
    requires_approval: bool
    requested_by: str
    requested_at: dt.datetime
    decided_by: str | None
    decided_at: dt.datetime | None
    decision_note: str | None
    result: dict
    error: str | None
    can_decide: bool = Field(description="Whether you may approve or reject this request.")
    can_cancel: bool


class RequestPage(BaseModel):
    items: list[RequestOut]
    total: int
    waiting: int = Field(description="Requests waiting for a decision in this workspace.")


class DecisionBody(BaseModel):
    note: str | None = Field(default=None, max_length=500)


def _utc(value: dt.datetime) -> dt.datetime:
    return value if value.tzinfo else value.replace(tzinfo=dt.UTC)


def _is_decidable(row: ActionRequest) -> bool:
    if row.status == APPROVED:
        started = row.decided_at and _utc(row.decided_at)
        return bool(started and dt.datetime.now(dt.UTC) - started > _STUCK_AFTER)
    return row.requires_approval and row.status in (PENDING, FAILED)


def _out(row: ActionRequest, principal: Principal) -> RequestOut:
    spec = CATALOG.get(row.action)
    mine = row.requested_by == principal.subject
    return RequestOut(
        id=row.id,
        action=row.action,
        label=spec.label if spec else row.action,
        record_id=row.record_id,
        subject=Subject(**row.subject),
        note=row.note,
        status=row.status,  # type: ignore[arg-type]
        requires_approval=row.requires_approval,
        requested_by=row.requested_by,
        requested_at=row.requested_at,
        decided_by=row.decided_by,
        decided_at=row.decided_at,
        decision_note=row.decision_note,
        result=row.result or {},
        error=row.error,
        can_decide=_is_decidable(row) and not mine and "actions:approve" in principal.scopes,
        can_cancel=mine and row.status in (PENDING, FAILED) and row.requires_approval,
    )


def _auth(request: Request) -> dict[str, str]:
    return {
        name: value
        for name in ("authorization", "x-api-key")
        if (value := request.headers.get(name))
    }


def _spec(action: str) -> Action:
    spec = CATALOG.get(action)
    if spec is None:
        raise NotFoundError(f"unknown action '{action}'")
    return spec


async def _load(session: AsyncSession, principal: Principal, request_id: str) -> ActionRequest:
    row = await session.get(ActionRequest, request_id)
    if row is None or row.tenant_id != principal.tenant_id:
        raise NotFoundError("request not found")
    return row


async def _carry_out(
    row_id: str, spec: Action, ctx: Context, principal: Principal
) -> ActionRequest:
    """Run a claimed action and record how it went. Failures are kept so they can be retried."""
    try:
        outcome = {"status": COMPLETED, "result": await spec.execute(ctx), "error": None}
    except FinSightError as exc:
        outcome = {"status": FAILED, "error": exc.detail or exc.title}
    except Exception as exc:
        log.error("action.failed", request_id=row_id, error=str(exc))
        outcome = {"status": FAILED, "error": "something went wrong; try again in a moment"}
    async with db.session() as session:
        await session.execute(
            update(ActionRequest).where(ActionRequest.id == row_id).values(**outcome)
        )
    async with db.session() as session:
        row = await _load(session, principal, row_id)
    log.info("action.finished", request_id=row_id, action=row.action, status=row.status)
    return row


@app.get("/v1/actions/catalog", response_model=dict[str, CatalogEntry], tags=["actions"])
async def catalog(_: CanRequest) -> dict[str, CatalogEntry]:
    return {
        name: CatalogEntry(
            label=a.label,
            description=a.description,
            scopes=list(a.scopes),
            requires_approval=a.requires_approval,
            needs_record=a.needs_record,
        )
        for name, a in CATALOG.items()
    }


@app.post("/v1/actions/execute", response_model=ActionResult, tags=["actions"])
async def execute(body: ExecuteBody, request: Request, principal: CanRequest) -> ActionResult:
    """Ask for an action. Some run at once; the rest wait for a different person to approve."""
    spec = _spec(body.action)
    principal.require(*spec.scopes)
    auth = _auth(request)
    note = str(body.params.get("note") or "").strip()[:500] or None
    record_id: str | None = None
    subject: dict = {}
    preview: dict = {}
    if spec.needs_record:
        record_id = str(body.params.get("target_id") or "").strip()
        # The id becomes part of an internal URL, so nothing but a plain id gets through.
        if not _RECORD_ID.fullmatch(record_id):
            raise FinSightError("choose a transaction for this action")
        record = await ledger.record(record_id, auth)
        if record.get("id") != record_id:
            raise NotFoundError("that transaction no longer exists")
        spec.check(record)
        subject = {k: record.get(k) for k in Subject.model_fields}
        if body.action == "send_payment_reminder":
            preview = {"draft": reminder_draft(record)}

    if body.dry_run:
        return ActionResult(
            action_id=str(uuid.uuid4()),
            action=body.action,
            status="dry_run",
            requires_approval=spec.requires_approval,
            detail="Checked only: nothing was submitted or changed.",
            result=preview,
        )

    row = ActionRequest(
        id=str(uuid.uuid4()),
        tenant_id=principal.tenant_id,
        action=body.action,
        record_id=record_id,
        subject=subject,
        note=note,
        status=PENDING if spec.requires_approval else APPROVED,
        requires_approval=spec.requires_approval,
        requested_by=principal.subject,
        result=preview,
    )
    try:
        async with db.session() as session:
            session.add(row)
    except IntegrityError as exc:
        raise ConflictError("someone already asked for this; it is waiting for approval") from exc

    if not spec.requires_approval:
        ctx = Context(ledger, auth, record_id, subject, note)
        row = await _carry_out(row.id, spec, ctx, principal)
    return ActionResult(
        action_id=row.id,
        action=row.action,
        status=row.status,
        requires_approval=spec.requires_approval,
        detail=row.error
        or (row.result or {}).get("message")
        or "Waiting for someone else in your workspace to approve.",
        result=row.result or {},
    )


@app.get("/v1/actions/requests", response_model=RequestPage, tags=["actions"])
async def list_requests(
    principal: CanRequest,
    state: Annotated[Literal["waiting", "done", "all"], Query()] = "all",
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> RequestPage:
    """Requests in your workspace, newest first."""
    tenant = ActionRequest.tenant_id == principal.tenant_id
    # A failed approval still needs somebody, so it stays in the waiting list.
    waiting = and_(
        ActionRequest.requires_approval.is_(True),
        ActionRequest.status.in_((PENDING, FAILED, APPROVED)),
    )
    where = [tenant]
    if state != "all":
        where.append(waiting if state == "waiting" else ~waiting)
    async with db.session() as session:
        rows = (
            (
                await session.execute(
                    select(ActionRequest)
                    .where(*where)
                    .order_by(ActionRequest.requested_at.desc(), ActionRequest.id)
                    .limit(limit)
                    .offset(offset)
                )
            )
            .scalars()
            .all()
        )
        count = select(func.count()).select_from(ActionRequest)
        total = (await session.execute(count.where(*where))).scalar_one()
        waiting_count = (await session.execute(count.where(tenant, waiting))).scalar_one()
    return RequestPage(items=[_out(r, principal) for r in rows], total=total, waiting=waiting_count)


@app.post("/v1/actions/requests/{request_id}/approve", response_model=RequestOut, tags=["actions"])
async def approve(
    request_id: str, body: DecisionBody, request: Request, principal: CanApprove
) -> RequestOut:
    """Approve someone else's request and carry it out. Also retries one that failed."""
    now = dt.datetime.now(dt.UTC)
    async with db.session() as session:
        row = await _load(session, principal, request_id)
        if row.requested_by == principal.subject:
            raise AuthorizationError("you can't approve your own request; ask someone else")
        # One statement decides the winner when two people approve at the same moment.
        claimed = await session.execute(
            update(ActionRequest)
            .where(
                ActionRequest.id == request_id,
                ActionRequest.requires_approval.is_(True),
                or_(
                    ActionRequest.status.in_((PENDING, FAILED)),
                    and_(
                        ActionRequest.status == APPROVED,
                        ActionRequest.decided_at < now - _STUCK_AFTER,
                    ),
                ),
            )
            .values(
                status=APPROVED,
                decided_by=principal.subject,
                decided_at=now,
                decision_note=body.note,
                error=None,
            )
            .execution_options(synchronize_session=False)
        )
        if claimed.rowcount != 1:
            raise ConflictError("this request was already decided")
    ctx = Context(ledger, _auth(request), row.record_id, row.subject, row.note)
    return _out(await _carry_out(row.id, _spec(row.action), ctx, principal), principal)


async def _close(request_id: str, principal: Principal, status: str, note: str | None):
    async with db.session() as session:
        changed = await session.execute(
            update(ActionRequest)
            .where(
                ActionRequest.id == request_id,
                ActionRequest.requires_approval.is_(True),
                ActionRequest.status.in_((PENDING, FAILED)),
            )
            .values(
                status=status,
                decided_by=principal.subject,
                decided_at=dt.datetime.now(dt.UTC),
                decision_note=note,
            )
        )
        if changed.rowcount != 1:
            raise ConflictError("this request was already decided")
    async with db.session() as session:
        return _out(await _load(session, principal, request_id), principal)


@app.post("/v1/actions/requests/{request_id}/reject", response_model=RequestOut, tags=["actions"])
async def reject(request_id: str, body: DecisionBody, principal: CanApprove) -> RequestOut:
    """Turn down someone else's request; nothing is changed."""
    async with db.session() as session:
        row = await _load(session, principal, request_id)
    if row.requested_by == principal.subject:
        raise AuthorizationError("this is your own request; cancel it instead")
    return await _close(request_id, principal, REJECTED, body.note)


@app.post("/v1/actions/requests/{request_id}/cancel", response_model=RequestOut, tags=["actions"])
async def cancel(request_id: str, body: DecisionBody, principal: CanRequest) -> RequestOut:
    """Withdraw a request you made."""
    async with db.session() as session:
        row = await _load(session, principal, request_id)
    if row.requested_by != principal.subject:
        raise AuthorizationError("only the person who asked can cancel this request")
    return await _close(request_id, principal, CANCELLED, body.note)
