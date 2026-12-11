# action-service

Actions on a workspace's books with maker-checker control: one person asks, a **different**
person approves, and only then is the action carried out. Owns the `action` PostgreSQL
database.

| Action | Approval | What happens |
|---|---|---|
| `mark_invoice_paid` | yes | The invoice is settled; later reconciliation runs leave it alone |
| `reopen_invoice` | yes | Undoes a settlement |
| `send_payment_reminder` | yes | Produces a ready-to-send message. FinSight does not send email |
| `flag_transaction`, `clear_flag` | no | Marks a transaction for follow-up |
| `create_reconciliation_run` | no | Runs reconciliation |

| Endpoint | Scope |
|---|---|
| `GET /v1/actions/catalog` | `actions:execute` |
| `POST /v1/actions/execute` | `actions:execute` plus the action's own scopes; `dry_run` defaults to true |
| `GET /v1/actions/requests?state=waiting\|done\|all` | `actions:execute` |
| `POST /v1/actions/requests/{id}/approve` | `actions:approve`, and not the requester. Also retries a failed request |
| `POST /v1/actions/requests/{id}/reject` | `actions:approve`, and not the requester |
| `POST /v1/actions/requests/{id}/cancel` | `actions:execute`, requester only |

The service has no authority of its own. It calls reconciliation-service with the acting
person's credentials, through `/internal/...` endpoints that the gateway does not route.
Approvals are claimed in one SQL update, so two people approving at once act only once.

Port 8000 (`/health`, `/ready`, `/metrics`, `/docs`). Shared building blocks come from
[finsight-common](../../libs/finsight-common). See [ARCHITECTURE.md](../../ARCHITECTURE.md).
