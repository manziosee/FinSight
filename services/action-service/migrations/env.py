import os

from finsight_common.alembic_env import run

run(
    dsn=os.environ.get(
        "FINSIGHT_ACTION_DB_DSN",
        "postgresql+asyncpg://finsight:finsight_local_pw@localhost:5432/action",
    ),
    target_metadata_modules=["action_service.models"],
)
