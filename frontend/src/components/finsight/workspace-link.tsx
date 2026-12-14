import type { ComponentProps } from "react";
import { Link } from "@tanstack/react-router";
import type { FileRouteTypes } from "@/routeTree.gen";
import { useSession } from "./session";

export type WorkspacePath = Extract<FileRouteTypes["to"], `/app${string}`>;

/** A link from the public site into the workspace. Visitors who haven't signed in get the
 * sign-in page with the demo account filled in, then land on the page they asked for. */
export function WorkspaceLink({
    to,
    ...props
}: { to: WorkspacePath } & Omit<ComponentProps<"a">, "href" | "target">) {
    const { isLive, isDemo } = useSession();
    return isLive || isDemo ? (
        <Link to={to} {...props} />
    ) : (
        <Link to="/login" search={{ demo: true, next: to }} {...props} />
    );
}
