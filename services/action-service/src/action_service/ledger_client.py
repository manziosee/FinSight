"""Calls reconciliation-service with the acting person's own credentials, so the workspace
and permissions are always theirs: action-service has no authority of its own."""

from __future__ import annotations

from typing import Any

import httpx

from finsight_common.errors import ConflictError, FinSightError, NotFoundError


class UpstreamError(FinSightError):
    status_code = 502
    title = "Bad Gateway"
    type = "https://docs.finsight.dev/errors/upstream"


class LedgerClient:
    def __init__(self, base_url: str, *, transport: httpx.AsyncBaseTransport | None = None):
        # Below the gateway's 30s budget, so the caller sees our error and not a timeout.
        self._http = httpx.AsyncClient(base_url=base_url, timeout=25.0, transport=transport)

    async def close(self) -> None:
        await self._http.aclose()

    async def _call(self, method: str, path: str, auth: dict[str, str], body: Any = None) -> dict:
        try:
            resp = await self._http.request(method, path, headers=auth, json=body)
        except httpx.HTTPError as exc:
            raise UpstreamError("the ledger didn't respond; try again in a moment") from exc
        if resp.is_success:
            return resp.json()
        try:
            detail = resp.json().get("detail")
        except ValueError:
            detail = None
        if resp.status_code == 404:
            raise NotFoundError("that transaction no longer exists")
        if resp.status_code == 409:
            raise ConflictError(detail or "the transaction changed in the meantime")
        if resp.status_code in (401, 403):
            error = FinSightError(detail or "you don't have access to do this")
            error.status_code, error.title = resp.status_code, "Forbidden"
            raise error
        raise UpstreamError("the ledger could not complete this; try again in a moment")

    async def record(self, record_id: str, auth: dict[str, str]) -> dict:
        return await self._call("GET", f"/v1/transactions/{record_id}", auth)

    async def change(self, record_id: str, verb: str, auth: dict[str, str], note: str | None):
        return await self._call(
            "POST", f"/internal/records/{record_id}/{verb}", auth, {"note": note}
        )

    async def run_reconciliation(self, auth: dict[str, str]) -> dict:
        return await self._call(
            "POST", "/v1/reconciliation/run", auth, {"scope": "payment_invoice"}
        )
