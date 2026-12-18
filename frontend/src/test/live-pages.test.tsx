import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { WorkspaceProvider } from "@/components/finsight/workspace-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
    createMemoryHistory,
    createRootRoute,
    createRouter,
    RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { SessionProvider } from "@/components/finsight/session";
import { LiveDashboard } from "@/components/finsight/live/dashboard";
import { LiveSources } from "@/components/finsight/live/sources";
import { LiveReconciliation } from "@/components/finsight/live/reconciliation";
import { LiveTransactions } from "@/components/finsight/live/transactions";
import { LiveCounterparties } from "@/components/finsight/live/counterparties";
import { LiveAsk } from "@/components/finsight/live/ask";
import { LiveAnomalies } from "@/components/finsight/live/anomalies";
import { LiveForecast } from "@/components/finsight/live/forecast";
import { LiveApprovals } from "@/components/finsight/live/approvals";
import { LiveReports } from "@/components/finsight/live/reports";
import { LiveAudit } from "@/components/finsight/live/audit";
import { LiveDevelopers } from "@/components/finsight/live/developers";
import { LiveSettings } from "@/components/finsight/live/settings";
import { Route as TeamRoute } from "@/routes/app.team";

const TeamPage = TeamRoute.options.component as ComponentType;

const match = {
    id: "m1",
    payment_id: "pay-1",
    invoice_ids: ["inv-1"],
    match_type: "exact",
    confidence: 0.92,
    amount_applied_minor: 85_000_000,
    residual_minor: 0,
    explanation: "Amount and reference agree.",
    exceptions: [],
    status: "pending",
};
const run = {
    run_id: "run-1",
    scope: "payment_invoice",
    matched: 1,
    unmatched: 1,
    exceptions: 0,
    matches: [match],
    unmatched_items: [{ record_id: "inv-9", side: "invoice", reason: "no payment found" }],
};
const summary = {
    has_data: true,
    run_id: "run-1",
    as_of: "2026-11-20T10:00:00Z",
    matched: 1,
    unmatched: 1,
    exceptions: 1,
    unmatched_items: run.unmatched_items,
    exception_matches: [{ ...match, match_type: "partial", explanation: "Paid short by a fee." }],
    open_invoices: [
        {
            id: "inv-9",
            counterparty: "abc ltd",
            amount_minor: 100_000_000,
            open_minor: 100_000_000,
            currency: "RWF",
            occurred_at: "2026-11-01T00:00:00Z",
        },
    ],
};
const record = {
    id: "rec_1",
    type: "invoice",
    direction: "inbound",
    source: "erp",
    occurred_at: "2026-12-03T00:00:00Z",
    counterparty: "Kigali Foods",
    reference: "INV-440",
    description: null,
    amount_minor: 120_000_000,
    open_minor: 120_000_000,
    currency: "RWF",
    status: "open",
    flagged: false,
};
const request = (over: object) => ({
    action: "mark_invoice_paid",
    label: "Mark invoice as paid",
    record_id: "rec_1",
    subject: record,
    note: "Paid in cash",
    status: "pending_approval",
    requires_approval: true,
    requested_by: "alice.k",
    requested_at: "2026-12-10T10:00:00Z",
    decided_by: null,
    decided_at: null,
    decision_note: null,
    result: {},
    error: null,
    can_decide: false,
    can_cancel: false,
    ...over,
});
const kigali = {
    key: "kigalifoods",
    name: "Kigali Foods",
    invoices: 2,
    invoiced_minor: 200_000_000,
    open_invoices: 1,
    open_minor: 120_000_000,
    open_over_30_days_minor: 120_000_000,
    oldest_days: 41,
    aging: [
        { bucket: "0-30", open_minor: 0, invoices: 0 },
        { bucket: "31-60", open_minor: 120_000_000, invoices: 1 },
    ],
    average_days_to_pay: 9.2,
    money_in_minor: 80_000_000,
    money_out_minor: 0,
    last_payment_at: "2026-12-04T00:00:00Z",
};
const invoiceLine = {
    id: "rec_1",
    occurred_at: "2026-11-03T00:00:00Z",
    reference: "INV-440",
    description: null,
    amount_minor: 120_000_000,
    paid_minor: 0,
    open_minor: 120_000_000,
    age_days: 41,
    status: "open",
};
const apiKey = (over: object) => ({
    id: "k1",
    name: "ERP sync",
    client_id: "demo-client",
    scopes: ["transactions:read"],
    created_at: "2026-12-01T00:00:00Z",
    last_used_at: null,
    expires_at: "2099-03-01T00:00:00Z",
    status: "active",
    is_yours: true,
    ...over,
});
const routes: [RegExp, unknown][] = [
    [
        /\/api-keys$/,
        [
            apiKey({}),
            apiKey({
                id: "k2",
                name: "Old export",
                client_id: "alice.k",
                is_yours: false,
                status: "revoked",
            }),
        ],
    ],
    [/\/api-keys\/k1$/, {}],
    [/\/auth\/sign-out-everywhere$/, {}],
    [
        /\/counterparties\/statement/,
        {
            currency: "RWF",
            as_of: "2026-12-14",
            counterparty: kigali,
            invoices: [
                invoiceLine,
                {
                    ...invoiceLine,
                    id: "rec_2",
                    reference: "INV-401",
                    open_minor: 0,
                    status: "paid",
                },
            ],
            payments: [],
        },
    ],
    [
        /\/counterparties\?/,
        {
            currencies: ["RWF"],
            currency: "RWF",
            items: [kigali],
            total: 1,
            owing: 1,
            open_minor: 120_000_000,
            open_over_30_days_minor: 120_000_000,
            unnamed_open_minor: 5_000_000,
        },
    ],
    [
        /\/api\/session$/,
        {
            authenticated: true,
            clientId: "demo-client",
            tenantId: "tenant_demo",
            scopes: [
                "audit:read",
                "data:write",
                "members:manage",
                "transactions:read",
                "actions:execute",
                "actions:approve",
            ],
            expiresAt: "2099-01-01T00:00:00Z",
            apiUrl: "https://api.example",
        },
    ],
    [/reconciliation\/summary/, summary],
    [
        /\/members$/,
        [
            {
                client_id: "demo-client",
                role: "admin",
                scopes: [],
                is_active: true,
                created_at: "2026-11-01T00:00:00Z",
                is_you: true,
            },
            {
                client_id: "alice.k",
                role: "viewer",
                scopes: [],
                is_active: false,
                created_at: "2026-11-02T00:00:00Z",
                is_you: false,
            },
        ],
    ],
    [/reconciliation\/run-1\/matches/, [match]],
    [/reconciliation\/run-1$/, run],
    [
        /\/actions\/requests\?state=waiting/,
        { items: [request({ id: "req-1", can_decide: true })], total: 1, waiting: 1 },
    ],
    [/\/actions\/requests\/req-1\/approve/, request({ id: "req-1", status: "completed" })],
    [
        /\/actions\/execute/,
        {
            action_id: "a1",
            action: "mark_invoice_paid",
            status: "pending_approval",
            requires_approval: true,
            detail: "",
        },
    ],
    [
        /\/transactions\/insights/,
        {
            currencies: ["RWF"],
            currency: "RWF",
            invoiced_minor: 200_000_000,
            collected_minor: 80_000_000,
            open_minor: 120_000_000,
            open_over_30_days_minor: 0,
            money_in_minor: 80_000_000,
            money_out_minor: 500_000,
            collection_rate: 0.4,
            average_days_to_pay: 9.2,
            monthly: [
                {
                    month: "2026-12",
                    invoiced_minor: 200_000_000,
                    money_in_minor: 80_000_000,
                    money_out_minor: 500_000,
                },
            ],
            aging: [{ bucket: "0-30", open_minor: 120_000_000, invoices: 1 }],
            top_debtors: [
                { name: "Kigali Foods", open_minor: 120_000_000, invoices: 1, oldest_days: 5 },
            ],
        },
    ],
    [
        /\/transactions\/rec_1$/,
        { ...record, original_row: {}, settled: null, flag: null, linked: [] },
    ],
    [
        /\/transactions\?/,
        {
            items: [record],
            total: 1,
            limit: 50,
            offset: 0,
            totals: [
                {
                    currency: "RWF",
                    count: 1,
                    money_in_minor: 0,
                    money_out_minor: 0,
                    invoiced_minor: 120_000_000,
                    open_minor: 120_000_000,
                },
            ],
        },
    ],
    [
        /\/forecast$/,
        {
            currency: "RWF",
            points: Array.from({ length: 56 }, (_, i) => ({
                date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`,
                projected_balance_minor: 1_000_000_00 + i,
            })),
            risk: "low",
        },
    ],
    [
        /\/audit/,
        [
            {
                tenant_id: "tenant_demo",
                actor: "demo-client",
                action: "POST /v1/reconciliation/run",
                resource: "/v1/reconciliation/run",
                outcome: "allow",
                producer: "reconciliation-service",
                occurred_at: "2026-11-20T10:00:00Z",
            },
        ],
    ],
];

beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            const hit = routes.find(([re]) => re.test(url));
            return new Response(JSON.stringify(hit ? hit[1] : {}), { status: hit ? 200 : 404 });
        }),
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function renderLive(Component: ComponentType) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rootRoute = createRootRoute({
        component: () => (
            <QueryClientProvider client={queryClient}>
                <SessionProvider>
                    <WorkspaceProvider>
                        <TooltipProvider>
                            <Component />
                        </TooltipProvider>
                    </WorkspaceProvider>
                </SessionProvider>
            </QueryClientProvider>
        ),
    });
    const router = createRouter({
        routeTree: rootRoute,
        history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    return render(<RouterProvider router={router} />);
}

const calls = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url));
const sent = (path: string) =>
    vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith(path))
        .map(([, init]) => JSON.parse(String(init?.body)) as unknown);

describe("live pages render API data", () => {
    it.each<[string, ComponentType, RegExp]>([
        ["dashboard", LiveDashboard, /Still owed to you/],
        ["sources", LiveSources, /Upload financial data/],
        ["reconciliation", LiveReconciliation, /Amount and reference agree/],
        ["transactions", LiveTransactions, /INV-440/],
        ["counterparties", LiveCounterparties, /Kigali Foods/],
        ["ask", LiveAsk, /Ask about your money/],
        ["anomalies", LiveAnomalies, /Scan open invoices \(1\)/],
        ["forecast", LiveForecast, /risk: low/],
        ["approvals", LiveApprovals, /Mark invoice as paid/],
        ["reports", LiveReports, /no payment found/],
        ["audit", LiveAudit, /Ran a reconciliation/],
        ["developers", LiveDevelopers, /Create an API key/],
        ["settings", LiveSettings, /Demo workspace/],
        ["team", TeamPage, /Alice\.k|Suspended/],
    ])("%s", async (_name, Component, text) => {
        renderLive(Component);
        await waitFor(() => expect(screen.getAllByText(text).length).toBeGreaterThan(0));
    });

    it("shows cash insights on the dashboard", async () => {
        renderLive(LiveDashboard);
        await screen.findByText("Who owes you most");
        expect(screen.getByText("9 days")).toBeTruthy();
        expect(screen.getByText("40%")).toBeTruthy();
    });

    it("asks for an invoice to be marked as paid from the ledger", async () => {
        renderLive(LiveTransactions);
        fireEvent.click(await screen.findByText("INV-440"));
        fireEvent.click(await screen.findByRole("button", { name: "Mark as paid" }));
        fireEvent.change(screen.getByLabelText("Note"), { target: { value: "cash, receipt 118" } });
        fireEvent.click(screen.getByRole("button", { name: "Send for approval" }));
        await waitFor(() => expect(sent("/actions/execute")).toHaveLength(1));
        expect(sent("/actions/execute")[0]).toEqual({
            action: "mark_invoice_paid",
            params: { target_id: "rec_1", note: "cash, receipt 118" },
            dry_run: false,
        });
    });

    it("opens a customer's statement with what they still owe", async () => {
        renderLive(LiveCounterparties);
        expect(await screen.findByText(/Another RWF 50,000 is owed/)).toBeTruthy();
        fireEvent.click(await screen.findByRole("button", { name: "Kigali Foods" }));
        expect(await screen.findByText("INV-440")).toBeTruthy();
        expect(screen.queryByText("INV-401")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Show 1 paid too" }));
        expect(screen.getByText("INV-401")).toBeTruthy();
        const email = screen.getByRole("link", { name: "Write email" }).getAttribute("href") ?? "";
        expect(decodeURIComponent(email)).toContain("- INV-440, 3 Nov 2026: RWF 1,200,000");
        expect(calls().some((u) => u.endsWith("statement?key=kigalifoods&currency=RWF"))).toBe(
            true,
        );
    });

    it("lists API keys and revokes one after asking", async () => {
        renderLive(LiveDevelopers);
        expect(await screen.findByText("Keys in this workspace")).toBeTruthy();
        expect(screen.getByText("Alice K")).toBeTruthy();
        expect(screen.getAllByRole("button", { name: "Revoke" })).toHaveLength(1); // not the revoked one
        fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
        fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
        await waitFor(() =>
            expect(
                vi
                    .mocked(fetch)
                    .mock.calls.some(
                        ([url, init]) =>
                            String(url).endsWith("/api-keys/k1") && init?.method === "DELETE",
                    ),
            ).toBe(true),
        );
    });

    it("signs out on every device from Settings", async () => {
        renderLive(LiveSettings);
        fireEvent.click(await screen.findByRole("button", { name: "Sign out everywhere" }));
        await waitFor(() => expect(sent("/auth/sign-out-everywhere")).toEqual([{}]));
        await waitFor(() =>
            expect(
                vi
                    .mocked(fetch)
                    .mock.calls.some(
                        ([url, init]) =>
                            String(url).endsWith("/api/session") && init?.method === "DELETE",
                    ),
            ).toBe(true),
        );
    });

    it("searches the ledger on the server", async () => {
        renderLive(LiveTransactions);
        await screen.findByText("INV-440");
        fireEvent.change(screen.getByLabelText("Search transactions"), {
            target: { value: "kigali & co" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Unpaid invoices" }));
        await waitFor(() => {
            const last = new URL(
                calls()
                    .filter((c) => c.includes("/transactions?"))
                    .at(-1)!,
                "http://x",
            );
            expect(last.searchParams.get("q")).toBe("kigali & co");
            expect(last.searchParams.getAll("status")).toEqual(["open", "partially_paid"]);
        });
    });

    it("approves a request only after confirming", async () => {
        renderLive(LiveApprovals);
        fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
        expect(sent("/approve")).toHaveLength(0);
        fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "ok" } });
        fireEvent.click(screen.getByRole("button", { name: "Approve" }));
        await waitFor(() => expect(sent("/approve")).toEqual([{ note: "ok" }]));
    });

    it("shows RWF amounts without inventing decimals", async () => {
        renderLive(LiveDashboard);
        await waitFor(() => expect(screen.getAllByText("RWF 1,200,000").length).toBeGreaterThan(0));
    });
});
