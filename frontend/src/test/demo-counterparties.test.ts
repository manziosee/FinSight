import { describe, expect, it } from "vitest";
import { demoCounterparties, demoStatement } from "@/lib/demo-counterparties";
import { transactions } from "@/lib/demo-data";

const NOW = new Date("2026-12-14T12:00:00Z");

describe("demo customer directory", () => {
    const page = demoCounterparties(transactions, {}, NOW);

    it("lists the largest amount owed first and adds up", () => {
        expect(page.currency).toBe("RWF");
        const owed = page.items.map((p) => p.open_minor);
        expect(owed).toEqual([...owed].sort((a, b) => b - a));
        expect(owed.reduce((a, b) => a + b, 0)).toBe(page.open_minor);
        for (const p of page.items)
            expect(p.aging.reduce((t, a) => t + a.open_minor, 0)).toBe(p.open_minor);
    });

    it("filters by name and by who owes money", () => {
        const owing = demoCounterparties(transactions, { owing: true }, NOW);
        expect(owing.total).toBe(page.owing);
        const found = demoCounterparties(transactions, { q: "foods kig" }, NOW);
        expect(found.items.map((p) => p.name)).toEqual(["Kigali Fresh Foods"]);
    });

    it("gives a statement that agrees with the list", () => {
        const first = page.items[0]!;
        const statement = demoStatement(transactions, first.name, "RWF", NOW);
        expect(statement.counterparty).toEqual(first);
        expect(statement.invoices.reduce((t, i) => t + i.open_minor, 0)).toBe(first.open_minor);
    });
});
