import { useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Download, FileText, Loader2, Mail, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { useDebounced } from "@/hooks/use-debounced";
import type { Counterparty, CounterpartyPage, CounterpartyQuery, Statement } from "@/lib/api";
import { fromApiMinor } from "@/lib/money";
import { statementDate, statementEmail } from "@/lib/statement-text";
import { useTenantValue } from "@/lib/tenant-store";
import { cn } from "@/lib/utils";
import { csvString, downloadFile } from "@/lib/workspace";
import { AGE_LABEL, minorText } from "./live/common";
import { LedgerStatusPill } from "./live/ledger-common";
import { ErrorLine, Metrics, Page, Pill, SourceBadge } from "./page-kit";

const PAGE_SIZE = 50;

/** Where the directory reads from: the API, or the example records of the demo account. */
export interface DirectorySource {
    /** Keeps cached answers from different sources apart. */
    id: string;
    list: (query: CounterpartyQuery) => Promise<CounterpartyPage>;
    statement: (key: string, currency: string) => Promise<Statement>;
}

const days = (n: number) => `${Math.round(n)} ${Math.round(n) === 1 ? "day" : "days"}`;
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

function AgePill({ p }: { p: Counterparty }) {
    if (p.oldest_days === null) return <Pill tone="success">Nothing owed</Pill>;
    const tone = p.oldest_days > 60 ? "danger" : p.oldest_days > 30 ? "warning" : "neutral";
    return <Pill tone={tone}>{days(p.oldest_days)}</Pill>;
}

export function CounterpartyDirectory({
    source,
    live,
    business,
}: {
    source: DirectorySource;
    live: boolean;
    business: { tenantId: string; name: string };
}) {
    const [search, setSearch] = useState("");
    const [owing, setOwing] = useState(false);
    const [currency, setCurrency] = useState("");
    const [offset, setOffset] = useState(0);
    const [selected, setSelected] = useState<Counterparty | null>(null);
    const q = useDebounced(search.trim());
    const query: CounterpartyQuery = {
        ...(q ? { q } : {}),
        ...(currency ? { currency } : {}),
        ...(owing ? { owing } : {}),
    };
    const directory = useQuery({
        queryKey: ["counterparties", source.id, query, offset],
        queryFn: () => source.list({ ...query, limit: PAGE_SIZE, offset }),
        placeholderData: keepPreviousData,
    });
    const page = directory.data;
    const cur = page?.currency ?? "";
    const filtered = !!q || owing;
    const change = (apply: () => void) => {
        apply();
        setOffset(0);
    };
    const exportCsv = useMutation({
        mutationFn: async () => {
            const rows: Counterparty[] = [];
            let total: number;
            do {
                const next = await source.list({ ...query, limit: 500, offset: rows.length });
                total = next.total;
                rows.push(...next.items);
                if (!next.items.length) break;
            } while (rows.length < total);
            return rows;
        },
        onSuccess: (rows) =>
            downloadFile(
                `customers-${new Date().toISOString().slice(0, 10)}.csv`,
                csvString(
                    rows.map((p) => ({
                        Name: p.name,
                        Currency: cur,
                        "Still owed": fromApiMinor(p.open_minor),
                        "Unpaid invoices": p.open_invoices,
                        ...Object.fromEntries(
                            p.aging.map((a) => [
                                AGE_LABEL[a.bucket] ?? a.bucket,
                                fromApiMinor(a.open_minor),
                            ]),
                        ),
                        Invoiced: fromApiMinor(p.invoiced_minor),
                        Received: fromApiMinor(p.money_in_minor),
                        "Paid to them": fromApiMinor(p.money_out_minor),
                        "Usually pays in (days)": p.average_days_to_pay ?? "",
                        "Last payment": p.last_payment_at?.slice(0, 10) ?? "",
                    })),
                ),
            ),
        onError: (e) => toast.error(e.message),
    });

    return (
        <Page
            title="Counterparties"
            subtitle="Who owes you, how long they take to pay, and statements you can send them"
            actions={
                <>
                    <SourceBadge live={live} />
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
            <ErrorLine error={directory.error} />
            {page?.currency && (
                <Metrics
                    items={[
                        { label: "Still owed to you", value: minorText(page.open_minor, cur) },
                        {
                            label: "Over 30 days old",
                            value: minorText(page.open_over_30_days_minor, cur),
                        },
                        { label: "Owe you money", value: page.owing.toLocaleString() },
                        {
                            label: filtered ? "Shown" : "Customers and suppliers",
                            value: page.total.toLocaleString(),
                        },
                    ]}
                />
            )}
            <div className="flex flex-wrap gap-2">
                <Input
                    type="search"
                    aria-label="Search counterparties"
                    placeholder="Search a name"
                    className="w-full sm:w-72"
                    value={search}
                    onChange={(e) => change(() => setSearch(e.target.value))}
                />
                <div className="flex gap-2" role="group" aria-label="Show">
                    {[false, true].map((value) => (
                        <button
                            key={String(value)}
                            type="button"
                            aria-pressed={owing === value}
                            onClick={() => change(() => setOwing(value))}
                            className={cn(
                                "rounded-md border px-3 py-1.5 text-sm",
                                owing === value
                                    ? "bg-foreground text-background"
                                    : "hover:bg-muted",
                            )}
                        >
                            {value ? "Owe you money" : "Everyone"}
                        </button>
                    ))}
                </div>
                {(page?.currencies.length ?? 0) > 1 && (
                    <Select value={cur} onValueChange={(v) => change(() => setCurrency(v))}>
                        <SelectTrigger className="w-28" aria-label="Currency">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {page?.currencies.map((c) => (
                                <SelectItem key={c} value={c}>
                                    {c}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                )}
            </div>

            <div className="overflow-x-auto rounded-lg border bg-card">
                <table
                    className={cn("w-full text-sm", directory.isPlaceholderData && "opacity-60")}
                    aria-busy={directory.isFetching}
                >
                    <thead className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                        <tr>
                            <th className="px-4 py-3 font-medium">Name</th>
                            <th className="whitespace-nowrap px-4 py-3 text-right font-medium">
                                Still owed
                            </th>
                            <th className="whitespace-nowrap px-4 py-3 font-medium">
                                Oldest unpaid
                            </th>
                            <th className="hidden whitespace-nowrap px-4 py-3 font-medium md:table-cell">
                                Usually pays in
                            </th>
                            <th className="hidden whitespace-nowrap px-4 py-3 font-medium md:table-cell">
                                Last payment
                            </th>
                        </tr>
                    </thead>
                    <tbody className="divide-y">
                        {page?.items.map((p) => (
                            <tr
                                key={p.key}
                                onClick={() => setSelected(p)}
                                className="cursor-pointer transition-colors hover:bg-muted/50"
                            >
                                <td className="max-w-36 px-4 py-3 md:max-w-72">
                                    <button
                                        type="button"
                                        className="block max-w-full truncate text-left font-medium hover:text-primary hover:underline"
                                    >
                                        {p.name}
                                    </button>
                                    <span className="block truncate text-xs text-muted-foreground">
                                        {p.invoices
                                            ? plural(p.invoices, "invoice")
                                            : p.money_out_minor
                                              ? `You paid ${minorText(p.money_out_minor, cur)}`
                                              : "No invoices"}
                                    </span>
                                </td>
                                <td className="num whitespace-nowrap px-4 py-3 text-right font-medium">
                                    {p.open_minor ? minorText(p.open_minor, cur) : "—"}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3">
                                    {p.invoices > 0 && <AgePill p={p} />}
                                </td>
                                <td className="hidden whitespace-nowrap px-4 py-3 md:table-cell">
                                    {p.average_days_to_pay === null
                                        ? ""
                                        : days(p.average_days_to_pay)}
                                </td>
                                <td className="num hidden whitespace-nowrap px-4 py-3 text-muted-foreground md:table-cell">
                                    {p.last_payment_at && statementDate(p.last_payment_at)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {directory.isPending && (
                    <p className="p-8 text-center text-sm text-muted-foreground">Loading…</p>
                )}
                {page?.total === 0 && (
                    <div className="space-y-3 p-8 text-center text-sm text-muted-foreground">
                        <p>
                            {filtered
                                ? "Nobody matches this search."
                                : "No customers yet. Upload your invoices and they appear here."}
                        </p>
                        {!filtered && (
                            <Button asChild size="sm">
                                <Link to="/app/sources">
                                    <Upload />
                                    Upload a file
                                </Link>
                            </Button>
                        )}
                    </div>
                )}
            </div>
            {page && page.unnamed_open_minor > 0 && (
                <p className="text-sm text-muted-foreground">
                    Another {minorText(page.unnamed_open_minor, cur)} is owed on invoices that don't
                    say who the customer is. Find them under Transactions.
                </p>
            )}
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
            <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
                <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
                    {selected && (
                        <StatementView
                            party={selected}
                            currency={cur}
                            source={source}
                            live={live}
                            business={business}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </Page>
    );
}

function StatementView({
    party,
    currency,
    source,
    live,
    business,
}: {
    party: Counterparty;
    currency: string;
    source: DirectorySource;
    live: boolean;
    business: { tenantId: string; name: string };
}) {
    const [savedName, setSavedName] = useTenantValue(business.tenantId, "statementFrom", "");
    const [showPaid, setShowPaid] = useState(party.open_invoices === 0);
    const from = savedName.trim() || business.name;
    const statement = useQuery({
        queryKey: ["counterparties", source.id, "statement", party.key, currency],
        queryFn: () => source.statement(party.key, currency),
    });
    const pdf = useMutation({
        mutationFn: async (data: Statement) => {
            const { createStatementPdf } = await import("@/lib/statement-pdf");
            const { deliverReportPdf } = await import("@/lib/report-pdf");
            const name = party.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-");
            await deliverReportPdf(
                await createStatementPdf(data, { from, example: !live }),
                `statement-${name}-${data.as_of}.pdf`,
            );
        },
        onError: (e) => toast.error(e.message),
    });
    const data = statement.data;
    const p = data?.counterparty ?? party;
    const invoices = data?.invoices.filter((i) => showPaid || i.open_minor > 0) ?? [];
    const paidCount = p.invoices - p.open_invoices;

    return (
        <div className="min-w-0 space-y-5">
            <DialogHeader>
                <DialogTitle>{p.name}</DialogTitle>
                <DialogDescription>
                    {p.open_minor
                        ? `Owes you ${minorText(p.open_minor, currency)} on ${plural(p.open_invoices, "invoice")}.`
                        : "Owes you nothing."}
                </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                {(
                    [
                        ["Invoiced", minorText(p.invoiced_minor, currency)],
                        ["Received", minorText(p.money_in_minor, currency)],
                        [
                            "Usually pays in",
                            p.average_days_to_pay === null
                                ? "Not known yet"
                                : days(p.average_days_to_pay),
                        ],
                        p.money_out_minor
                            ? ["You paid them", minorText(p.money_out_minor, currency)]
                            : [
                                  "Last payment",
                                  p.last_payment_at ? statementDate(p.last_payment_at) : "None yet",
                              ],
                    ] as const
                ).map(([label, value]) => (
                    <div key={label} className="rounded-md bg-muted/50 p-3">
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                        <dd className="num mt-1 font-medium">{value}</dd>
                    </div>
                ))}
            </dl>
            {p.open_minor > 0 && (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                    {p.aging.map((a) => (
                        <div key={a.bucket} className="border-l-2 pl-3">
                            <dt className="text-xs text-muted-foreground">
                                {AGE_LABEL[a.bucket] ?? a.bucket}
                            </dt>
                            <dd className={cn("num", !a.open_minor && "text-muted-foreground")}>
                                {minorText(a.open_minor, currency)}
                            </dd>
                        </div>
                    ))}
                </dl>
            )}
            <ErrorLine error={statement.error} />
            {statement.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
            {data && p.invoices > 0 && (
                <section className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-medium">
                            {showPaid ? "All invoices" : "Unpaid invoices"}
                        </h3>
                        {paidCount > 0 && p.open_invoices > 0 && (
                            <Button
                                variant="link"
                                size="sm"
                                className="h-auto p-0"
                                onClick={() => setShowPaid((x) => !x)}
                            >
                                {showPaid ? "Show unpaid only" : `Show ${paidCount} paid too`}
                            </Button>
                        )}
                    </div>
                    <div className="max-h-64 overflow-auto rounded-md border">
                        <table className="w-full text-sm">
                            <thead className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                                <tr>
                                    <th className="px-3 py-2 font-medium">Date</th>
                                    <th className="px-3 py-2 font-medium">Invoice</th>
                                    <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">
                                        Amount
                                    </th>
                                    <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                                        Still owed
                                    </th>
                                    <th className="hidden px-3 py-2 font-medium sm:table-cell">
                                        Status
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-y">
                                {invoices.map((i) => (
                                    <tr key={i.id}>
                                        <td className="num whitespace-nowrap px-3 py-2 text-muted-foreground">
                                            {statementDate(i.occurred_at)}
                                        </td>
                                        <td className="max-w-40 truncate px-3 py-2">
                                            {i.reference ?? i.description ?? "No reference"}
                                        </td>
                                        <td className="num hidden whitespace-nowrap px-3 py-2 text-right sm:table-cell">
                                            {minorText(i.amount_minor, currency)}
                                        </td>
                                        <td className="num whitespace-nowrap px-3 py-2 text-right font-medium">
                                            {i.open_minor ? minorText(i.open_minor, currency) : "—"}
                                        </td>
                                        <td className="hidden px-3 py-2 sm:table-cell">
                                            <LedgerStatusPill status={i.status} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}
            {data && data.payments.length > 0 && (
                <details className="rounded-md border text-sm">
                    <summary className="cursor-pointer px-3 py-2 font-medium">
                        {plural(data.payments.length, "payment")} received
                    </summary>
                    <ul className="max-h-48 divide-y overflow-auto border-t">
                        {data.payments.map((x) => (
                            <li key={x.id} className="flex justify-between gap-3 px-3 py-2">
                                <span className="min-w-0 truncate text-muted-foreground">
                                    {statementDate(x.occurred_at)}
                                    {(x.reference ?? x.description) &&
                                        ` · ${x.reference ?? x.description}`}
                                </span>
                                <span className="num whitespace-nowrap">
                                    {minorText(x.amount_minor, currency)}
                                </span>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
            {data && p.invoices > 0 && (
                <div className="flex flex-wrap items-end justify-between gap-3 border-t pt-4">
                    <label className="text-xs text-muted-foreground">
                        Your business name on the statement
                        <Input
                            className="mt-1 w-full text-foreground sm:w-64"
                            maxLength={80}
                            placeholder={business.name}
                            value={savedName}
                            onChange={(e) => setSavedName(e.target.value)}
                        />
                    </label>
                    <div className="flex flex-wrap gap-2">
                        {p.open_minor > 0 && (
                            <Button asChild variant="outline">
                                <a href={statementEmail(data, from)}>
                                    <Mail />
                                    Write email
                                </a>
                            </Button>
                        )}
                        <Button disabled={pdf.isPending} onClick={() => pdf.mutate(data)}>
                            {pdf.isPending ? <Loader2 className="animate-spin" /> : <FileText />}
                            Download statement
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}
