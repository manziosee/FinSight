/**
 * The public demo account. These are not API credentials: they open the in-browser example
 * workspace and never reach the server, so they are safe to show on the sign-in page.
 */
export const DEMO_ACCOUNT = { clientId: "demo", secret: "explore-finsight" } as const;

const KEY = "finsight:demo";

export const isDemoAccount = (clientId: string, secret: string) =>
    clientId.trim().toLowerCase() === DEMO_ACCOUNT.clientId && secret === DEMO_ACCOUNT.secret;

/** Kept for this browser tab only, so a later visit starts at the sign-in page again. */
export function readDemoAccess(): boolean {
    try {
        return window.sessionStorage.getItem(KEY) === "1";
    } catch {
        return false;
    }
}
export function writeDemoAccess(on: boolean) {
    try {
        if (on) window.sessionStorage.setItem(KEY, "1");
        else window.sessionStorage.removeItem(KEY);
    } catch {
        // storage unavailable: the demo lasts until the page is reloaded
    }
}

export interface LoginSearch {
    /** Open the form with the demo account filled in. */
    demo?: true;
    /** The workspace page to open after signing in. */
    next?: string;
}

/** Only pages inside the workspace: anything else in the address bar is ignored. */
export function loginSearch(search: Record<string, unknown>): LoginSearch {
    const next = search["next"];
    return {
        ...(search["demo"] === true || search["demo"] === "true" ? { demo: true as const } : {}),
        ...(typeof next === "string" && /^\/app(\/[a-z-]+)?$/.test(next) ? { next } : {}),
    };
}
