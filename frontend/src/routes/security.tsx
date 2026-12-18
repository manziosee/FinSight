import { createFileRoute, Link } from "@tanstack/react-router";
import {
    ArrowUpRight,
    Building2,
    Fingerprint,
    History,
    KeyRound,
    LockKeyhole,
    LogOut,
    ScrollText,
    UserCheck,
    UsersRound,
} from "lucide-react";
import { PublicHeader, PublicFooter } from "@/components/finsight/public-shell";
import { WorkspaceLink } from "@/components/finsight/workspace-link";
import { Button } from "@/components/ui/button";
import { pageHead } from "@/components/finsight/page-kit";

export const Route = createFileRoute("/security")({
    head: () =>
        pageHead(
            "Security",
            "How FinSight protects your financial records: sign-in, sessions, approvals, audit trail and API keys.",
        ),
    component: Security,
});

const GROUPS = [
    {
        title: "Signing in",
        items: [
            {
                Icon: LockKeyhole,
                title: "Your secret never stays in the browser",
                text: "It is exchanged on our server for a session that expires after an hour. Pages can't read the session, so a malicious script can't steal it.",
            },
            {
                Icon: Fingerprint,
                title: "Guessing doesn't work",
                text: "After 10 wrong secrets in a row, the account is locked for 15 minutes. A wrong name and a wrong secret get the same answer, so nobody can find out who has an account.",
            },
            {
                Icon: LogOut,
                title: "Sign out on every device",
                text: "Lost a laptop? One button in Settings ends every session of yours within seconds.",
            },
        ],
    },
    {
        title: "Who can do what",
        items: [
            {
                Icon: UsersRound,
                title: "Roles for each person",
                text: "Viewers look, analysts do the work, admins manage the team. Nobody can give anyone more access than they have.",
            },
            {
                Icon: UserCheck,
                title: "Two people for anything that changes the books",
                text: "Marking an invoice as paid or reopening one needs a second person to approve it. You can't approve your own request.",
            },
            {
                Icon: History,
                title: "Access ends straight away",
                text: "Suspend or remove someone, or give them a new secret, and they are signed out within seconds, along with every key they made.",
            },
        ],
    },
    {
        title: "Your records",
        items: [
            {
                Icon: Building2,
                title: "Each workspace is sealed off",
                text: "Every request carries the workspace it belongs to, and every service checks it. One business never sees another's records.",
            },
            {
                Icon: ScrollText,
                title: "A record of everything",
                text: "Every change, every sign-in and every failed attempt goes into the audit log, with who did it and when. Each figure keeps a link to the file and row it came from.",
            },
            {
                Icon: KeyRound,
                title: "Keys for other systems, on a leash",
                text: "API keys expire after a year at most, can be revoked at any time, and never do more than the person who made them.",
            },
        ],
    },
];

function Security() {
    return (
        <>
            <PublicHeader />
            <main className="mx-auto max-w-6xl px-6 py-16">
                <p className="text-sm text-primary">Security</p>
                <h1 className="mt-3 max-w-2xl text-4xl font-semibold">
                    Your money records deserve better than a spreadsheet on a shared drive.
                </h1>
                <p className="mt-4 max-w-2xl text-muted-foreground">
                    Here is how FinSight keeps them safe, in plain words. Everything on this page is
                    how the product works today, not a plan.
                </p>
                {GROUPS.map((g) => (
                    <section key={g.title} className="mt-14">
                        <h2 className="text-xl font-semibold">{g.title}</h2>
                        <div className="mt-6 grid gap-8 md:grid-cols-3">
                            {g.items.map((item) => (
                                <article key={item.title} className="border-t pt-5">
                                    <item.Icon className="size-5 text-primary" />
                                    <h3 className="mt-4 font-medium">{item.title}</h3>
                                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                                        {item.text}
                                    </p>
                                </article>
                            ))}
                        </div>
                    </section>
                ))}
                <section className="mt-16 grid gap-8 rounded-lg border bg-card p-6 md:grid-cols-2">
                    <div>
                        <h2 className="text-lg font-semibold">Found a problem?</h2>
                        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                            Tell us privately and we'll reply within 3 business days. Please don't
                            post it publicly before it's fixed.
                        </p>
                        <Button asChild variant="link" className="mt-3 h-auto p-0">
                            <a
                                href="https://github.com/manziosee/FinSight/security/advisories/new"
                                target="_blank"
                                rel="noreferrer"
                            >
                                Report a security issue
                                <ArrowUpRight />
                            </a>
                        </Button>
                    </div>
                    <div>
                        <h2 className="text-lg font-semibold">See it for yourself</h2>
                        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                            The demo shows the audit log, roles and two-person approvals with
                            example data. The code is open for anyone to check.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
                            <Button asChild variant="link" className="h-auto p-0">
                                <WorkspaceLink to="/app/audit">
                                    Open the demo
                                    <ArrowUpRight />
                                </WorkspaceLink>
                            </Button>
                            <Button asChild variant="link" className="h-auto p-0">
                                <a
                                    href="https://github.com/manziosee/FinSight"
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    Read the code
                                    <ArrowUpRight />
                                </a>
                            </Button>
                        </div>
                    </div>
                </section>
                <p className="mt-10 text-sm text-muted-foreground">
                    More questions?{" "}
                    <Link to="/faq" className="text-primary underline">
                        Read the FAQ
                    </Link>
                    .
                </p>
            </main>
            <PublicFooter />
        </>
    );
}
