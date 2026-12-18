"""The gateway refuses tokens issued before identity-service withdrew them."""

from __future__ import annotations

import httpx
from api_gateway.sessions import SessionCheck

from finsight_common.auth import Principal

STATUS = {
    "ann": {"active": True, "tokens_valid_after": 1000},
    "bob": {"active": False, "tokens_valid_after": None},
    "cat": {"active": True, "tokens_valid_after": None},
}


def _client(calls: list[str], *, down: bool = False) -> httpx.AsyncClient:
    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if down:
            return httpx.Response(503)
        return httpx.Response(200, json=STATUS[request.url.path.split("/")[3]])

    return httpx.AsyncClient(transport=httpx.MockTransport(handle))


def _p(who: str, iat: int | None = 2000, kind: str = "bearer") -> Principal:
    return Principal(who, "t1", set(), token_type=kind, issued_at=iat)


async def test_tokens_from_before_a_sign_out_are_refused() -> None:
    calls: list[str] = []
    check = SessionCheck("http://identity")
    async with _client(calls) as client:
        assert await check.still_valid(client, _p("ann", 1000))
        assert not await check.still_valid(client, _p("ann", 999))
        assert not await check.still_valid(client, _p("bob"))
        assert await check.still_valid(client, _p("cat", None))
        assert await check.still_valid(client, _p("zed", kind="api_key"))
    assert calls == [
        "/internal/clients/ann/session-status",
        "/internal/clients/bob/session-status",
        "/internal/clients/cat/session-status",
    ]  # cached, and never asked about API keys


async def test_identity_being_down_does_not_lock_everyone_out() -> None:
    calls: list[str] = []
    check = SessionCheck("http://identity")
    async with _client(calls, down=True) as client:
        assert await check.still_valid(client, _p("ann", 1))
