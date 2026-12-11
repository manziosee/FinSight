"""ledger columns, manual settlement / flags, and 64-bit amounts

Revision ID: 0002_ledger
Revises: 0001_initial
Create Date: 2026-12-11

0001 creates tables from the *current* models, so on a fresh database every column below
already exists: each step checks first.
"""

import sqlalchemy as sa
from alembic import op

from reconciliation_service.ledger import corrected_date, facts_from_raw

revision = "0002_ledger"
down_revision = "0001_initial"
branch_labels = None
depends_on = None

_TS = sa.DateTime(timezone=True)
_NEW_COLUMNS: dict[str, sa.types.TypeEngine] = {
    "direction": sa.String(16),
    "description": sa.Text(),
    "source": sa.String(32),
    "counterparty_name": sa.String(255),
    "settled_at": _TS,
    "settled_by": sa.String(128),
    "settled_note": sa.Text(),
    "flagged_at": _TS,
    "flagged_by": sa.String(128),
    "flag_reason": sa.Text(),
}
# 32-bit minor units overflow at 21.4 million RWF.
_AMOUNTS = {
    "records": ("amount_minor", "applied_minor"),
    "matches": ("amount_applied_minor", "residual_minor"),
}


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    have = {c["name"] for c in inspector.get_columns("records")}
    for name, type_ in _NEW_COLUMNS.items():
        if name not in have:
            op.add_column("records", sa.Column(name, type_, nullable=True))

    for table, names in _AMOUNTS.items():
        types = {c["name"]: c["type"] for c in inspector.get_columns(table)}
        for name in names:
            if not isinstance(types[name], sa.BigInteger):
                op.alter_column(table, name, type_=sa.BigInteger(), existing_nullable=False)

    # Records stored before this migration: recover what the original row still tells us.
    records = sa.table(
        "records",
        sa.column("id", sa.String),
        sa.column("type", sa.String),
        sa.column("raw", sa.JSON),
        sa.column("occurred_at", _TS),
        sa.column("direction", sa.String),
        sa.column("description", sa.Text),
        sa.column("counterparty_name", sa.String),
    )
    stale = bind.execute(
        sa.select(records.c.id, records.c.type, records.c.raw, records.c.occurred_at).where(
            records.c.direction.is_(None)
        )
    ).all()
    for id_, type_, raw, occurred_at in stale:
        facts: dict = facts_from_raw(type_, raw)
        # Uploads used to swap the day and month of ISO dates.
        if fixed := corrected_date(raw, occurred_at):
            facts["occurred_at"] = fixed
        bind.execute(records.update().where(records.c.id == id_).values(**facts))


def downgrade() -> None:
    for name in _NEW_COLUMNS:
        op.drop_column("records", name)
