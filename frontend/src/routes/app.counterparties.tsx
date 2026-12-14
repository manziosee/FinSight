import { useMemo } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
    CounterpartyDirectory,
    type DirectorySource,
} from "@/components/finsight/counterparty-directory";
import { LiveCounterparties } from "@/components/finsight/live/counterparties";
import { pageHead } from "@/components/finsight/page-kit";
import { useSession } from "@/components/finsight/session";
import { useWorkspace } from "@/components/finsight/workspace-context";
import { demoCounterparties, demoStatement } from "@/lib/demo-counterparties";
export const Route = createFileRoute("/app/counterparties")({
    head: () =>
        pageHead(
            "Counterparties",
            "See who owes you, how long they take to pay, and send them a statement.",
        ),
    component: CounterpartiesPage,
});
function DemoCounterparties() {
    const { records, settings } = useWorkspace();
    const source = useMemo<DirectorySource>(
        () => ({
            id: `demo-${records.map((r) => r.id + r.status).join()}`,
            list: (query) => Promise.resolve(demoCounterparties(records, query)),
            statement: (key, currency) => Promise.resolve(demoStatement(records, key, currency)),
        }),
        [records],
    );
    return (
        <CounterpartyDirectory
            source={source}
            live={false}
            business={{ tenantId: "demo", name: settings.organization }}
        />
    );
}

function CounterpartiesPage() {
    const { isLive } = useSession();
    return isLive ? <LiveCounterparties /> : <DemoCounterparties />;
}
