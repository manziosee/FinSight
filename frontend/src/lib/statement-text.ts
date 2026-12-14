import type { Statement } from "./api";
import { formatAmount, fromApiMinor } from "./money";

export const statementDate = (iso: string) =>
    new Date(iso).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
    });

/** A ready-to-send message with the same figures, for the person's own email app. */
export function statementEmail(statement: Statement, from: string): string {
    const { counterparty, currency } = statement;
    const money = (minor: number) => formatAmount(fromApiMinor(minor), currency);
    const lines = statement.invoices
        .filter((i) => i.open_minor > 0)
        .slice(0, 15)
        .map(
            (i) =>
                `- ${i.reference ?? "Invoice"}, ${statementDate(i.occurred_at)}: ${money(i.open_minor)}`,
        );
    const more = counterparty.open_invoices - lines.length;
    const body = [
        `Hello ${counterparty.name},`,
        "",
        `Our records show ${money(counterparty.open_minor)} still to be paid:`,
        "",
        ...lines,
        ...(more > 0 ? [`- and ${more} more`] : []),
        "",
        "If you have already paid, please send us the payment reference.",
        "",
        "Thank you,",
        from,
    ].join("\n");
    return `mailto:?subject=${encodeURIComponent(`Statement of account from ${from}`)}&body=${encodeURIComponent(body)}`;
}
