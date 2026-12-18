"""end sessions on demand, lock out repeated failed sign-ins, expiring and revocable API keys

Revision ID: 0003_sessions_and_key_lifecycle
Revises: 0002_approve_scope
Create Date: 2026-12-18
"""

import sqlalchemy as sa
from alembic import op

revision = "0003_sessions_and_key_lifecycle"
down_revision = "0002_approve_scope"
branch_labels = None
depends_on = None

_WHEN = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.add_column("oauth_clients", sa.Column("tokens_valid_after", _WHEN, nullable=True))
    op.add_column(
        "oauth_clients",
        sa.Column("failed_logins", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column("oauth_clients", sa.Column("locked_until", _WHEN, nullable=True))
    op.add_column("api_keys", sa.Column("expires_at", _WHEN, nullable=True))
    op.add_column("api_keys", sa.Column("revoked_at", _WHEN, nullable=True))


def downgrade() -> None:
    op.drop_column("api_keys", "revoked_at")
    op.drop_column("api_keys", "expires_at")
    op.drop_column("oauth_clients", "locked_until")
    op.drop_column("oauth_clients", "failed_logins")
    op.drop_column("oauth_clients", "tokens_valid_after")
