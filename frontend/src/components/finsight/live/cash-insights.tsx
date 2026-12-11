import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/finsight/page-kit";
import { api, type CashInsights as Insights } from "@/lib/api";
import { formatAmount, fromApiMinor } from "@/lib/money";
import { minorText, pct } from "./common";

// Checked for colour-blind separation and contrast on both the light and dark card.
const SERIES = [
    { key: "invoiced", label: "Invoiced", color: "#7a65d4" },
    { key: "received", label: "Received", color: "#0092a3" },
    { key: "spent", label: "Spent", color: "#d9741a" },
] as const;
const AGE_LABEL: Record<string, string> = {
    "0-30": "Up to 30 days",
    "31-60": "31 to 60 days",
    "61-90": "61 to 90 days",
    "90+": "Over 90 days",
};

const compact = (n: number) => Intl.NumberFormat("en", { notation: "compact" }).format(n);
const monthName = (m: string, style: "short" | "long") =>
    new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", {
        month: style,
        ...(style === "long" ? { year: "numeric" } : {}),
        timeZone: "UTC",
    });

/** Cash in and out, how old unpaid invoices are, and who owes the most. */
export function CashInsights() {
    const [currency, setCurrency] = useState("");
    const insights = useQuery({
        queryKey: ["insights", currency],
        queryFn: () => api.cashInsights(currency || undefined),
        placeholderData: keepPreviousData,
    });
    const d = insights.data;
    if (insights.error) return <ErrorLine error={insights.error} />;
    if (!d?.currency) return null;
    const cur = d.currency;
    const stats = [
        {
            label: "Collected so far",
            value: d.collection_rate === null ? "No invoices" : pct(d.collection_rate),
            detail: `${minorText(d.collected_minor, cur)} of ${minorText(d.invoiced_minor, cur)}`,
        },
        {
            label: "Still owed to you",
            value: minorText(d.open_minor, cur),
            detail: `${minorText(d.open_over_30_days_minor, cur)} is over 30 days old`,
        },
        {
            label: "Customers pay in",
            value:
                d.average_days_to_pay === null
                    ? "Not known yet"
                    : `${Math.round(d.average_days_to_pay)} days`,
            detail: "Average, from matched invoices",
        },
        {
            label: "Money in minus money out",
            value: minorText(d.money_in_minor - d.money_out_minor, cur),
            detail: "All uploaded records",
        },
    ];
    return (
        <section className="space-y-4" aria-labelledby="cash-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="cash-heading" className="text-lg font-semibold">
                    Cash insights
                </h2>
                {d.currencies.length > 1 && (
                    <div className="flex gap-1" role="group" aria-label="Currency">
                        {d.currencies.map((c) => (
                            <Button
                                key={c}
                                size="sm"
                                variant={c === cur ? "secondary" : "ghost"}
                                aria-pressed={c === cur}
                                onClick={() => setCurrency(c)}
                            >
                                {c}
                            </Button>
                        ))}
                    </div>
                )}
            </div>
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {stats.map((s) => (
                    <div key={s.label} className="lift rounded-lg border bg-card p-4">
                        <dt className="text-xs text-muted-foreground">{s.label}</dt>
                        <dd className="num mt-1 text-lg font-semibold">{s.value}</dd>
                        <dd className="mt-1 text-xs text-muted-foreground">{s.detail}</dd>
                    </div>
                ))}
            </dl>
            <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
                <MonthlyChart data={d} currency={cur} />
                <div className="space-y-4">
                    <Aging data={d} currency={cur} />
                    <TopDebtors data={d} currency={cur} />
                </div>
            </div>
        </section>
    );
}

function MonthlyChart({ data, currency }: { data: Insights; currency: string }) {
    const rows = data.monthly.map((m) => ({
        month: m.month,
        invoiced: fromApiMinor(m.invoiced_minor),
        received: fromApiMinor(m.money_in_minor),
        spent: fromApiMinor(m.money_out_minor),
    }));
    const empty = rows.every((r) => !r.invoiced && !r.received && !r.spent);
    return (
        <div className="lift flex flex-col rounded-lg border bg-card p-4">
            <h3 className="text-sm font-medium">
                Last {rows.length} months · {currency}
            </h3>
            <ul className="mt-2 flex flex-wrap gap-4 text-xs text-muted-foreground">
                {SERIES.map((s) => (
                    <li key={s.key} className="flex items-center gap-1.5">
                        <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
                        {s.label}
                    </li>
                ))}
            </ul>
            {empty ? (
                <p className="py-24 text-center text-sm text-muted-foreground">
                    No records in the last {rows.length} months.
                </p>
            ) : (
                <div className="mt-3 min-h-72 flex-1" aria-hidden="true">
                    <ResponsiveContainer>
                        <BarChart data={rows} barGap={2} barCategoryGap="22%">
                            <CartesianGrid vertical={false} stroke="var(--border)" />
                            <XAxis
                                dataKey="month"
                                tickFormatter={(m: string) => monthName(m, "short")}
                                tickLine={false}
                                fontSize={11}
                                stroke="var(--muted-foreground)"
                            />
                            <YAxis
                                tickFormatter={compact}
                                tickLine={false}
                                axisLine={false}
                                width={48}
                                fontSize={11}
                                stroke="var(--muted-foreground)"
                            />
                            <Tooltip
                                cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                                labelFormatter={(m) => monthName(String(m), "long")}
                                formatter={(v) => formatAmount(Number(v), currency)}
                                itemStyle={{ color: "var(--popover-foreground)" }}
                                contentStyle={{
                                    background: "var(--popover)",
                                    border: "1px solid var(--border)",
                                    borderRadius: 8,
                                    fontSize: 12,
                                }}
                            />
                            {SERIES.map((s) => (
                                <Bar
                                    key={s.key}
                                    dataKey={s.key}
                                    name={s.label}
                                    fill={s.color}
                                    maxBarSize={24}
                                    radius={[4, 4, 0, 0]}
                                />
                            ))}
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            )}
            <details className="mt-3 text-xs">
                <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
                <div className="overflow-x-auto">
                    <table className="mt-2 w-full">
                        <thead className="text-left text-muted-foreground">
                            <tr>
                                <th className="py-1 font-medium">Month</th>
                                {SERIES.map((s) => (
                                    <th key={s.key} className="py-1 text-right font-medium">
                                        {s.label}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody className="num divide-y">
                            {rows.map((r) => (
                                <tr key={r.month}>
                                    <td className="py-1">{monthName(r.month, "long")}</td>
                                    {SERIES.map((s) => (
                                        <td key={s.key} className="py-1 text-right">
                                            {formatAmount(r[s.key], currency)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </div>
    );
}

function Aging({ data, currency }: { data: Insights; currency: string }) {
    const largest = Math.max(1, ...data.aging.map((b) => b.open_minor));
    return (
        <div className="lift rounded-lg border bg-card p-4">
            <h3 className="text-sm font-medium">How old are unpaid invoices?</h3>
            {data.open_minor === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                    Nothing is owed to you right now.
                </p>
            ) : (
                <ul className="mt-3 space-y-3 text-sm">
                    {data.aging.map((b) => (
                        <li key={b.bucket}>
                            <div className="flex justify-between gap-2">
                                <span>
                                    {AGE_LABEL[b.bucket] ?? b.bucket}{" "}
                                    <span className="text-xs text-muted-foreground">
                                        {b.invoices} {b.invoices === 1 ? "invoice" : "invoices"}
                                    </span>
                                </span>
                                <span className="num font-medium">
                                    {minorText(b.open_minor, currency)}
                                </span>
                            </div>
                            <div className="mt-1 h-2 rounded-sm bg-muted">
                                <div
                                    className="h-full rounded-sm"
                                    style={{
                                        width: `${(b.open_minor / largest) * 100}%`,
                                        background: SERIES[0].color,
                                    }}
                                />
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">Counted from the invoice date.</p>
        </div>
    );
}

function TopDebtors({ data, currency }: { data: Insights; currency: string }) {
    if (!data.top_debtors.length) return null;
    return (
        <div className="lift rounded-lg border bg-card p-4">
            <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">Who owes you most</h3>
                <Button asChild variant="link" size="sm" className="h-auto p-0">
                    <Link to="/app/transactions">
                        See invoices
                        <ArrowUpRight />
                    </Link>
                </Button>
            </div>
            <ol className="mt-2 divide-y text-sm">
                {data.top_debtors.map((t, i) => (
                    <li key={`${t.name}-${i}`} className="flex justify-between gap-3 py-2">
                        <span className="min-w-0">
                            <span className="block truncate font-medium">{t.name}</span>
                            <span className="text-xs text-muted-foreground">
                                {t.invoices} {t.invoices === 1 ? "invoice" : "invoices"}, oldest{" "}
                                {t.oldest_days} {t.oldest_days === 1 ? "day" : "days"}
                            </span>
                        </span>
                        <span className="num whitespace-nowrap font-medium">
                            {minorText(t.open_minor, currency)}
                        </span>
                    </li>
                ))}
            </ol>
        </div>
    );
}
