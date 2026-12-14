import type {
    AgingBucket,
    Counterparty,
    CounterpartyPage,
    CounterpartyQuery,
    Statement,
} from "./api";
import type { Txn } from "./demo-data";
import { toApiMinor } from "./money";

/** The customer directory for the demo account, worked out from its example records in the
 * same shape as the API. Money received stands for a paid or unpaid invoice; money spent
 * stands for a supplier payment. */
const DAY = 86_400_000;
const LIMITS: [number, string][] = [
    [30, "0-30"],
    [60, "31-60"],
    [90, "61-90"],
    [Infinity, "90+"],
];
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
// Example payments arrive 4 to 24 days after their invoice.
const paidAt = (r: Txn) =>
    new Date(Math.min(Date.now(), at(r.date) + (4 + (r.row % 21)) * DAY)).toISOString();
const minor = (r: Txn) => toApiMinor(Math.abs(r.amount));

function demoStatementFor(name: string, rows: Txn[], currency: string, now: Date): Statement {
    const theirs = rows.filter((r) => r.counterparty === name);
    const sales = theirs.filter((r) => r.amount > 0).sort((a, b) => at(a.date) - at(b.date));
    const invoices = sales.map((r) => {
        const paid = r.status === "matched";
        return {
            id: r.id,
            occurred_at: new Date(at(r.date)).toISOString(),
            reference: r.reference,
            description: null,
            amount_minor: minor(r),
            paid_minor: paid ? minor(r) : 0,
            open_minor: paid ? 0 : minor(r),
            age_days: Math.max(0, Math.floor((now.getTime() - at(r.date)) / DAY)),
            status: paid ? ("paid" as const) : ("open" as const),
        };
    });
    const settled = sales.filter((r) => r.status === "matched");
    const payments = settled
        .map((r) => ({
            id: r.id,
            occurred_at: paidAt(r),
            reference: r.reference,
            description: r.source,
            amount_minor: minor(r),
        }))
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
    const open = invoices.filter((i) => i.open_minor > 0);
    const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);
    const aging: AgingBucket[] = LIMITS.map(([limit, bucket], i) => {
        const from = LIMITS[i - 1]?.[0] ?? -1;
        const inside = open.filter((x) => x.age_days > from && x.age_days <= limit);
        return {
            bucket,
            open_minor: sum(inside.map((x) => x.open_minor)),
            invoices: inside.length,
        };
    });
    const waits = settled.map((r) => 4 + (r.row % 21));
    const counterparty: Counterparty = {
        key: name,
        name,
        invoices: invoices.length,
        invoiced_minor: sum(invoices.map((i) => i.amount_minor)),
        open_invoices: open.length,
        open_minor: sum(open.map((i) => i.open_minor)),
        open_over_30_days_minor: sum(open.filter((i) => i.age_days > 30).map((i) => i.open_minor)),
        oldest_days: open.length ? Math.max(...open.map((i) => i.age_days)) : null,
        aging,
        average_days_to_pay: waits.length ? sum(waits) / waits.length : null,
        money_in_minor: sum(payments.map((p) => p.amount_minor)),
        money_out_minor: sum(theirs.filter((r) => r.amount < 0).map(minor)),
        last_payment_at: payments[0]?.occurred_at ?? null,
    };
    return { currency, as_of: now.toISOString().slice(0, 10), counterparty, invoices, payments };
}

function inCurrency(records: Txn[], currency?: string) {
    const counts = new Map<string, number>();
    for (const r of records) counts.set(r.currency, (counts.get(r.currency) ?? 0) + 1);
    const currencies = [...counts].sort((a, b) => b[1] - a[1]).map(([c]) => c);
    const chosen = currency || currencies[0] || null;
    return { currencies, chosen, rows: records.filter((r) => r.currency === chosen) };
}

export function demoStatement(
    records: Txn[],
    name: string,
    currency: string,
    now = new Date(),
): Statement {
    return demoStatementFor(name, inCurrency(records, currency).rows, currency, now);
}

export function demoCounterparties(
    records: Txn[],
    { q = "", currency, owing = false, limit = 50, offset = 0 }: CounterpartyQuery = {},
    now = new Date(),
): CounterpartyPage {
    const { currencies, chosen, rows } = inCurrency(records, currency);
    const everyone = [...new Set(rows.map((r) => r.counterparty))].map(
        (name) => demoStatementFor(name, rows, chosen ?? "", now).counterparty,
    );
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = everyone
        .filter((p) => !owing || p.open_minor > 0)
        .filter((p) => words.every((w) => p.name.toLowerCase().includes(w)))
        .sort((a, b) => b.open_minor - a.open_minor || a.name.localeCompare(b.name));
    return {
        currencies,
        currency: chosen,
        items: found.slice(offset, offset + limit),
        total: found.length,
        owing: everyone.filter((p) => p.open_minor > 0).length,
        open_minor: everyone.reduce((t, p) => t + p.open_minor, 0),
        open_over_30_days_minor: everyone.reduce((t, p) => t + p.open_over_30_days_minor, 0),
        unnamed_open_minor: 0,
    };
}
