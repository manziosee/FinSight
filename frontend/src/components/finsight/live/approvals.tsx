import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Copy, Loader2, Mail, Table2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { api, type ActionRequest } from "@/lib/api";
import { displayName } from "@/lib/avatars";
import { useSession } from "@/components/finsight/session";
import { Empty, ErrorLine, Page, Pill, SourceBadge } from "@/components/finsight/page-kit";
import { cn } from "@/lib/utils";
import { minorText } from "./common";
import { useRefreshBooks } from "./ledger-common";

const STATUS: Record<
    ActionRequest["status"],
    { label: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
    pending_approval: { label: "Waiting", tone: "warning" },
    approved: { label: "In progress", tone: "warning" },
    completed: { label: "Done", tone: "success" },
    failed: { label: "Didn't go through", tone: "danger" },
    rejected: { label: "Turned down", tone: "neutral" },
    cancelled: { label: "Cancelled", tone: "neutral" },
};
type Decision = "approve" | "reject" | "cancel";
const DECISION: Record<Decision, { title: string; button: string; done: string; hint: string }> = {
    approve: {
        title: "Approve this request?",
        button: "Approve",
        done: "Approved",
        hint: "It is carried out as soon as you approve.",
    },
    reject: {
        title: "Turn down this request?",
        button: "Turn down",
        done: "Request turned down",
        hint: "Nothing in your books changes.",
    },
    cancel: {
        title: "Cancel your request?",
        button: "Cancel request",
        done: "Request cancelled",
        hint: "Nothing in your books changes.",
    },
};

const when = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function subjectLine(r: ActionRequest): string {
    const s = r.subject;
    const amount =
        s.amount_minor != null ? minorText(s.open_minor || s.amount_minor, s.currency) : null;
    return [s.counterparty, s.reference, amount].filter(Boolean).join(" · ");
}

export function LiveApprovals() {
    const { hasScope } = useSession();
    const allowed = hasScope("actions:execute");
    const [state, setState] = useState<"waiting" | "done">("waiting");
    const [offset, setOffset] = useState(0);
    const requests = useQuery({
        queryKey: ["action-requests", state, offset],
        queryFn: () => api.actionRequests(state, offset),
        enabled: allowed,
        refetchInterval: 30_000,
    });
    const [deciding, setDeciding] = useState<{ request: ActionRequest; as: Decision } | null>(null);
    const page = requests.data;

    return (
        <Page
            title="Approvals"
            subtitle="One person asks, a different person approves. Then it happens."
            actions={
                <>
                    <SourceBadge live />
                    <Button asChild variant="outline" size="sm">
                        <Link to="/app/transactions">
                            <Table2 />
                            New request
                        </Link>
                    </Button>
                </>
            }
        >
            {!allowed ? (
                <Empty>Your role can view the books but not request or approve changes.</Empty>
            ) : (
                <>
                    <div className="flex gap-2" role="group" aria-label="Show">
                        {(["waiting", "done"] as const).map((s) => (
                            <button
                                key={s}
                                type="button"
                                aria-pressed={state === s}
                                onClick={() => {
                                    setState(s);
                                    setOffset(0);
                                }}
                                className={cn(
                                    "rounded-md border px-3 py-1.5 text-sm",
                                    state === s
                                        ? "bg-foreground text-background"
                                        : "hover:bg-muted",
                                )}
                            >
                                {s === "waiting"
                                    ? `Waiting${page ? ` (${page.waiting})` : ""}`
                                    : "History"}
                            </button>
                        ))}
                    </div>
                    <ErrorLine error={requests.error} />
                    <div className="space-y-3">
                        {page?.items.map((r) => (
                            <RequestCard
                                key={r.id}
                                request={r}
                                onDecide={(as) => setDeciding({ request: r, as })}
                            />
                        ))}
                    </div>
                    {requests.isPending && <Empty>Loading…</Empty>}
                    {page?.items.length === 0 && (
                        <Empty>
                            {state === "waiting"
                                ? "Nothing is waiting. Open an invoice on Transactions to mark it as paid or prepare a reminder."
                                : "No past requests yet."}
                        </Empty>
                    )}
                    {page && page.total > 50 && (
                        <div className="flex justify-end gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={offset === 0}
                                onClick={() => setOffset((o) => Math.max(0, o - 50))}
                            >
                                Newer
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={offset + 50 >= page.total}
                                onClick={() => setOffset((o) => o + 50)}
                            >
                                Older
                            </Button>
                        </div>
                    )}
                </>
            )}
            {deciding && (
                <DecisionDialog
                    key={deciding.request.id + deciding.as}
                    {...deciding}
                    onClose={() => setDeciding(null)}
                />
            )}
        </Page>
    );
}

function RequestCard({
    request: r,
    onDecide,
}: {
    request: ActionRequest;
    onDecide: (as: Decision) => void;
}) {
    const { hasScope } = useSession();
    const status = STATUS[r.status];
    const subject = subjectLine(r);
    return (
        <article className="rounded-lg border bg-card p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h3 className="font-medium">{r.label}</h3>
                    {subject && <p className="num mt-0.5">{subject}</p>}
                    <p className="mt-1 text-xs text-muted-foreground">
                        {displayName(r.requested_by)} asked on {when(r.requested_at)}
                    </p>
                </div>
                <Pill tone={status.tone}>{status.label}</Pill>
            </div>
            {r.note && <p className="mt-3 border-l-2 pl-3">{r.note}</p>}
            {r.error && <p className="mt-3 rounded-md bg-danger-soft p-3 text-danger">{r.error}</p>}
            {r.requires_approval && r.decided_by && r.decided_at && (
                <p className="mt-3 text-xs text-muted-foreground">
                    {r.status === "cancelled"
                        ? "Cancelled"
                        : r.status === "rejected"
                          ? "Turned down"
                          : "Approved"}{" "}
                    by {displayName(r.decided_by)} on {when(r.decided_at)}
                    {r.decision_note && `: “${r.decision_note}”`}
                </p>
            )}
            {r.result.draft && <Draft draft={r.result.draft} ready={r.status === "completed"} />}
            {(r.can_decide || r.can_cancel) && (
                <div className="mt-4 flex flex-wrap gap-2">
                    {r.can_decide && (
                        <>
                            <Button size="sm" onClick={() => onDecide("approve")}>
                                <Check />
                                {r.status === "pending_approval" ? "Approve" : "Try again"}
                            </Button>
                            {r.status !== "approved" && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => onDecide("reject")}
                                >
                                    <X />
                                    Turn down
                                </Button>
                            )}
                        </>
                    )}
                    {r.can_cancel && (
                        <Button size="sm" variant="outline" onClick={() => onDecide("cancel")}>
                            Cancel request
                        </Button>
                    )}
                </div>
            )}
            {r.can_cancel && hasScope("actions:approve") && (
                <p className="mt-2 text-xs text-muted-foreground">
                    You asked for this, so another admin has to approve it. You can add one on{" "}
                    <Link to="/app/team" className="text-primary underline">
                        Team
                    </Link>
                    .
                </p>
            )}
        </article>
    );
}

function Draft({ draft, ready }: { draft: { subject: string; body: string }; ready: boolean }) {
    const mailto = `mailto:?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`;
    return (
        <details className="mt-3 rounded-md border p-3" open={ready}>
            <summary className="cursor-pointer font-medium">
                {ready ? "Ready to send" : "Read the message"}
            </summary>
            <p className="mt-3 font-medium">{draft.subject}</p>
            <p className="mt-2 whitespace-pre-wrap text-muted-foreground">{draft.body}</p>
            {ready && (
                <div className="mt-3 flex flex-wrap gap-2">
                    <Button asChild size="sm">
                        <a href={mailto}>
                            <Mail />
                            Open in email
                        </a>
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                            navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`).then(
                                () => toast.success("Message copied"),
                                () => toast.error("Could not copy. Select the text instead."),
                            )
                        }
                    >
                        <Copy />
                        Copy message
                    </Button>
                </div>
            )}
        </details>
    );
}

function DecisionDialog({
    request,
    as,
    onClose,
}: {
    request: ActionRequest;
    as: Decision;
    onClose: () => void;
}) {
    const [note, setNote] = useState("");
    const refresh = useRefreshBooks();
    const text = DECISION[as];
    const decide = useMutation({
        mutationFn: () => api.decideAction(request.id, as, note.trim()),
        onSuccess: (r) => {
            if (r.status === "failed") toast.error(r.error ?? "It didn't go through");
            else toast.success(r.result.message && as === "approve" ? r.result.message : text.done);
            onClose();
        },
        // Someone else may have decided first: show the current state either way.
        onSettled: () => void refresh(),
    });
    return (
        <Dialog open onOpenChange={(o) => !o && !decide.isPending && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{text.title}</DialogTitle>
                    <DialogDescription>
                        {[request.label, subjectLine(request)].filter(Boolean).join(": ")}.{" "}
                        {text.hint}
                    </DialogDescription>
                </DialogHeader>
                <Textarea
                    aria-label="Note"
                    placeholder="Add a note (optional)"
                    maxLength={500}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                />
                <ErrorLine error={decide.error} />
                <DialogFooter>
                    <Button variant="ghost" disabled={decide.isPending} onClick={onClose}>
                        Go back
                    </Button>
                    <Button disabled={decide.isPending} onClick={() => decide.mutate()}>
                        {decide.isPending && <Loader2 className="animate-spin" />}
                        {text.button}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
