/** Plain wording for audit log entries ("POST /v1/auth/token" → "Signed in"). */
const LABELS: [RegExp, string, string?][] = [
    [/^POST \/v1\/auth\/token$/, "Signed in", "Failed sign-in"],
    [/^POST \/v1\/auth\/sign-out-everywhere$/, "Signed out on every device"],
    [/^POST \/v1\/api-keys$/, "Created an API key"],
    [/^DELETE \/v1\/api-keys\/[^/]+$/, "Revoked an API key"],
    [/^POST \/v1\/members$/, "Added a person"],
    [/^PATCH \/v1\/members\/[^/]+$/, "Changed someone's access"],
    [/^POST \/v1\/members\/[^/]+\/reset-secret$/, "Reset someone's sign-in secret"],
    [/^DELETE \/v1\/members\/[^/]+$/, "Removed a person"],
    [/^POST \/v1\/data\/(upload|ingest)$/, "Uploaded a file"],
    [/^POST \/v1\/reconciliation\/run$/, "Ran a reconciliation"],
    [/^POST \/v1\/reconciliation\/matches\/[^/]+\/review$/, "Reviewed a match"],
    [/^POST \/v1\/actions\/execute$/, "Asked for an action"],
    [/^POST \/v1\/actions\/requests\/[^/]+\/approve$/, "Approved a request"],
    [/^POST \/v1\/actions\/requests\/[^/]+\/reject$/, "Turned down a request"],
    [/^POST \/v1\/actions\/requests\/[^/]+\/cancel$/, "Withdrew a request"],
    [/^POST \/v1\/financial\/ask$/, "Asked FinSight a question"],
    [/^POST \/v1\/transactions\/explain$/, "Asked for an explanation"],
    [/^POST \/v1\/forecast$/, "Ran a cash forecast"],
    [/^POST \/v1\/anomalies\/detect$/, "Scanned for anomalies"],
];

export function auditLabel(action: string, outcome: string): string {
    const hit = LABELS.find(([re]) => re.test(action));
    if (!hit) return action;
    return outcome !== "allow" && hit[2] ? hit[2] : hit[1];
}

export const outcomeLabel = (outcome: string) =>
    outcome === "allow" ? "Done" : outcome === "deny" ? "Refused" : "Failed";

export const isSignIn = (action: string) => action === "POST /v1/auth/token";
