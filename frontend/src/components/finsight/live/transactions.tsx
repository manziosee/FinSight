import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { CalendarDays, Download, Flag, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { api, type LedgerQuery, type LedgerRecord } from "@/lib/api";
import { fromApiMinor } from "@/lib/money";
import { formatPeriod } from "@/lib/period";
import { csvString, downloadFile } from "@/lib/workspace";
import { useWorkspace } from "@/components/finsight/workspace-context";
import { RowActions } from "@/components/finsight/row-actions";
import { ErrorLine, Page, SourceBadge } from "@/components/finsight/page-kit";
import { cn } from "@/lib/utils";
import { minorText } from "./common";
import { LedgerStatusPill, shortDate, signedAmount, statusLabel, typeLabel } from "./ledger-common";
import { RecordDialog } from "./record-dialog";
import { UnderstandTool } from "./understand";

const PAGE_SIZE = 50;
const EXPORT_LIMIT = 5000;
const VIEWS: { id: string; label: string; query: LedgerQuery }[] = [
    { id: "all", label: "Everything", query: {} },
    { id: "unpaid", label: "Unpaid invoices", query: { status: ["open", "partially_paid"] } },
    { id: "unmatched", label: "Payments to match", query: { status: ["unmatched"] } },
    { id: "flagged", label: "Flagged", query: { flagged: true } },
];
const SORTS = {
    newest: "Newest first",
    oldest: "Oldest first",
    largest: "Largest first",
    smallest: "Smallest first",
} as const;

function useDebounced(value: string, ms = 300) {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        const t = setTimeout(() => setSettled(value), ms);
        return () => clearTimeout(t);
    }, [value, ms]);
    return settled;
}

async function fetchAll(query: LedgerQuery): Promise<{ rows: LedgerRecord[]; total: number }> {
    const rows: LedgerRecord[] = [];
    let total: number;
    do {
        const page = await api.transactions({ ...query, limit: 500, offset: rows.length });
        total = page.total;
        rows.push(...page.items);
        if (!page.items.length) break;
    } while (rows.length < Math.min(total, EXPORT_LIMIT));
    return { rows, total };
}

export function LiveTransactions() {
    const { period } = useWorkspace();
    const [search, setSearch] = useState("");
    const [view, setView] = useState("all");
    const [currency, setCurrency] = useState("all");
    const [sort, setSort] = useState<keyof typeof SORTS>("newest");
    const [offset, setOffset] = useState(0);
    const [selected, setSelected] = useState<string | null>(null);
    // Show everything first; choosing dates in the header narrows the list to them.
    const [useDates, setUseDates] = useState(false);
    const [lastPeriod, setLastPeriod] = useState(period);
    if (period !== lastPeriod) {
        setLastPeriod(period);
        setUseDates(true);
        setOffset(0);
    }
    const q = useDebounced(search.trim());
    const query: LedgerQuery = {
        ...VIEWS.find((v) => v.id === view)?.query,
        ...(q ? { q } : {}),
        ...(currency === "all" ? {} : { currency }),
        ...(useDates
            ? { from: format(period.from, "yyyy-MM-dd"), to: format(period.to, "yyyy-MM-dd") }
            : {}),
        sort,
    };
    const ledger = useQuery({
        queryKey: ["ledger", "list", query, offset],
        queryFn: () => api.transactions({ ...query, limit: PAGE_SIZE, offset }),
        placeholderData: keepPreviousData,
    });
    // Asked separately so the currency menu doesn't shrink to the one being viewed.
    const insights = useQuery({ queryKey: ["insights", ""], queryFn: () => api.cashInsights() });
    const currencies = insights.data?.currencies ?? [];

    const exportCsv = useMutation({
        mutationFn: () => fetchAll(query),
        onSuccess: ({ rows, total }) => {
            downloadFile(
                `transactions-${format(new Date(), "yyyy-MM-dd")}.csv`,
                csvString(
                    rows.map((r) => ({
                        Date: r.occurred_at.slice(0, 10),
                        Type: typeLabel(r.type),
                        Name: r.counterparty ?? "",
                        Reference: r.reference ?? "",
                        Description: r.description ?? "",
                        Currency: r.currency,
                        Amount: fromApiMinor(
                            r.direction === "outbound" ? -r.amount_minor : r.amount_minor,
                        ),
                        "Still owed": r.type === "invoice" ? fromApiMinor(r.open_minor) : "",
                        Status: statusLabel(r.status),
                        Flagged: r.flagged ? "Yes" : "",
                    })),
                ),
            );
            if (rows.length < total)
                toast.warning(
                    `Exported the first ${rows.length.toLocaleString()} of ${total.toLocaleString()}. Narrow the dates to get the rest.`,
                );
            else toast.success(`Exported ${rows.length.toLocaleString()} transactions`);
        },
        onError: (e) => toast.error(e.message),
    });

    const change = (apply: () => void) => {
        apply();
        setOffset(0);
    };
    const page = ledger.data;
    const filtered = view !== "all" || !!q || useDates || currency !== "all";

    return (
        <Page
            title="Transactions"
            subtitle="Every invoice, payment and fee from the files you uploaded"
            actions={
                <>
                    <SourceBadge live />
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={!page?.total || exportCsv.isPending}
                        onClick={() => exportCsv.mutate()}
                    >
                        {exportCsv.isPending ? <Loader2 className="animate-spin" /> : <Download />}
                        Export
                    </Button>
                </>
            }
        >
            <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                    <Input
                        type="search"
                        aria-label="Search transactions"
                        placeholder="Search a name, reference or description"
                        className="w-full sm:w-72"
                        value={search}
                        onChange={(e) => change(() => setSearch(e.target.value))}
                    />
                    <Button
                        variant={useDates ? "secondary" : "outline"}
                        aria-pressed={useDates}
                        onClick={() => change(() => setUseDates((x) => !x))}
                    >
                        <CalendarDays />
                        {useDates ? formatPeriod(period) : "All dates"}
                    </Button>
                    {currencies.length > 1 && (
                        <Select
                            value={currency}
                            onValueChange={(v) => change(() => setCurrency(v))}
                        >
                            <SelectTrigger className="w-36" aria-label="Currency">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All currencies</SelectItem>
                                {currencies.map((c) => (
                                    <SelectItem key={c} value={c}>
                                        {c}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                    <Select
                        value={sort}
                        onValueChange={(v) => change(() => setSort(v as keyof typeof SORTS))}
                    >
                        <SelectTrigger className="w-40" aria-label="Sort">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {Object.entries(SORTS).map(([id, label]) => (
                                <SelectItem key={id} value={id}>
                                    {label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
                    {VIEWS.map((v) => (
                        <button
                            key={v.id}
                            type="button"
                            aria-pressed={view === v.id}
                            onClick={() => change(() => setView(v.id))}
                            className={cn(
                                "rounded-md border px-3 py-1.5 text-sm",
                                view === v.id ? "bg-foreground text-background" : "hover:bg-muted",
                            )}
                        >
                            {v.label}
                        </button>
                    ))}
                </div>
            </div>

            <ErrorLine error={ledger.error} />
            {page && page.totals.length > 0 && (
                <div className="space-y-1">
                    {page.totals.map((t) => (
                        <p key={t.currency} className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                            {(
                                [
                                    ["Money in", t.money_in_minor],
                                    ["Money out", t.money_out_minor],
                                    ["Invoiced", t.invoiced_minor],
                                    ["Still owed to you", t.open_minor],
                                ] as const
                            )
                                .filter(([, minor]) => minor > 0)
                                .map(([label, minor]) => (
                                    <span key={label} className="text-muted-foreground">
                                        {label}{" "}
                                        <span className="num font-medium text-foreground">
                                            {minorText(minor, t.currency)}
                                        </span>
                                    </span>
                                ))}
                        </p>
                    ))}
                </div>
            )}

            <div className="relative overflow-x-auto rounded-lg border bg-card">
                <table
                    className={cn("w-full text-sm", ledger.isPlaceholderData && "opacity-60")}
                    aria-busy={ledger.isFetching}
                >
                    <thead className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                        <tr>
                            {["Date", "Name", "Reference", "Type", "Amount", "Status", ""].map(
                                (h) => (
                                    <th
                                        key={h}
                                        className={cn(
                                            "whitespace-nowrap px-3 py-2 font-medium",
                                            h === "Amount" && "text-right",
                                            ["Date", "Reference", "Type", ""].includes(h) &&
                                                "hidden md:table-cell",
                                        )}
                                    >
                                        {h || <span className="sr-only">Actions</span>}
                                    </th>
                                ),
                            )}
                        </tr>
                    </thead>
                    <tbody className="divide-y">
                        {page?.items.map((r) => (
                            <tr
                                key={r.id}
                                onClick={() => setSelected(r.id)}
                                className="group cursor-pointer transition-colors hover:bg-muted/50"
                            >
                                <td className="num hidden whitespace-nowrap px-3 py-2 text-muted-foreground md:table-cell">
                                    {shortDate(r.occurred_at)}
                                </td>
                                <td className="max-w-32 truncate px-3 py-2 font-medium md:max-w-64">
                                    {r.counterparty ?? r.description ?? "Not identified"}
                                    <span className="block truncate text-xs font-normal text-muted-foreground md:hidden">
                                        {[
                                            shortDate(r.occurred_at),
                                            r.reference ?? typeLabel(r.type),
                                        ]
                                            .filter(Boolean)
                                            .join(" · ")}
                                    </span>
                                </td>
                                <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground md:table-cell">
                                    {r.reference ?? ""}
                                </td>
                                <td className="hidden whitespace-nowrap px-3 py-2 md:table-cell">
                                    {typeLabel(r.type)}
                                </td>
                                <td className="num whitespace-nowrap px-3 py-2 text-right font-medium">
                                    {signedAmount(r)}
                                    {r.status === "partially_paid" && (
                                        <span className="block text-xs font-normal text-muted-foreground">
                                            {minorText(r.open_minor, r.currency)} left
                                        </span>
                                    )}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2">
                                    <span className="inline-flex items-center gap-2">
                                        <LedgerStatusPill status={r.status} />
                                        {r.flagged && (
                                            <Flag
                                                className="size-3.5 text-danger"
                                                aria-label="Flagged"
                                            />
                                        )}
                                    </span>
                                </td>
                                <td className="hidden px-2 py-1 text-right md:table-cell">
                                    <RowActions onView={() => setSelected(r.id)} />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {ledger.isPending && (
                    <p className="p-8 text-center text-sm text-muted-foreground">Loading…</p>
                )}
                {page?.total === 0 &&
                    (filtered ? (
                        <div className="space-y-3 p-8 text-center text-sm text-muted-foreground">
                            <p>Nothing matches these filters.</p>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                    change(() => {
                                        setSearch("");
                                        setView("all");
                                        setCurrency("all");
                                        setUseDates(false);
                                    })
                                }
                            >
                                Show everything
                            </Button>
                        </div>
                    ) : (
                        <div className="space-y-3 p-8 text-center text-sm text-muted-foreground">
                            <p>
                                No transactions yet. Upload a bank statement or your invoices and
                                they appear here.
                            </p>
                            <Button asChild size="sm">
                                <Link to="/app/sources">
                                    <Upload />
                                    Upload a file
                                </Link>
                            </Button>
                        </div>
                    ))}
            </div>

            {page && page.total > PAGE_SIZE && (
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                    <span className="num">
                        {offset + 1} to {Math.min(offset + PAGE_SIZE, page.total)} of{" "}
                        {page.total.toLocaleString()}
                    </span>
                    <span className="flex gap-2">
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={offset === 0}
                            onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                        >
                            Previous
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={offset + PAGE_SIZE >= page.total}
                            onClick={() => setOffset((o) => o + PAGE_SIZE)}
                        >
                            Next
                        </Button>
                    </span>
                </div>
            )}

            <details className="rounded-lg border bg-card">
                <summary className="cursor-pointer px-5 py-3 text-sm font-medium">
                    Check a single transaction
                </summary>
                <div className="border-t">
                    <UnderstandTool />
                </div>
            </details>
            <RecordDialog id={selected} onClose={() => setSelected(null)} />
        </Page>
    );
}
