import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { api, type ApiKeyInfo } from "@/lib/api";
import { displayName } from "@/lib/avatars";
import { SCOPE_LABELS } from "@/lib/scopes";
import { useSession } from "@/components/finsight/session";
import { ErrorLine, Pill } from "@/components/finsight/page-kit";
import { shortDate } from "./ledger-common";

const LIFETIMES = [
    { days: 30, label: "30 days" },
    { days: 90, label: "90 days" },
    { days: 365, label: "1 year" },
] as const;

const STATUS: Record<ApiKeyInfo["status"], { label: string; tone: "success" | "neutral" }> = {
    active: { label: "Active", tone: "success" },
    expired: { label: "Expired", tone: "neutral" },
    revoked: { label: "Revoked", tone: "neutral" },
};

function expiryText(k: ApiKeyInfo) {
    if (k.status === "revoked" || !k.expires_at) return "";
    const days = Math.ceil((Date.parse(k.expires_at) - Date.now()) / 86_400_000);
    if (k.status === "expired") return `Expired ${shortDate(k.expires_at)}`;
    return days <= 14
        ? `Expires in ${days} ${days === 1 ? "day" : "days"}`
        : `Until ${shortDate(k.expires_at)}`;
}

/** Create keys for other systems, see which ones exist and when they were used, revoke them. */
export function ApiKeys() {
    const { user } = useSession();
    const queryClient = useQueryClient();
    const keys = useQuery({ queryKey: ["api-keys"], queryFn: api.apiKeys });
    const [name, setName] = useState("");
    const [scopes, setScopes] = useState<string[]>([]);
    const [days, setDays] = useState("90");
    const [revoking, setRevoking] = useState<ApiKeyInfo | null>(null);
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    const create = useMutation({
        mutationFn: () => api.createApiKey(name.trim(), scopes, Number(days)),
        onSuccess: () => {
            setName("");
            setScopes([]);
            void refresh();
        },
    });
    const revoke = useMutation({
        mutationFn: (k: ApiKeyInfo) => api.revokeApiKey(k.id),
        onSuccess: (_, k) => {
            toast.success(`${k.name} revoked`, {
                description: "Anything using it stops working within a minute.",
            });
            setRevoking(null);
            void refresh();
        },
        onError: (e) => toast.error(e.message),
    });
    async function copy(text: string) {
        try {
            await navigator.clipboard.writeText(text);
            toast.success("Copied");
        } catch {
            toast.error("Clipboard unavailable");
        }
    }
    const list = keys.data ?? [];
    const showOwner = list.some((k) => !k.is_yours);

    return (
        <section className="space-y-6">
            <div className="space-y-4">
                <h2 className="flex items-center gap-2 text-sm font-medium">
                    <KeyRound className="size-4 text-primary" />
                    Create an API key
                </h2>
                <p className="text-sm text-muted-foreground">
                    A key lets another system use FinSight on your behalf. It can only do what you
                    allow here, never more than you can yourself, and it stops working when it
                    expires, when you revoke it, or if your own access is suspended.
                </p>
                <div className="flex flex-wrap gap-2">
                    <Input
                        aria-label="Key name"
                        className="max-w-sm"
                        placeholder="What it's for, e.g. ERP sync"
                        value={name}
                        maxLength={255}
                        onChange={(e) => setName(e.target.value)}
                    />
                    <Select value={days} onValueChange={setDays}>
                        <SelectTrigger className="w-44" aria-label="Expires after">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {LIFETIMES.map((l) => (
                                <SelectItem key={l.days} value={String(l.days)}>
                                    Expires in {l.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <fieldset className="grid max-w-3xl gap-2 sm:grid-cols-3">
                    <legend className="mb-2 text-xs text-muted-foreground">It can</legend>
                    {(user?.scopes ?? []).map((s) => (
                        <label key={s} className="flex items-center gap-2 text-sm">
                            <Checkbox
                                checked={scopes.includes(s)}
                                onCheckedChange={(v) =>
                                    setScopes((xs) =>
                                        v === true ? [...xs, s] : xs.filter((x) => x !== s),
                                    )
                                }
                            />
                            {SCOPE_LABELS[s] ?? s}
                        </label>
                    ))}
                </fieldset>
                <Button
                    disabled={!name.trim() || !scopes.length || create.isPending}
                    onClick={() => create.mutate()}
                >
                    {create.isPending ? <Loader2 className="animate-spin" /> : <KeyRound />}
                    Create key
                </Button>
                <ErrorLine error={create.error} />
                {create.data && (
                    <div className="rounded-lg border border-warning bg-warning-soft p-4 text-sm">
                        <p className="font-medium">
                            {create.data.name} · works until {shortDate(create.data.expires_at)}
                        </p>
                        <div className="mt-2 flex items-center gap-2">
                            <code className="break-all rounded bg-background px-2 py-1 text-xs">
                                {create.data.api_key}
                            </code>
                            <Button
                                size="icon"
                                variant="outline"
                                aria-label="Copy key"
                                onClick={() => void copy(create.data.api_key)}
                            >
                                <Copy />
                            </Button>
                        </div>
                        <p className="mt-2 text-xs">
                            Copy it now and keep it somewhere safe: it won't be shown again. Send it
                            as <code>X-API-Key</code>.
                        </p>
                    </div>
                )}
            </div>

            <div className="space-y-3">
                <h2 className="text-sm font-medium">
                    {showOwner ? "Keys in this workspace" : "Your keys"}
                </h2>
                <ErrorLine error={keys.error} />
                {keys.isSuccess && !list.length && (
                    <p className="text-sm text-muted-foreground">No keys yet.</p>
                )}
                {list.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border bg-card">
                        <table className="w-full text-sm">
                            <thead className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                                <tr>
                                    <th className="px-4 py-2 font-medium">Name</th>
                                    {showOwner && (
                                        <th className="px-4 py-2 font-medium">Made by</th>
                                    )}
                                    <th className="px-4 py-2 font-medium">Last used</th>
                                    <th className="px-4 py-2 font-medium">Status</th>
                                    <th className="px-4 py-2">
                                        <span className="sr-only">Actions</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-y">
                                {list.map((k) => (
                                    <tr key={k.id}>
                                        <td className="px-4 py-2">
                                            <span className="font-medium">{k.name}</span>
                                            <span className="block text-xs text-muted-foreground">
                                                {k.scopes
                                                    .map((s) => SCOPE_LABELS[s] ?? s)
                                                    .join(", ")}
                                            </span>
                                        </td>
                                        {showOwner && (
                                            <td className="px-4 py-2">
                                                {k.is_yours ? "You" : displayName(k.client_id)}
                                            </td>
                                        )}
                                        <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">
                                            {k.last_used_at ? shortDate(k.last_used_at) : "Never"}
                                        </td>
                                        <td className="whitespace-nowrap px-4 py-2">
                                            <Pill tone={STATUS[k.status].tone}>
                                                {STATUS[k.status].label}
                                            </Pill>
                                            <span className="block text-xs text-muted-foreground">
                                                {expiryText(k)}
                                            </span>
                                        </td>
                                        <td className="px-2 py-2 text-right">
                                            {k.status === "active" && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="text-danger hover:text-danger"
                                                    onClick={() => setRevoking(k)}
                                                >
                                                    <Trash2 />
                                                    Revoke
                                                </Button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
            <AlertDialog open={!!revoking} onOpenChange={(o) => !o && setRevoking(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Revoke {revoking?.name}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Anything using this key stops working within a minute. This can't be
                            undone: make a new key if you need one again.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Keep it</AlertDialogCancel>
                        <AlertDialogAction
                            className="bg-danger text-white hover:bg-danger/90"
                            disabled={revoke.isPending}
                            onClick={(e) => {
                                e.preventDefault();
                                if (revoking) revoke.mutate(revoking);
                            }}
                        >
                            {revoke.isPending && <Loader2 className="animate-spin" />}
                            Revoke
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </section>
    );
}
