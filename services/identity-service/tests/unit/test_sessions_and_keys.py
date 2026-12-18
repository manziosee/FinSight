"""Sessions that end on demand, sign-in lockout, and the API key lifecycle, through the API."""

from __future__ import annotations

import datetime as dt

import httpx
import jwt
import pytest
from identity_service import main
from identity_service.models import ApiKey, OAuthClient
from identity_service.service import MAX_FAILED_SIGN_INS, ROLE_SCOPES

from finsight_common.db import Database


@pytest.fixture
async def api(tmp_path, monkeypatch):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/identity.db")
    await db.create_all()
    monkeypatch.setattr(main, "db", db)
    async with db.session() as s:
        for cid, role, tenant in [
            ("ann", "admin", "t1"),
            ("bob", "analyst", "t1"),
            ("eve", "admin", "t2"),
        ]:
            await main.identity.upsert_client(
                s,
                client_id=cid,
                client_secret=f"{cid}-pw",
                tenant_id=tenant,
                scopes=ROLE_SCOPES[role],
            )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=main.app), base_url="http://t"
    ) as client:
        client.db = db  # type: ignore[attr-defined]
        yield client
    await db.dispose()


async def _sign_in(api, who: str, secret: str | None = None) -> httpx.Response:
    return await api.post(
        "/v1/auth/token",
        data={
            "grant_type": "client_credentials",
            "client_id": who,
            "client_secret": secret or f"{who}-pw",
        },
    )


async def _token(api, who: str) -> dict:
    resp = await _sign_in(api, who)
    assert resp.status_code == 200, resp.text
    return {"authorization": f"Bearer {resp.json()['access_token']}"}


async def _status(api, who: str) -> dict:
    return (await api.get(f"/internal/clients/{who}/session-status")).json()


def _iat(headers: dict) -> int:
    return jwt.decode(headers["authorization"][7:], options={"verify_signature": False})["iat"]


async def test_sign_out_everywhere_refuses_older_tokens(api) -> None:
    ann = await _token(api, "ann")
    assert await _status(api, "ann") == {"active": True, "tokens_valid_after": None}
    assert (await api.post("/v1/auth/sign-out-everywhere", headers=ann)).status_code == 204
    after = (await _status(api, "ann"))["tokens_valid_after"]
    assert after >= _iat(ann)
    assert _iat(await _token(api, "ann")) >= after  # signing in again works


async def test_suspending_a_member_ends_their_sessions(api) -> None:
    ann = await _token(api, "ann")
    assert (await api.patch("/v1/members/bob", json={"is_active": False}, headers=ann)).is_success
    assert (await _status(api, "bob"))["active"] is False
    assert (await _sign_in(api, "bob")).status_code == 401
    await api.patch("/v1/members/bob", json={"is_active": True, "role": "viewer"}, headers=ann)
    assert (await _status(api, "bob"))["tokens_valid_after"] is not None
    assert (await api.post("/v1/members/bob/reset-secret", headers=ann)).is_success
    assert (await _sign_in(api, "bob")).status_code == 401  # the old secret is gone
    assert (await _status(api, "nobody"))["active"] is False


async def test_repeated_failures_lock_the_account_for_a_while(api) -> None:
    for _ in range(MAX_FAILED_SIGN_INS):
        assert (await _sign_in(api, "bob", "guess")).status_code == 401
    locked = await _sign_in(api, "bob")  # even the right secret, for now
    assert locked.status_code == 429 and "15 minutes" in locked.json()["detail"]
    async with api.db.session() as s:
        bob = await s.get(OAuthClient, "bob")
        bob.locked_until = dt.datetime.now(dt.UTC) - dt.timedelta(seconds=1)
    assert (await _sign_in(api, "bob")).status_code == 200
    # an unknown name gets the same answer as a wrong secret
    assert (await _sign_in(api, "nobody", "x")).json()["detail"] == (
        await _sign_in(api, "ann", "x")
    ).json()["detail"]


async def test_api_keys_expire_follow_their_owner_and_can_be_revoked(api) -> None:
    ann, bob = await _token(api, "ann"), await _token(api, "bob")
    made = await api.post(
        "/v1/api-keys",
        json={"name": "ci", "scopes": ["transactions:read", "data:write"], "expires_in_days": 30},
        headers=ann,
    )
    assert made.status_code == 201, made.text
    key = made.json()
    expires = dt.datetime.fromisoformat(key["expires_at"])
    assert dt.timedelta(days=29) < expires - dt.datetime.now(dt.UTC) <= dt.timedelta(days=30)

    async def introspect() -> dict:
        return (await api.post("/v1/api-keys/introspect", json={"api_key": key["api_key"]})).json()

    assert (await introspect())["scopes"] == ["data:write", "transactions:read"]
    # a lower role narrows what the key can do; suspending the owner stops it
    async with api.db.session() as s:
        (await s.get(OAuthClient, "ann")).scopes = " ".join(ROLE_SCOPES["viewer"])
    assert (await introspect())["scopes"] == ["transactions:read"]
    async with api.db.session() as s:
        (await s.get(OAuthClient, "ann")).is_active = False
    assert (await introspect()) == {"active": False}
    async with api.db.session() as s:
        ann_row = await s.get(OAuthClient, "ann")
        ann_row.is_active, ann_row.scopes = True, " ".join(ROLE_SCOPES["admin"])
    ann = await _token(api, "ann")

    # listing: an admin sees everyone's keys in the workspace, others only their own
    bob_key = await api.post("/v1/api-keys", json={"name": "mine", "scopes": []}, headers=bob)
    assert bob_key.status_code == 403  # analysts can't make keys
    listed = (await api.get("/v1/api-keys", headers=ann)).json()
    assert [(k["name"], k["status"], k["is_yours"]) for k in listed] == [("ci", "active", True)]
    assert "api_key" not in listed[0]
    assert (await api.get("/v1/api-keys", headers=await _token(api, "eve"))).json() == []

    # revoking: not from another workspace, then for real, and twice is fine
    eve = await _token(api, "eve")
    assert (await api.delete(f"/v1/api-keys/{key['id']}", headers=eve)).status_code == 404
    assert (await api.delete(f"/v1/api-keys/{key['id']}", headers=ann)).status_code == 204
    assert (await api.delete(f"/v1/api-keys/{key['id']}", headers=ann)).status_code == 204
    assert (await introspect()) == {"active": False}
    assert (await api.get("/v1/api-keys", headers=ann)).json()[0]["status"] == "revoked"

    async with api.db.session() as s:
        old = ApiKey(
            tenant_id="t1",
            client_id="ann",
            name="old",
            key_hash="h",
            scopes="audit:read",
            expires_at=dt.datetime.now(dt.UTC) - dt.timedelta(days=1),
        )
        s.add(old)
    statuses = {k["name"]: k["status"] for k in (await api.get("/v1/api-keys", headers=ann)).json()}
    assert statuses == {"ci": "revoked", "old": "expired"}
    too_long = {"name": "x", "scopes": [], "expires_in_days": 366}
    assert (await api.post("/v1/api-keys", json=too_long, headers=ann)).status_code == 422
