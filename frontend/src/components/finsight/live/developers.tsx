import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import { Code2, Copy, Play, KeyRound, ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "@/lib/api";
import { useSession } from "@/components/finsight/session";
import { ApiGap, ErrorLine, Page, Pill, SourceBadge } from "@/components/finsight/page-kit";
import { useLatestRun } from "./common";
import { ApiKeys } from "./api-keys";

export function LiveDevelopers() {
    const { user, apiUrl } = useSession();
    const { runId } = useLatestRun();
    const endpoints = [
        "reconciliation/summary",
        "reconciliation/weights",
        "audit?limit=5",
        "actions/catalog",
        ...(runId ? [`reconciliation/${runId}`] : []),
    ];
    const [path, setPath] = useState(endpoints[0] ?? "");
    const call = useMutation({ mutationFn: () => api.raw(path) });
    async function copy(text: string) {
        try {
            await navigator.clipboard.writeText(text);
            toast.success("Copied");
        } catch {
            toast.error("Clipboard unavailable");
        }
    }
    return (
        <Page
            title="Developers"
            subtitle="Try the live API, and manage the keys other systems use"
            actions={<SourceBadge live />}
        >
            <section className="space-y-3 border-y py-5">
                <div className="flex items-center gap-2 text-sm font-medium">
                    <Code2 className="size-5 text-primary" />
                    Request explorer
                </div>
                <form
                    className="flex flex-wrap gap-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (path.trim()) call.mutate();
                    }}
                >
                    <span className="self-center font-mono text-sm text-muted-foreground">
                        GET /v1/
                    </span>
                    <Input
                        aria-label="Endpoint path"
                        list="endpoints"
                        className="max-w-md font-mono"
                        value={path}
                        onChange={(e) => setPath(e.target.value)}
                    />
                    <datalist id="endpoints">
                        {endpoints.map((e) => (
                            <option key={e} value={e} />
                        ))}
                    </datalist>
                    <Button type="submit" disabled={call.isPending}>
                        {call.isPending ? <Loader2 className="animate-spin" /> : <Play />}Send
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label="Copy as curl"
                        onClick={() =>
                            void copy(`curl -H "Authorization: Bearer $TOKEN" ${apiUrl}/v1/${path}`)
                        }
                    >
                        <Copy />
                    </Button>
                </form>
                {call.data && (
                    <p className="text-xs text-muted-foreground">
                        <Pill tone={call.data.status < 400 ? "success" : "danger"}>
                            {call.data.status}
                        </Pill>{" "}
                        in {call.data.ms} ms
                    </p>
                )}
                <pre className="max-h-[480px] min-h-40 overflow-auto rounded-md border bg-muted p-5 text-xs leading-relaxed">
                    {call.data
                        ? JSON.stringify(call.data.body, null, 2)
                        : "Send a request to see the live response."}
                </pre>
                <div className="flex flex-wrap gap-4">
                    <Button asChild variant="link" className="h-auto p-0">
                        <Link to="/developers">All endpoints and scopes</Link>
                    </Button>
                    {apiUrl && (
                        <Button asChild variant="link" className="h-auto p-0">
                            <a href={`${apiUrl}/docs`} target="_blank" rel="noreferrer">
                                Try it in Swagger
                                <ExternalLink />
                            </a>
                        </Button>
                    )}
                </div>
            </section>
            <ApiKeys />
            <ErrorLine error={call.error} />
        </Page>
    );
}
