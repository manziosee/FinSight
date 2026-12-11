"""admins can approve actions

Revision ID: 0002_approve_scope
Revises: 0001_initial
Create Date: 2026-12-11

Data only: clients that manage the workspace get the new ``actions:approve`` scope, so
existing admins keep the full admin role. Safe to run on an empty or updated database.
"""

import sqlalchemy as sa
from alembic import op

revision = "0002_approve_scope"
down_revision = "0001_initial"
branch_labels = None
depends_on = None

_SCOPE = "actions:approve"


def _update(change) -> None:
    bind = op.get_bind()
    clients = sa.table(
        "oauth_clients", sa.column("client_id", sa.String), sa.column("scopes", sa.Text)
    )
    for client_id, scopes in bind.execute(sa.select(clients.c.client_id, clients.c.scopes)).all():
        have = set(scopes.split())
        new = change(have)
        if new != have:
            bind.execute(
                clients.update()
                .where(clients.c.client_id == client_id)
                .values(scopes=" ".join(sorted(new)))
            )


def upgrade() -> None:
    _update(lambda have: have | {_SCOPE} if "members:manage" in have else have)


def downgrade() -> None:
    _update(lambda have: have - {_SCOPE})
