import { lazy, Suspense, useMemo, useState } from "react";
import { canSeeAgencyEarnings, hasPerm } from "@/lib/access-policy";
import { ShiftBoard } from "@/features/shift-board";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { NotificationBell } from "@/features/notification-bell";
import { useCrm } from "@/lib/crm";
import {
  audienceOf,
  normalizeDashboardConfig,
  screenBlurb,
  screenLabel,
  screensFor,
  widgetDef,
  widgetsFor,
  type DashboardAudience,
  type ScreenId,
  SIN_DATOS,
} from "@/lib/dashboard-config";
import { rememberOpenThread } from "@/lib/open-thread";
import {
  ChattersScreen,
  CreadorasScreen,
  defaultFilters,
  InsightsHeader,
  NuevosScreen,
  ResumenScreen,
  ScreenTitle,
  SegmentosScreen,
  useDashboardInsights,
  type InsightFilters,
} from "@/features/dashboard-insights";
import { dashboardZone, type DashboardZone } from "@/lib/nav-config";

// Mensajes y Masivos son apartados secundarios del dashboard: se descargan al abrirlos (el editor de masivos pesa).
const MessageDashboard = lazy(() => import("@/features/message-dashboard").then((m) => ({ default: m.MessageDashboard })));
const MassReportScreen = lazy(() => import("@/features/mass-report").then((m) => ({ default: m.MassReportScreen })));

function ScreenLoading() {
  return <p className="text-sm text-muted">Cargando…</p>;
}

export function DashboardPage() {
  const teamAccess = useCrm((s) => s.teamAccess);
  const dashboardConfig = useCrm((s) => s.dashboardConfig);
  const setDashboardConfig = useCrm((s) => s.setDashboardConfig);
  const setCreator = useCrm((s) => s.setCreator);
  const navigate = useNavigate();
  // El apartado sale del hash del router: los enlaces del menú lateral navegan con pushState,
  // que no dispara `hashchange`, y la pantalla no cambiaba aunque la URL sí.
  const routerHash = useRouterState({ select: (s) => s.location.hash });
  const zone: DashboardZone = useMemo(() => dashboardZone(routerHash ? `#${routerHash.replace(/^#/, "")}` : ""), [routerHash]);
  const [filters, setFilters] = useState<InsightFilters>(() => defaultFilters());
  const insights = useDashboardInsights(filters, Boolean(teamAccess));

  if (!teamAccess) return null;

  const config = normalizeDashboardConfig(dashboardConfig);
  // Admin y Supervisor (permiso «estadisticas») ven la vista de agencia, como la dueña.
  const audience = audienceOf(teamAccess);
  const agency = canSeeAgencyEarnings(teamAccess);
  const allowed = screensFor(teamAccess);
  const current = allowed.includes(zone.screen) ? zone.screen : "resumen";
  const view = insights.view;
  const selected = filters.creatorId;

  return (
    <div className="min-h-full min-w-0">
      <div className="relative">
        {current === "mensajes" || current === "masivos" ? null : (
          <InsightsHeader name={teamAccess.displayName} filters={filters} onChange={setFilters} view={view} loading={insights.loading} agency={agency} />
        )}
        {selected !== "all" ? (
          <div className="absolute top-3 right-4">
            <NotificationBell
              creatorId={selected}
              creatorName={view?.creators.find((creator) => creator.id === selected)?.name ?? null}
              onOpenThread={(target) => {
                setCreator(target.creatorId);
                rememberOpenThread(target);
                void navigate({ to: "/mensajes" });
              }}
            />
          </div>
        ) : null}
      </div>
      <div className="space-y-4 p-4 md:p-6" data-testid="dashboard-body" data-audience={audience}>
        {!agency && teamAccess.creatorIds.length === 0 && !teamAccess.perms.includes("todas") ? (
          <p className="text-sm text-muted">No tienes cuentas asignadas. La dueña las asigna en Personal.</p>
        ) : null}
        {teamAccess && !hasPerm(teamAccess, "equipo") && current === "resumen" ? <ShiftBoard compact /> : null}
        {insights.error ? <p className="text-sm text-[#8a5a12]">{insights.error}</p> : null}
        {current === "mensajes" ? (
          <>
            <ScreenTitle title={screenLabel(current)} blurb={screenBlurb(current)} />
            <Suspense fallback={<ScreenLoading />}>
              <MessageDashboard />
            </Suspense>
          </>
        ) : current === "masivos" ? (
          <Suspense fallback={<ScreenLoading />}>
            <MassReportScreen focusId={zone.focus} />
          </Suspense>
        ) : current === "campanas" ? (
          <Upcoming screen={current} config={config} audience={audience} />
        ) : (
          <>
            <ScreenTitle title={screenLabel(current)} blurb={screenBlurb(current)} />
            {!view ? (
              <p className="text-sm text-muted">{insights.loading ? "Cargando…" : SIN_DATOS}</p>
            ) : current === "resumen" ? (
              <ResumenScreen view={view} config={config} audience={audience} filters={filters} onFilters={setFilters} />
            ) : current === "creadoras" ? (
              <CreadorasScreen view={view} config={config} audience={audience} filters={filters} />
            ) : current === "chatters" ? (
              <ChattersScreen view={view} config={config} audience={audience} />
            ) : (
              <div className="space-y-6" data-testid="fans-screen">
                <NuevosScreen view={view} config={config} audience={audience} />
                <SegmentosScreen view={view} config={config} audience={audience} />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Upcoming({
  screen,
  config,
  audience,
}: {
  screen: ScreenId;
  config: ReturnType<typeof normalizeDashboardConfig>;
  audience: DashboardAudience;
}) {
  const widgets = widgetsFor(config, screen, audience);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">{screenLabel(screen)}</h1>
        <p className="text-sm text-muted">{screenBlurb(screen)}</p>
      </div>
      <ExistingLink screen={screen} />
      {widgets.length === 0 ? (
        <p className="text-sm text-muted">{SIN_DATOS}</p>
      ) : (
        <ul className="space-y-2">
          {widgets.map((widget) => (
            <li key={widget.id} className="rounded-lg border border-line bg-surface px-4 py-3 text-sm">
              <span className="text-muted">{widgetDef(widget.id)?.label ?? widget.id}</span>
              <span className="mt-1 block font-medium">{SIN_DATOS}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ExistingLink({ screen }: { screen: ScreenId }) {
  switch (screen) {
    case "campanas":
      return <Link to="/funciones" search={{ tab: "masivos" }} className="text-sm font-medium text-primary">Abrir campañas</Link>;
    case "resumen":
    case "creadoras":
    case "chatters":
    case "fans":
    case "mensajes":
    case "masivos":
      return null;
    default: {
      const exhaustive: never = screen;
      return exhaustive;
    }
  }
}
