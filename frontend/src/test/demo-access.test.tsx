import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    Outlet,
    RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountForm } from "@/components/finsight/account-form";
import { PublicFooter } from "@/components/finsight/public-shell";
import { SessionProvider } from "@/components/finsight/session";
import { loginSearch, readDemoAccess } from "@/lib/demo-access";
import { Route as AppRoute } from "@/routes/app";

const fetchMock = vi.fn();
beforeEach(() => {
    window.sessionStorage.clear();
    fetchMock.mockImplementation(
        async () => new Response(JSON.stringify({ authenticated: false, apiUrl: "" })),
    );
    vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
    cleanup();
    fetchMock.mockReset();
    vi.unstubAllGlobals();
});

/** The real footer, sign-in form and workspace guard, with a stand-in for the pages. */
function open(path: string) {
    const root = createRootRoute({
        component: () => (
            <QueryClientProvider
                client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
            >
                <SessionProvider>
                    <Outlet />
                </SessionProvider>
            </QueryClientProvider>
        ),
    });
    const home = createRoute({
        getParentRoute: () => root,
        path: "/",
        component: PublicFooter,
    });
    const login = createRoute({
        getParentRoute: () => root,
        path: "/login",
        validateSearch: loginSearch,
        component: function Login() {
            const { demo, next } = login.useSearch();
            return <AccountForm demo={!!demo} next={next} />;
        },
    });
    const app = createRoute({
        getParentRoute: () => root,
        path: "/app",
        component: AppRoute.options.component!,
    });
    const page = createRoute({
        getParentRoute: () => app,
        path: "$page",
        component: () => <p>Inside the workspace</p>,
    });
    const router = createRouter({
        routeTree: root.addChildren([home, login, app.addChildren([page])]),
        history: createMemoryHistory({ initialEntries: [path] }),
    });
    render(<RouterProvider router={router as never} />);
    return router;
}
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;

describe("demo account", () => {
    it.each([
        ["Cash forecast", "/app/forecast"],
        ["Overview", "/app"],
        ["Reconciliation", "/app/reconciliation"],
        ["Sources & uploads", "/app/sources"],
        ["Reports", "/app/reports"],
    ])("footer link %s asks visitors to sign in first", async (name, next) => {
        const router = open("/");
        fireEvent.click(await screen.findByRole("link", { name }));
        await screen.findByText(/filled in a demo account/);
        expect(router.state.location.pathname).toBe("/login");
        expect(router.state.location.search).toEqual({ demo: true, next });
        expect(value("Client ID")).toBe("demo");
    });

    it("signs in with nothing typed and opens the page that was asked for", async () => {
        const router = open("/app/forecast");
        await screen.findByText(/filled in a demo account/);
        expect(screen.queryByText("Inside the workspace")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
        await screen.findByText("Inside the workspace");
        expect(router.state.location.pathname).toBe("/app/forecast");
        expect(readDemoAccess()).toBe(true);
        // the demo never reaches the real sign-in
        expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    });

    it("leaves the form empty for people with their own account", async () => {
        open("/login");
        await screen.findByText("Welcome back");
        expect(value("Client ID")).toBe("");
        fireEvent.click(screen.getByRole("link", { name: "Fill in the demo account" }));
        await screen.findByText("Try FinSight");
        expect(value("Client ID")).toBe("demo");
        fireEvent.click(screen.getByRole("link", { name: "Use my own account" }));
        await screen.findByText("Welcome back");
        expect(value("Client ID")).toBe("");
    });

    it("opens the page that was asked for after a real sign-in", async () => {
        fetchMock.mockImplementation(async (_url, init) =>
            init?.method === "POST"
                ? Response.json({
                      authenticated: true,
                      clientId: "alice.k",
                      tenantId: "tenant_demo",
                      scopes: [],
                      expiresAt: "2099-01-01T00:00:00Z",
                      apiUrl: "",
                  })
                : Response.json({ authenticated: false, apiUrl: "" }),
        );
        const router = open("/login?next=/app/forecast");
        fireEvent.change(await screen.findByLabelText("Client ID"), {
            target: { value: "alice.k" },
        });
        fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "s3cret" } });
        fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
        await screen.findByText("Inside the workspace");
        expect(router.state.location.pathname).toBe("/app/forecast");
        expect(readDemoAccess()).toBe(false);
    });

    it("sends anything but the demo account to the server", async () => {
        open("/login?demo=true");
        await screen.findByText(/filled in a demo account/);
        fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "alice.k" } });
        fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
        await waitFor(() =>
            expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true),
        );
        expect(readDemoAccess()).toBe(false);
    });

    it("only returns to pages inside the workspace", () => {
        expect(loginSearch({ next: "/app/forecast", demo: "true" })).toEqual({
            next: "/app/forecast",
            demo: true,
        });
        for (const next of ["https://evil.example", "//evil.example", "/app/../login", "/apple"])
            expect(loginSearch({ next })).toEqual({});
    });
});
