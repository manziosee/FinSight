import { createFileRoute } from "@tanstack/react-router";
import { AccountForm } from "@/components/finsight/account-form";
import { pageHead } from "@/components/finsight/page-kit";
import { loginSearch } from "@/lib/demo-access";
export const Route = createFileRoute("/login")({
    validateSearch: loginSearch,
    head: () =>
        pageHead("Sign in", "Sign in to your FinSight workspace, or try it with a demo account."),
    component: Login,
});
function Login() {
    const { demo, next } = Route.useSearch();
    return <AccountForm demo={!!demo} next={next} />;
}
