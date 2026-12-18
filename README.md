# FinSight

**Know which invoices are paid, which are not, and why.**

[![CI](https://github.com/manziosee/FinSight/actions/workflows/ci.yml/badge.svg)](https://github.com/manziosee/FinSight/actions/workflows/ci.yml)
[![Security](https://github.com/manziosee/FinSight/actions/workflows/security.yml/badge.svg)](https://github.com/manziosee/FinSight/actions/workflows/security.yml)
[![Fly Deploy](https://github.com/manziosee/FinSight/actions/workflows/fly-deploy.yml/badge.svg)](https://github.com/manziosee/FinSight/actions/workflows/fly-deploy.yml)

FinSight reads the financial files a business already has (bank statements, mobile money,
invoices, exports), in CSV, JSON, Excel or PDF and in any currency. It matches payments to
invoices, explains every match and every leftover, and shows who still owes what. It comes as
a web workspace for finance teams and an API for developers.

[**Open the workspace**](https://finsight-hq.vercel.app/app) ·
[**API reference**](https://finsight-hq.vercel.app/developers) ·
[OpenAPI docs](https://finsight-api-gateway.fly.dev/docs) ·
[Architecture](ARCHITECTURE.md)

To look around, open the workspace and press **Sign in**: a demo account with example data is
already filled in.

![Home: cash collected, money still owed, monthly invoiced and received, unpaid invoices by age](docs/images/home.png)

## Contents

[What it does](#what-it-does) · [Quick start](#quick-start) · [Using the API](#using-the-api) ·
[Roles and approvals](#roles-and-approvals) · [How it works](#how-it-works) ·
[Services](#services) · [Development](#development) · [Deployment](#deployment) ·
[Security](#security)

## What it does

| | |
|---|---|
| **Reconciliation** | Matches payments to invoices, including part payments, one payment for several invoices, and small over or under payments. Each match has a confidence score and a reason. Uncertain ones wait for a person, and their decisions tune later scores. |
| **Transactions** | Every record from your files in one searchable, filterable list. Open one to see the original row and what it was matched with. Export to CSV. |
| **Cash insights** | Invoiced, received and spent per month, unpaid invoices by age, average days to pay, and who owes the most. |
| **Customers and statements** | Who owes you, how old each unpaid invoice is and how fast they usually pay, with a statement to download as a PDF or send by email. |
| **Security** | Sign out on every device, accounts locked after repeated wrong secrets, people signed out the moment they are suspended, and API keys that expire and can be revoked. See the [Security page](https://finsight-hq.vercel.app/security). |
| **Approvals** | Mark an invoice as paid, reopen it, or prepare a payment reminder. One person asks and a different person approves. |
| **Ask FinSight** | Questions in plain language, answered from your own figures. |
| **Team and audit** | Add people as admin, analyst or viewer. Every change is recorded with who made it. |

Anomaly detection and forecasting work but are still simple: rules with basic statistics, and a
straight-line projection.

<details>
<summary><b>More screenshots</b></summary>

**Transactions**
![Transactions list with search, filters, totals and status](docs/images/transactions.png)

**One invoice, with the actions you can request**
![Invoice details with the payment it was matched to](docs/images/record.png)

**Approvals**
![Requests waiting for a second person](docs/images/approvals.png)

</details>

## Quick start

You need Docker and [uv](https://docs.astral.sh/uv/).

```bash
make bootstrap     # create .env and generate local secrets
make up            # build and start the whole stack
make seed          # load demo invoices and a bank statement
```

Open **http://localhost:3400** and sign in with `demo-client` / `demo-secret`. Then run
`make smoke` to check the whole path, from upload to a two-person approval.

Already running an older copy? `action-service` now needs its own database, and Postgres only
creates databases on first start. Add it once:

```bash
docker compose exec postgres createdb -U finsight action
```

AI answers need a provider key (Anthropic, Groq or OpenRouter) or a local Ollama, set in
`.env`. Without one, FinSight uses a built-in offline fallback.

## Using the API

Exchange a client ID and secret for a token, then call any endpoint:

```bash
BASE=http://localhost:8088   # or https://finsight-api-gateway.fly.dev
TOKEN=$(curl -s -X POST $BASE/v1/auth/token \
  -d grant_type=client_credentials -d client_id=demo-client -d client_secret=demo-secret \
  | jq -r .access_token)

# Upload an invoice export, then a bank statement
curl -s -X POST "$BASE/v1/data/upload?source=erp"  -H "Authorization: Bearer $TOKEN" \
  -F "file=@scripts/demo-data/invoices.csv;type=text/csv"
curl -s -X POST "$BASE/v1/data/upload?source=bank" -H "Authorization: Bearer $TOKEN" \
  -F "file=@scripts/demo-data/bank-statement.csv;type=text/csv"

# Match payments to invoices (uploads take a few seconds to process first)
curl -s -X POST $BASE/v1/reconciliation/run -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"scope":"payment_invoice"}' | jq

# What is still unpaid?
curl -s "$BASE/v1/transactions?status=open&status=partially_paid" \
  -H "Authorization: Bearer $TOKEN" | jq
```

`demo-secret` only works locally. Servers can use a scoped API key (`X-API-Key`) instead of a
token. Amounts are whole numbers: the amount times 100, in every currency including RWF.

Every endpoint, with the permission it needs, is on the
[Developers page](https://finsight-hq.vercel.app/developers).

## Roles and approvals

| | Viewer | Analyst | Admin |
|---|:-:|:-:|:-:|
| See transactions, matches and insights, and ask questions | ✅ | ✅ | ✅ |
| Upload files, run reconciliation, request actions | | ✅ | ✅ |
| See the audit log | ✅ | | ✅ |
| Approve actions, manage people and API keys | | | ✅ |

Nobody can approve their own request, so a workspace needs two admins to use approvals.
Approved payment reminders are written for you to send; FinSight does not send email.

## How it works

```mermaid
flowchart LR
  user([Finance team]) --> FE[frontend<br/>session cookie · /api proxy]
  FE -->|server-side, JWT| GW
  client([API client / Console]) -->|HTTPS + JWT or API key| GW[api-gateway<br/>auth · rate limit · routing]
  GW --> ID[identity-service<br/>OAuth2 · API keys · JWKS]
  GW --> IN[ingestion-service]
  IN -->|raw file| S3[(Object storage)]
  IN -->|outbox → data.ingested| K[[Kafka API<br/>Redpanda / MSK]]
  K --> NO[normalization-service<br/>parse · entity resolution]
  NO -->|reads raw file| S3
  NO -->|transaction.normalized| K
  K --> GR[graph-service] --> NEO[(Neo4j<br/>financial graph)]
  K --> RE[reconciliation-service<br/>match · explain · learn] --> PG[(PostgreSQL)]
  GW --> AC[action-service<br/>request · approve · carry out] -->|approved change| RE
  AC --- PG
  GW --> IT[intelligence-service] -->|evidence| RE
  IT -.->|redacted prompt| LLM{{AI provider}}
  ID --- PG
  IN --- PG
  NO --- PG
  GW --- RD[(Redis<br/>rate limits)]
```

1. **Sign in.** Client credentials or an API key give access to one workspace. Every query is
   limited to it.
2. **Upload.** The raw file goes to object storage. The upload record and its event are saved
   in one database transaction, so neither can exist without the other.
3. **Normalize.** Each row becomes the same kind of record: amount, ISO currency, date,
   customer or supplier, reference, and a confidence score.
4. **Connect and reconcile.** graph-service links customers, invoices and payments in Neo4j.
   reconciliation-service matches payments to invoices and keeps the ledger.
5. **Explain.** intelligence-service gathers the real figures, removes personal details, and
   asks the AI provider to describe them.
6. **Act.** action-service stores each request and carries it out after approval, with the
   approver's own permissions.

More: [ARCHITECTURE.md](ARCHITECTURE.md), the [decision records](docs/adr/) and the
[threat model](docs/architecture/threat-model.md).

## Services

| Service | Role | Status |
|---|---|---|
| [api-gateway](services/api-gateway) | Sign-in checks, routing, rate limits, combined OpenAPI spec | ✅ |
| [identity-service](services/identity-service) | Workspaces, people and roles, API keys, tokens, audit log | ✅ |
| [ingestion-service](services/ingestion-service) | Accepts files and tracks their progress | ✅ |
| [normalization-service](services/normalization-service) | Turns files into uniform records | ✅ |
| [graph-service](services/graph-service) | Links customers, invoices and payments (Neo4j) | ✅ |
| [reconciliation-service](services/reconciliation-service) | Matching, review queue, transactions ledger, cash insights | ✅ |
| [intelligence-service](services/intelligence-service) | Explanations and answers, with the AI provider you choose | ✅ |
| [action-service](services/action-service) | Requests, approvals and carrying them out | ✅ |
| [anomaly-service](services/anomaly-service) | Duplicates and unusual amounts | 🧪 basic |
| [forecast-service](services/forecast-service) | Cash projection | 🧪 basic |
| [frontend](frontend) | The web workspace | ✅ |
| [console](console) | Older reference UI, replaced by `frontend` | legacy |

The frontend keeps the access token on its own server, in an httpOnly cookie, so the browser
never sees it. What it still needs from the API is listed in
[frontend/API-GAPS.md](frontend/API-GAPS.md).

```
services/          one FastAPI service per directory (src/, tests/, migrations/)
libs/              finsight-common: app factory, auth, events, outbox, telemetry
frontend/          web workspace (TanStack Start)
deploy/            Fly.io, Helm and Terraform
infra/             local Compose config
docs/              decision records, runbooks, threat model, OpenAPI specs
```

## Tech stack

| Layer | Technology |
|---|---|
| Services | ![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white) ![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white) ![Pydantic](https://img.shields.io/badge/Pydantic-E92063?logo=pydantic&logoColor=white) ![SQLAlchemy](https://img.shields.io/badge/SQLAlchemy-D71F00?logo=sqlalchemy&logoColor=white) ![uv](https://img.shields.io/badge/uv-workspace-DE5FE9?logo=uv&logoColor=white) |
| Frontend | ![TanStack Start](https://img.shields.io/badge/TanStack_Start-FF4154?logo=reactquery&logoColor=white) ![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-06B6D4?logo=tailwindcss&logoColor=white) ![shadcn/ui](https://img.shields.io/badge/shadcn%2Fui-000000?logo=shadcnui&logoColor=white) ![Bun](https://img.shields.io/badge/Bun-000000?logo=bun&logoColor=white) ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?logo=vitest&logoColor=white) |
| Console | ![Next.js](https://img.shields.io/badge/Next.js-000000?logo=nextdotjs&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB) |
| Events | ![Apache Kafka](https://img.shields.io/badge/Kafka_API-231F20?logo=apachekafka&logoColor=white) ![Redpanda](https://img.shields.io/badge/Redpanda-E2401B) |
| Data | ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white) ![Neo4j](https://img.shields.io/badge/Neo4j-5-4581C3?logo=neo4j&logoColor=white) ![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white) ![S3](https://img.shields.io/badge/S3_object_storage-569A31) |
| AI | ![Anthropic](https://img.shields.io/badge/Anthropic_Claude-191919?logo=anthropic&logoColor=white) ![Groq](https://img.shields.io/badge/Groq-F55036?logoColor=white) ![OpenRouter](https://img.shields.io/badge/OpenRouter-6566F1?logoColor=white) ![Ollama](https://img.shields.io/badge/Ollama-000000?logo=ollama&logoColor=white) (bring-your-own-AI, offline fallback) |
| Observability | ![OpenTelemetry](https://img.shields.io/badge/OpenTelemetry-425CC7?logo=opentelemetry&logoColor=white) ![Prometheus](https://img.shields.io/badge/Prometheus-E6522C?logo=prometheus&logoColor=white) ![Grafana](https://img.shields.io/badge/Grafana-F46800?logo=grafana&logoColor=white) ![Jaeger](https://img.shields.io/badge/Jaeger-66CFE3) |
| Runtime & edge | ![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white) ![Traefik](https://img.shields.io/badge/Traefik-24A1C1?logo=traefikproxy&logoColor=white) ![Fly.io](https://img.shields.io/badge/Fly.io-24175B?logo=flydotio&logoColor=white) ![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white) |
| Cloud (AWS path) | ![Kubernetes](https://img.shields.io/badge/EKS_/_Kubernetes-326CE5?logo=kubernetes&logoColor=white) ![Helm](https://img.shields.io/badge/Helm-0F1689?logo=helm&logoColor=white) ![Terraform](https://img.shields.io/badge/Terraform-844FBA?logo=terraform&logoColor=white) ![AWS](https://img.shields.io/badge/AWS-FF9900) |
| CI/CD & security | ![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-2088FF?logo=githubactions&logoColor=white) ![Ruff](https://img.shields.io/badge/Ruff-D7FF64?logo=ruff&logoColor=black) ![Trivy](https://img.shields.io/badge/Trivy-1904DA?logo=aqua&logoColor=white) ![Semgrep](https://img.shields.io/badge/Semgrep-2C2C2C) ![Gitleaks](https://img.shields.io/badge/Gitleaks-CB2026) |

## Development

```bash
make install    # install the Python workspace
make lint       # ruff and mypy
make test       # unit tests
make test-all   # plus integration tests (needs Docker)
make openapi    # regenerate docs/api (CI fails if it is stale)
```

The frontend needs [Bun](https://bun.sh):

```bash
cd frontend
bun install
FINSIGHT_API_URL=http://localhost:8088 bun run dev   # http://localhost:3500
bun run lint && bun run typecheck && bun run test
```

Standards and the contribution flow are in [CONTRIBUTING.md](CONTRIBUTING.md).

<details>
<summary><b>Local services and URLs</b></summary>

| Piece | Local stand-in |
|---|---|
| Kafka | Redpanda |
| PostgreSQL | `postgres:16` (one database per service) |
| Graph | Neo4j Community |
| Object storage | SeaweedFS (S3 API) |
| Rate limits | Redis (password-protected) |
| Edge | Traefik → api-gateway |
| Observability | OpenTelemetry Collector → Jaeger, Prometheus, Grafana |

All host ports bind to `127.0.0.1` (set `FINSIGHT_BIND_ADDR=0.0.0.0` in `.env` to expose them).

| URL | What |
|---|---|
| http://localhost:3400 | **Workspace frontend** — sign in with `demo-client` / `demo-secret` |
| http://localhost:3300 | Legacy console, opt-in: `docker compose --profile legacy up -d console` |
| http://localhost:8088/docs | Unified FinSight API (Traefik → gateway) |
| http://localhost:18000/docs | Gateway directly (bypasses Traefik) |
| http://localhost:18081 | Swagger UI for the committed aggregated spec |
| http://localhost:16686 | Jaeger traces |
| http://localhost:13000 | Grafana (`admin` / `GRAFANA_ADMIN_PASSWORD` from `.env`) |
| http://localhost:18082 | Redpanda console (Kafka topics) |
| http://localhost:19001 | Object-storage browser (SeaweedFS filer) |

</details>

## Deployment

**Live:** the API runs on [Fly.io](https://fly.io) in Johannesburg and the frontend on Vercel.
Only the gateway and the older console are public; the other services, Redpanda, Neo4j, Redis
and Postgres are on a private network. Each service with a database has its own database user.
Setup is scripted: [deploy/fly/README.md](deploy/fly/README.md) and
[frontend/README.md](frontend/README.md#vercel).

Merging to `main` deploys both. Fly deploys only after CI passes, and migrations run first.

| Workflow | What it does |
|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | Lint, tests, OpenAPI check, frontend checks, image builds, end-to-end smoke test |
| [`security.yml`](.github/workflows/security.yml) | Secret, dependency, code, image and infrastructure scans |
| [`fly-deploy.yml`](.github/workflows/fly-deploy.yml) | Deploys to Fly (needs the `FLY_API_TOKEN` secret) |
| [`cd-staging.yml`](.github/workflows/cd-staging.yml), [`cd-production.yml`](.github/workflows/cd-production.yml) | Deploy to AWS, once its repository variables are set |

<details>
<summary><b>AWS (Terraform and Helm)</b></summary>

An alternative for larger installations. It is defined and validated in CI but is not what
serves the live site.

VPC across 3 AZs (NAT per AZ in production) · EKS with a private API endpoint · RDS PostgreSQL
(Multi-AZ, per-service logins, TLS enforced) · MSK (SASL/SCRAM over TLS) · ElastiCache Redis
(TLS + AUTH) · S3 (versioned, SSE-KMS) accessed through IRSA · ECR (immutable tags) · ALB with
WAF · GuardDuty + CloudTrail · secrets in AWS Secrets Manager via External Secrets Operator ·
Neo4j in-cluster. Default-deny NetworkPolicies, non-root read-only containers.
[deploy/terraform/README.md](deploy/terraform/README.md) · [deploy/helm/finsight](deploy/helm/finsight).

</details>

## Security

Workspaces are isolated on every query, tokens carry only the permissions they need, and every
change is written to the audit log. Personal details are removed before anything reaches an AI
provider. Please report vulnerabilities privately: [SECURITY.md](SECURITY.md).
