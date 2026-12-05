import { createFileRoute } from "@tanstack/react-router";
import { AdminPage } from "@/features/admin-page";
import { readAdminTab, type AdminTab } from "@/lib/nav-config";

export const Route = createFileRoute("/_app/administrar")({
  validateSearch: (search: Record<string, unknown>): { tab?: AdminTab } => {
    const tab = readAdminTab(search.tab);
    return tab ? { tab } : {};
  },
  component: AdministrarRoute,
});

function AdministrarRoute() {
  const { tab } = Route.useSearch();
  return <AdminPage key={tab ?? "creadoras"} initialTab={tab} />;
}
