import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pill } from "@/components/finsight/page-kit";
import { api, type ActionName, type LedgerRecord, type LedgerStatus } from "@/lib/api";
import { minorText } from "./common";

const STATUS: Record<
    LedgerStatus,
    { label: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
    open: { label: "Unpaid", tone: "warning" },
    partially_paid: { label: "Part paid", tone: "warning" },
    paid: { label: "Paid", tone: "success" },
    matched: { label: "Matched", tone: "success" },
    unmatched: { label: "Not matched", tone: "danger" },
    recorded: { label: "Recorded", tone: "neutral" },
};
export const statusLabel = (status: LedgerStatus) => STATUS[status].label;
export function LedgerStatusPill({ status }: { status: LedgerStatus }) {
    return <Pill tone={STATUS[status].tone}>{STATUS[status].label}</Pill>;
}

const TYPES: Record<string, string> = {
    bank_transaction: "Bank transaction",
    ledger_entry: "Ledger entry",
    unknown: "Other",
};
export const typeLabel = (type: string) =>
    TYPES[type] ?? type.charAt(0).toUpperCase() + type.slice(1);

/** Money leaving the business reads as negative. */
export const signedAmount = (r: LedgerRecord) =>
    minorText(r.direction === "outbound" ? -r.amount_minor : r.amount_minor, r.currency);

export const shortDate = (iso: string) =>
    new Date(iso).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
    });

/** Everything on screen that can change when an action is requested or decided. */
export function useRefreshBooks() {
    const queryClient = useQueryClient();
    return () =>
        Promise.all(
            ["ledger", "insights", "counterparties", "summary", "action-requests"].map((key) =>
                queryClient.invalidateQueries({ queryKey: [key] }),
            ),
        );
}

export function useRequestAction(onDone?: () => void) {
    const refresh = useRefreshBooks();
    return useMutation({
        mutationFn: (v: { action: ActionName; targetId: string; note: string }) =>
            api.requestAction(v.action, v.targetId, v.note),
        onSuccess: (r) => {
            if (r.status === "failed") toast.error(r.detail);
            else if (r.requires_approval)
                toast.success("Sent for approval", {
                    description: "Someone else with admin access needs to approve it.",
                });
            else toast.success(r.detail);
            void refresh();
            if (r.status !== "failed") onDone?.();
        },
    });
}
