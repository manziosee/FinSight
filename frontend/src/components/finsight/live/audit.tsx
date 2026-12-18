import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { csvString, downloadFile } from "@/lib/workspace";
import { auditLabel, isSignIn, outcomeLabel } from "@/lib/audit-labels";
import { displayName } from "@/lib/avatars";
import { cn } from "@/lib/utils";
import {
    DataTable,
    Empty,
    ErrorLine,
    Page,
    Pill,
    SourceBadge,
    cell,
} from "@/components/finsight/page-kit";

export function LiveAudit() {
    const audit = useQuery({ queryKey: ["audit"], queryFn: () => api.audit(1000) });
    const [q, setQ] = useState("");
    const [signIns, setSignIns] = useState(false);
    const rows = (audit.data ?? [])
        .filter((e) => !signIns || isSignIn(e.action))
        .filter((e) =>
            `${e.actor} ${auditLabel(e.action, e.outcome)} ${e.action} ${e.outcome} ${e.producer}`
                .toLowerCase()
                .includes(q.toLowerCase()),
        );
    const failedSignIns = (audit.data ?? []).filter(
        (e) =>
            isSignIn(e.action) &&
            e.outcome !== "allow" &&
            Date.now() - Date.parse(e.occurred_at) < 7 * 86_400_000,
    ).length;
    return (
        <Page
            title="Audit log"
            subtitle="Who did what in your workspace, including every sign-in"
            actions={
                <>
                    <SourceBadge live />
                    <Button
                        variant="outline"
                        disabled={!rows.length}
                        onClick={() =>
                            downloadFile(
                                "finsight-audit.csv",
                                csvString(
                                    rows.map((e) => ({
                                        ...e,
                                        what: auditLabel(e.action, e.outcome),
                                    })),
                                ),
                            )
                        }
                    >
                        <Download />
                        Export
                    </Button>
                </>
            }
        >
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                    <Input
                        aria-label="Search audit log"
                        className="max-w-sm"
                        placeholder="Search a person or an action"
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                    />
                    <button
                        type="button"
                        aria-pressed={signIns}
                        onClick={() => setSignIns((x) => !x)}
                        className={cn(
                            "rounded-md border px-3 py-1.5 text-sm",
                            signIns ? "bg-foreground text-background" : "hover:bg-muted",
                        )}
                    >
                        Sign-ins only
                    </button>
                </div>
                <Pill>{rows.length} events</Pill>
            </div>
            {failedSignIns > 0 && (
                <p role="status" className="rounded-md bg-warning-soft p-3 text-sm">
                    {failedSignIns} failed sign-in {failedSignIns === 1 ? "attempt" : "attempts"} in
                    the last 7 days. After 10 in a row an account is locked for 15 minutes. If you
                    don't recognise them, reset that person's secret on the Team page.
                </p>
            )}
            <ErrorLine error={audit.error} />
            <DataTable headers={["Time", "Who", "What", "Result"]}>
                {rows.map((e, i) => (
                    <tr key={`${e.occurred_at}-${i}`}>
                        <td className={`${cell} num whitespace-nowrap text-muted-foreground`}>
                            {new Date(e.occurred_at).toLocaleString()}
                        </td>
                        <td className={cell}>{displayName(e.actor)}</td>
                        <td className={cell} title={e.action}>
                            {auditLabel(e.action, e.outcome)}
                        </td>
                        <td className={cell}>
                            <Pill
                                tone={
                                    e.outcome === "allow"
                                        ? "success"
                                        : e.outcome === "deny"
                                          ? "danger"
                                          : "warning"
                                }
                            >
                                {outcomeLabel(e.outcome)}
                            </Pill>
                        </td>
                    </tr>
                ))}
            </DataTable>
            {audit.isSuccess && !rows.length && <Empty>No matching events.</Empty>}
        </Page>
    );
}
