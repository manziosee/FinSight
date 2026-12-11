import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BellRing, CheckCircle2, Flag, FlagOff, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { api, type ActionName, type LedgerDetail } from "@/lib/api";
import { displayName } from "@/lib/avatars";
import { useSession } from "@/components/finsight/session";
import { ErrorLine, Pill } from "@/components/finsight/page-kit";
import { minorText, pct } from "./common";
import {
    LedgerStatusPill,
    shortDate,
    signedAmount,
    typeLabel,
    useRequestAction,
} from "./ledger-common";

interface Choice {
    action: ActionName;
    label: string;
    Icon: typeof Flag;
    approval: boolean;
    prompt: string;
}

function choicesFor(r: LedgerDetail): Choice[] {
    const out: Choice[] = [];
    if (r.type === "invoice" && r.status !== "paid")
        out.push(
            {
                action: "mark_invoice_paid",
                label: "Mark as paid",
                Icon: CheckCircle2,
                approval: true,
                prompt: "How was it paid? For example: cash on 4 December, receipt 118.",
            },
            {
                action: "send_payment_reminder",
                label: "Payment reminder",
                Icon: BellRing,
                approval: true,
                prompt: "Anything the approver should know?",
            },
        );
    if (r.settled)
        out.push({
            action: "reopen_invoice",
            label: "Reopen invoice",
            Icon: RotateCcw,
            approval: true,
            prompt: "Why should this invoice be open again?",
        });
    out.push(
        r.flagged
            ? {
                  action: "clear_flag",
                  label: "Clear flag",
                  Icon: FlagOff,
                  approval: false,
                  prompt: "What did you find out?",
              }
            : {
                  action: "flag_transaction",
                  label: "Flag for follow-up",
                  Icon: Flag,
                  approval: false,
                  prompt: "What looks wrong?",
              },
    );
    return out;
}

/** One transaction in full, with the things you can do about it. */
export function RecordDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
    return (
        <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                {id && <RecordBody key={id} id={id} onClose={onClose} />}
            </DialogContent>
        </Dialog>
    );
}

function RecordBody({ id, onClose }: { id: string; onClose: () => void }) {
    const { hasScope } = useSession();
    const record = useQuery({
        queryKey: ["ledger", "record", id],
        queryFn: () => api.transaction(id),
    });
    const [choice, setChoice] = useState<Choice | null>(null);
    const [note, setNote] = useState("");
    const request = useRequestAction(onClose);
    const r = record.data;

    if (!r)
        return (
            <>
                <DialogHeader>
                    <DialogTitle>Transaction</DialogTitle>
                    <DialogDescription>
                        {record.error ? "It could not be opened." : "Loading…"}
                    </DialogDescription>
                </DialogHeader>
                <ErrorLine error={record.error} />
            </>
        );

    const facts: [string, string][] = [
        ["Date", shortDate(r.occurred_at)],
        ["Type", typeLabel(r.type)],
        ["Customer or supplier", r.counterparty ?? "Not identified"],
        ["Reference", r.reference ?? "None"],
        ["Description", r.description ?? "None"],
    ];
    if (r.type === "invoice") facts.push(["Still owed", minorText(r.open_minor, r.currency)]);
    const original = Object.entries(r.original_row).filter(([, v]) => v !== null && v !== "");

    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {[r.counterparty ?? typeLabel(r.type), r.reference].filter(Boolean).join(" · ")}
                </DialogTitle>
                <DialogDescription>{typeLabel(r.type)} from your records</DialogDescription>
            </DialogHeader>
            <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex gap-2">
                        <LedgerStatusPill status={r.status} />
                        {r.flagged && <Pill tone="danger">Flagged</Pill>}
                    </span>
                    <span className="num text-2xl font-semibold">{signedAmount(r)}</span>
                </div>

                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                    {facts.map(([k, v]) => (
                        <div key={k}>
                            <dt className="text-xs text-muted-foreground">{k}</dt>
                            <dd className="break-words">{v}</dd>
                        </div>
                    ))}
                </dl>

                {r.settled && (
                    <p className="rounded-md bg-success-soft p-3 text-sm">
                        Marked as paid on {shortDate(r.settled.at)}, approved by{" "}
                        {displayName(r.settled.by)}.{r.settled.note && ` “${r.settled.note}”`}
                    </p>
                )}
                {r.flag && (
                    <p className="rounded-md bg-danger-soft p-3 text-sm">
                        Flagged on {shortDate(r.flag.at)} by {displayName(r.flag.by)}.
                        {r.flag.note && ` “${r.flag.note}”`}
                    </p>
                )}

                {r.linked.length > 0 && (
                    <section>
                        <h3 className="mb-2 text-sm font-medium">
                            {r.type === "invoice" ? "Paid by" : "Matched with"}
                        </h3>
                        <ul className="space-y-2">
                            {r.linked.map((l) => (
                                <li
                                    key={`${l.match_id}-${l.record.id}`}
                                    className="rounded-md border p-3 text-sm"
                                >
                                    <div className="flex flex-wrap justify-between gap-2">
                                        <span className="font-medium">
                                            {[
                                                l.record.counterparty ?? typeLabel(l.record.type),
                                                l.record.reference,
                                            ]
                                                .filter(Boolean)
                                                .join(" · ")}
                                        </span>
                                        <span className="num">{signedAmount(l.record)}</span>
                                    </div>
                                    <p className="mt-1 text-xs text-muted-foreground">
                                        {shortDate(l.record.occurred_at)} ·{" "}
                                        {l.status === "rejected" || l.status === "corrected"
                                            ? "this match was turned down"
                                            : `${pct(l.confidence)} sure`}
                                    </p>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {original.length > 0 && (
                    <details className="rounded-md border p-3 text-sm">
                        <summary className="cursor-pointer font-medium">
                            As it appeared in your file
                        </summary>
                        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                            {original.map(([k, v]) => (
                                <div key={k}>
                                    <dt className="text-xs text-muted-foreground">{k}</dt>
                                    <dd className="break-words">
                                        {typeof v === "object" ? JSON.stringify(v) : String(v)}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </details>
                )}

                {hasScope("actions:execute") && (
                    <section className="space-y-3 border-t pt-4">
                        <div className="flex flex-wrap gap-2">
                            {choicesFor(r).map((c) => (
                                <Button
                                    key={c.action}
                                    size="sm"
                                    variant={choice?.action === c.action ? "secondary" : "outline"}
                                    aria-expanded={choice?.action === c.action}
                                    onClick={() => {
                                        request.reset();
                                        setChoice(choice?.action === c.action ? null : c);
                                    }}
                                >
                                    <c.Icon />
                                    {c.label}
                                </Button>
                            ))}
                        </div>
                        {choice && (
                            <form
                                className="space-y-2"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    request.mutate({
                                        action: choice.action,
                                        targetId: r.id,
                                        note: note.trim(),
                                    });
                                }}
                            >
                                <Textarea
                                    aria-label="Note"
                                    placeholder={choice.prompt}
                                    maxLength={500}
                                    value={note}
                                    onChange={(e) => setNote(e.target.value)}
                                />
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="text-xs text-muted-foreground">
                                        {choice.approval
                                            ? "Nothing changes until someone else approves."
                                            : "This happens straight away."}
                                    </p>
                                    <Button type="submit" size="sm" disabled={request.isPending}>
                                        {request.isPending && <Loader2 className="animate-spin" />}
                                        {choice.approval ? "Send for approval" : choice.label}
                                    </Button>
                                </div>
                                <ErrorLine error={request.error} />
                            </form>
                        )}
                    </section>
                )}
            </div>
        </>
    );
}
