from __future__ import annotations

from functools import lru_cache

from finsight_common.config import ServiceSettings


class Settings(ServiceSettings):
    service_name: str = "action-service"

    action_db_dsn: str = "postgresql+asyncpg://finsight:finsight_local_pw@localhost:5432/action"
    reconciliation_url: str = "http://reconciliation-service:8000"


@lru_cache
def get_settings() -> Settings:
    return Settings()
