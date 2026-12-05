import { lazy, Suspense } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useCrm } from "@/lib/crm";
import { FUNCTION_TABS, navRoleFromAccess, visibleFunctionTabs, type FunctionTabId } from "@/lib/nav-config";

// Cada pestaña se descarga al abrirla: entrar en Masivos no trae la Bóveda, los enlaces ni la promoción del perfil.
const AutoFollowPage = lazy(() => import("@/features/auto-follow-page").then((m) => ({ default: m.AutoFollowPage })));
const ProfilePromotionsPage = lazy(() => import("@/features/profile-promotions-page").then((m) => ({ default: m.ProfilePromotionsPage })));
const TrialLinksPage = lazy(() => import("@/features/trial-links-page").then((m) => ({ default: m.TrialLinksPage })));
const ListsPage = lazy(() => import("@/features/growth-pages").then((m) => ({ default: m.ListsPage })));
const ScriptsPage = lazy(() => import("@/features/growth-pages").then((m) => ({ default: m.ScriptsPage })));
const MassMessagesPage = lazy(() => import("@/features/mass-messages-page").then((m) => ({ default: m.MassMessagesPage })));
const VaultProPage = lazy(() => import("@/features/vault-pro/vault-pro-page").then((m) => ({ default: m.VaultProPage })));

export function SmartFunctionsPage({ tab }: { tab: FunctionTabId }) {
  const navigate = useNavigate();
  const teamAccess = useCrm((s) => s.teamAccess);
  const allowed = visibleFunctionTabs(navRoleFromAccess(teamAccess), teamAccess);
  const current = allowed.includes(tab) ? tab : allowed[0];

  if (!current) {
    return (
      <div className="p-6">
        <h1 className="font-display text-2xl font-semibold">Mensajes inteligentes</h1>
        <p className="mt-2 text-sm text-muted">No tienes acceso a estas funciones.</p>
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4 md:px-6 md:pt-6">
        <div>
          <h1 className="font-display text-2xl font-semibold">Mensajes inteligentes</h1>
          <p className="text-sm text-muted">Masivos, listas, bóveda, guiones y enlaces en una sola sección.</p>
        </div>
        <div className="flex max-w-full gap-1 overflow-auto rounded-[12px] bg-raised p-1">
          {FUNCTION_TABS.filter((item) => allowed.includes(item.id)).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => void navigate({ to: "/funciones", search: { tab: item.id }, replace: true })}
              className={`shrink-0 rounded-[9px] px-3 py-2 font-display text-[13.5px] font-semibold ${current === item.id ? "bg-white text-fg shadow-[0_2px_8px_rgba(15,23,42,0.12)]" : "text-muted"}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <Suspense fallback={<p className="px-4 py-6 text-sm text-muted md:px-6">Cargando…</p>}>
        <FunctionBody tab={current} />
      </Suspense>
    </div>
  );
}

function FunctionBody({ tab }: { tab: FunctionTabId }) {
  switch (tab) {
    case "masivos":
      return <MassMessagesPage />;
    case "listas":
      return <ListsPage />;
    case "auto-seguir":
      return <AutoFollowPage />;
    case "vault":
      return <VaultProPage />;
    case "guiones":
      return <ScriptsPage />;
    case "promocion":
      return <ProfilePromotionsPage />;
    case "prueba":
      return <TrialLinksPage kind="trial" />;
    case "enlaces":
      return <TrialLinksPage kind="campaign" />;
    default: {
      const exhaustive: never = tab;
      return exhaustive;
    }
  }
}
