# ruff: noqa: S310 - BASE is set by smoke-test.sh, never by outside input
"""Smoke test: the ledger, customer statements, and a maker-checker approval via the gateway.

Reads BASE and TOKEN (an admin's) from the environment; run by smoke-test.sh.
"""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

BASE, ADMIN = os.environ["BASE"], os.environ["TOKEN"]


def call(method, path, token, body=None):
    req = urllib.request.Request(
        BASE + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"authorization": f"Bearer {token}", "content-type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as exc:
        return exc.code, None


def ok(result):
    assert result[0] < 300, result
    return result[1]


page = ok(call("GET", "/v1/transactions?q=kigali", ADMIN))
assert any(r["counterparty"] and r["reference"] == "INV-440" for r in page["items"]), page
print(f"  ok - ledger search found {page['total']} Kigali Foods records")
insights = ok(call("GET", "/v1/transactions/insights", ADMIN))
assert insights["invoiced_minor"] > 0 and insights["money_out_minor"] > 0, insights
print("  ok - cash insights")
owed = ok(call("GET", "/v1/counterparties?q=kigali%20foods", ADMIN))
customer = owed["items"][0]
find = urllib.parse.urlencode({"key": customer["key"], "currency": owed["currency"]})
statement = ok(call("GET", f"/v1/counterparties/statement?{find}", ADMIN))
assert any(i["reference"] == "INV-440" for i in statement["invoices"]), statement
assert sum(i["open_minor"] for i in statement["invoices"]) == customer["open_minor"], statement
print(f"  ok - customer directory and the statement for {customer['name']}")

# A match that a person rejects reopens its invoice, which can then be marked as paid.
run = ok(call("POST", "/v1/reconciliation/run", ADMIN, {"scope": "payment_invoice"}))
match = run["matches"][0]
review = f"/v1/reconciliation/matches/{match['id']}/review"
ok(call("POST", review, ADMIN, {"decision": "reject"}))
invoice = match["invoice_ids"][0]
assert ok(call("GET", f"/v1/transactions/{invoice}", ADMIN))["status"] == "open"
ask = {
    "action": "mark_invoice_paid",
    "params": {"target_id": invoice, "note": "smoke test"},
    "dry_run": False,
}
request = ok(call("POST", "/v1/actions/execute", ADMIN, ask))
approve = f"/v1/actions/requests/{request['action_id']}/approve"
assert call("POST", approve, ADMIN, {})[0] == 403, "the requester approved their own request"

name = "smoke-" + os.urandom(4).hex()
member = ok(call("POST", "/v1/members", ADMIN, {"client_id": name, "role": "admin"}))
form = {
    "grant_type": "client_credentials",
    "client_id": name,
    "client_secret": member["client_secret"],
}
with urllib.request.urlopen(
    BASE + "/v1/auth/token", data=urllib.parse.urlencode(form).encode(), timeout=30
) as resp:
    checker = json.load(resp)["access_token"]
done = ok(call("POST", approve, checker, {}))
assert done["status"] == "completed", done
ok(call("POST", "/v1/reconciliation/run", ADMIN, {"scope": "payment_invoice"}))
record = ok(call("GET", f"/v1/transactions/{invoice}", ADMIN))
assert record["status"] == "paid" and record["settled"]["by"] == name, record
hidden = call("POST", f"/internal/records/{invoice}/reopen", checker, {})
assert hidden[0] == 404, f"the internal API is reachable from outside: {hidden}"
print("  ok - a second person approved, and the invoice stayed paid after another run")

# Removing someone ends the session they already have, not just their next sign-in.
ok(call("DELETE", f"/v1/members/{name}", ADMIN))
for _ in range(25):  # the gateway re-checks every 15 seconds at most
    if call("GET", "/v1/transactions?limit=1", checker)[0] == 401:
        break
    time.sleep(1)
else:
    raise AssertionError("a removed person's session still works")
print("  ok - a removed person was signed out straight away")

made = ok(call("POST", "/v1/api-keys", ADMIN, {"name": "smoke", "scopes": ["transactions:read"]}))
req = urllib.request.Request(
    BASE + "/v1/transactions?limit=1", headers={"x-api-key": made["api_key"]}
)
with urllib.request.urlopen(req, timeout=30) as resp:
    assert resp.status == 200
keys = ok(call("GET", "/v1/api-keys", ADMIN))
assert any(k["id"] == made["id"] and k["status"] == "active" for k in keys), keys
ok(call("DELETE", f"/v1/api-keys/{made['id']}", ADMIN))
assert (
    next(k for k in ok(call("GET", "/v1/api-keys", ADMIN)) if k["id"] == made["id"])["status"]
    == "revoked"
)
print("  ok - an API key worked, was listed and was revoked")
