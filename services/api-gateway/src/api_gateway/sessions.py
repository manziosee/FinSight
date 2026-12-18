"""Refuses access tokens that identity-service has since withdrawn.

Tokens are signed and checked without a database, so on their own they stay valid until
they expire. identity-service records a moment before which a client's tokens no longer
count (sign out everywhere, suspension, a new secret or role); this asks for it, briefly
cached so most requests cost nothing.
"""

from __future__ import annotations

import time

import httpx

from finsight_common.auth import Principal
from finsight_common.logging import get_logger

_log = get_logger("api-gateway.sessions")
_TTL = 15.0  # how long a sign-out can take to reach every request


class SessionCheck:
    def __init__(self, identity_url: str) -> None:
        self._url = identity_url.rstrip("/")
        self._cache: dict[str, tuple[float, dict]] = {}

    async def _status(self, client: httpx.AsyncClient, subject: str) -> dict | None:
        cached = self._cache.get(subject)
        if cached and cached[0] > time.monotonic():
            return cached[1]
        try:
            resp = await client.get(
                f"{self._url}/internal/clients/{subject}/session-status", timeout=3.0
            )
            resp.raise_for_status()
            status = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            # Identity also signs every token, so it being down is an outage of its own;
            # use the last answer if there is one rather than locking everybody out.
            _log.warning("sessions.status_unavailable", error=str(exc))
            return cached[1] if cached else None
        if len(self._cache) > 10_000:
            self._cache.clear()
        self._cache[subject] = (time.monotonic() + _TTL, status)
        return status

    async def still_valid(self, client: httpx.AsyncClient, principal: Principal) -> bool:
        if principal.token_type != "bearer":  # noqa: S105 - a token kind, not a secret
            return True  # API keys are checked when they are introspected
        status = await self._status(client, principal.subject)
        if status is None:
            return True
        if not status.get("active"):
            return False
        after = status.get("tokens_valid_after")
        return after is None or (principal.issued_at or 0) >= after
