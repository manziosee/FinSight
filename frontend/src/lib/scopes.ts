export /** Friendly wording for each API scope, grouped the way people think about access. */
const SCOPE_LABELS: Record<string, string> = {
    "data:write": "Upload data",
    "transactions:read": "View transactions",
    "transactions:write": "Edit transactions",
    "payments:match": "Match payments",
    "reconciliation:run": "Run reconciliation",
    "reconciliation:read": "View reconciliation",
    "graph:read": "View counterparties",
    "anomalies:read": "View anomalies",
    "financial:ask": "Ask FinSight",
    "forecast:run": "Run forecasts",
    "actions:execute": "Request actions",
    "actions:approve": "Approve actions",
    "api-keys:write": "Manage API keys",
    "audit:read": "View audit log",
    "members:manage": "Manage team",
};
