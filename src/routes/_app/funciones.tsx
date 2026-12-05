import { createFileRoute } from "@tanstack/react-router";
import { SmartFunctionsPage } from "@/features/smart-functions-page";
import { functionTab, type FunctionTabId } from "@/lib/nav-config";

export const Route = createFileRoute("/_app/funciones")({
  validateSearch: (search: Record<string, unknown>): { tab: FunctionTabId } => ({
    tab: functionTab(search.tab),
  }),
  component: FuncionesRoute,
});

function FuncionesRoute() {
  const { tab } = Route.useSearch();
  return <SmartFunctionsPage tab={tab} />;
}
