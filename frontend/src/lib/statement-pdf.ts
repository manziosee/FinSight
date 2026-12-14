import { PDFDocument, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { Statement } from "./api";
import { formatAmount, fromApiMinor } from "./money";
import { logoBytes, reportColor, wrap } from "./report-pdf";
import { statementDate } from "./statement-text";

const WIDTH = 595.28;
const HEIGHT = 841.89;
const MARGIN = 42;
const COLUMNS = [
    { label: "Date", x: 0 },
    { label: "Invoice", x: 78 },
    { label: "Amount", x: 268, right: true },
    { label: "Paid", x: 360, right: true },
    { label: "Still owed", x: 452, right: true },
    { label: "Age", x: WIDTH - 2 * MARGIN - 8, right: true },
] as const;

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** A statement of account to send to a customer: the invoices they still owe. */
export async function createStatementPdf(
    statement: Statement,
    { from, example }: { from: string; example: boolean },
): Promise<Blob> {
    const { counterparty, currency } = statement;
    const money = (minor: number) => formatAmount(fromApiMinor(minor), currency);
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const [fontResponse, logo] = await Promise.all([
        fetch("/fonts/space-grotesk.ttf"),
        logoBytes(),
    ]);
    if (!fontResponse.ok) throw new Error("The document font could not be loaded. Try again.");
    const font = await pdf.embedFont(await fontResponse.arrayBuffer(), { subset: true });
    const mark = await pdf.embedPng(logo);
    const ink = reportColor("ink"),
        muted = reportColor("muted"),
        accent = reportColor("accent"),
        line = reportColor("line"),
        wash = reportColor("wash"),
        paper = reportColor("paper");
    pdf.setTitle(`Statement of account · ${counterparty.name}`);
    pdf.setAuthor(from);

    const inner = WIDTH - 2 * MARGIN;
    let page: PDFPage = pdf.addPage([WIDTH, HEIGHT]);
    let y = HEIGHT - MARGIN;
    const text = (value: string, x: number, at: number, size = 9, color = ink) =>
        page.drawText(value, { x: MARGIN + x, y: at, size, font, color });
    const right = (value: string, x: number, at: number, size = 9, color = ink) =>
        text(value, x - font.widthOfTextAtSize(value, size), at, size, color);
    const paragraph = (value: string, size: number, width: number, color = ink) => {
        for (const part of wrap(value, font, size, width)) {
            y -= size + 4;
            text(part, 0, y, size, color);
        }
    };
    const tableHead = () => {
        page.drawRectangle({ x: MARGIN, y: y - 22, width: inner, height: 22, color: accent });
        for (const c of COLUMNS)
            if ("right" in c) right(c.label, c.x, y - 15, 8, paper);
            else text(c.label, c.x + 8, y - 15, 8, paper);
        y -= 22;
    };

    text("Statement of account", 0, y - 18, 20);
    right(statementDate(statement.as_of), inner, y - 16, 10, muted);
    y -= 30;
    paragraph(`From ${from}`, 10, inner, muted);
    y -= 14;
    paragraph(counterparty.name, 14, inner);
    y -= 20;

    page.drawRectangle({ x: MARGIN, y: y - 58, width: inner, height: 58, color: wash });
    text("Total still owed", 12, y - 20, 9, muted);
    text(money(counterparty.open_minor), 12, y - 43, 18);
    right(
        `${counterparty.open_invoices} unpaid ${counterparty.open_invoices === 1 ? "invoice" : "invoices"}`,
        inner - 12,
        y - 20,
        9,
        muted,
    );
    if (counterparty.open_over_30_days_minor > 0)
        right(
            `${money(counterparty.open_over_30_days_minor)} is over 30 days old`,
            inner - 12,
            y - 40,
            9,
        );
    y -= 78;

    const open = statement.invoices.filter((i) => i.open_minor > 0);
    if (open.length) tableHead();
    else paragraph("Nothing is owed. Thank you.", 10, inner);
    for (const [index, invoice] of open.entries()) {
        const name = wrap(invoice.reference ?? invoice.description ?? "Invoice", font, 9, 85);
        const height = name.length * 12 + 10;
        if (y - height < 90) {
            page = pdf.addPage([WIDTH, HEIGHT]);
            y = HEIGHT - MARGIN;
            tableHead();
        }
        if (index % 2)
            page.drawRectangle({
                x: MARGIN,
                y: y - height,
                width: inner,
                height,
                color: wash,
            });
        const base = y - 15;
        text(statementDate(invoice.occurred_at), 8, base);
        name.forEach((part, i) => text(part, 86, base - i * 12));
        right(money(invoice.amount_minor), COLUMNS[2].x, base, 8.5);
        right(money(invoice.paid_minor), COLUMNS[3].x, base, 8.5);
        right(money(invoice.open_minor), COLUMNS[4].x, base, 8.5);
        right(days(invoice.age_days), COLUMNS[5].x, base);
        y -= height;
    }
    if (open.length) {
        page.drawLine({
            start: { x: MARGIN, y },
            end: { x: WIDTH - MARGIN, y },
            color: line,
            thickness: 0.8,
        });
        text("Total", 8, y - 18, 10);
        right(money(counterparty.open_minor), COLUMNS[4].x, y - 18, 10);
        y -= 34;
        paragraph(
            "Age is counted from the invoice date. If you have already paid, please send us the payment reference.",
            8,
            inner,
            muted,
        );
    }

    const pages = pdf.getPages();
    pages.forEach((current, i) => {
        page = current;
        page.drawImage(mark, { x: MARGIN, y: 26, width: 12, height: 12 });
        text(
            `Prepared with FinSight${example ? " · Example data, not a real statement" : ""}`,
            18,
            29,
            8,
            muted,
        );
        right(`Page ${i + 1} of ${pages.length}`, inner, 29, 8, muted);
    });
    const bytes = await pdf.save();
    return new Blob([new Uint8Array(bytes).buffer], { type: "application/pdf" });
}
