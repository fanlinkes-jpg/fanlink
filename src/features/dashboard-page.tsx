import { useEffect, useState } from "react";
import { canSeeAgencyEarnings, hasPerm } from "@/lib/access-policy";
import { ShiftBoard } from "@/features/shift-board";
import { Link, useNavigate } from "@tanstack/react-router";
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
import { MessageDashboard } from "@/features/message-dashboard";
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

export function DashboardPage() {
  const teamAccess = useCrm((s) => s.teamAccess);
  const dashboardConfig = useCrm((s) => s.dashboardConfig);
  const setDashboardConfig = useCrm((s) => s.setDashboardConfig);
  const setCreator = useCrm((s) => s.setCreator);
  const navigate = useNavigate();
  const [zone, setZone] = useState<DashboardZone>(() => dashboardZone(window.location.hash));
  const [filters, setFilters] = useState<InsightFilters>(() => defaultFilters());
  const insights = useDashboardInsights(filters, Boolean(teamAccess));

  useEffect(() => {
    const onHash = () => setZone(dashboardZone(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (!teamAccess) return null;

  const config = normalizeDashboardConfig(dashboardConfig);
  // Admin y Supervisor (permiso «estadisticas») ven la vista de agencia, como la dueña.
  const audience = audienceOf(teamAccess);
  const agency = canSeeAgencyEarnings(teamAccess);
  const allowed = screensFor(teamAccess);
  const current = allowed.includes(zone.screen) ? zone.screen : "resumen";
  const view = insights.view;
  const selected = filters.creatorId;

  function open(next: ScreenId) {
    window.location.hash = next;
    setZone({ kind: "metricas", screen: next });
  }

  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <nav aria-label="Informes" className="flex gap-1 overflow-auto border-b border-line bg-surface p-2 md:w-52 md:shrink-0 md:flex-col md:border-r md:border-b-0 md:p-3">
        <p className="hidden px-2 pb-2 font-display text-sm font-semibold md:block">Informes</p>
        {allowed.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => open(id)}
            aria-current={current === id ? "page" : undefined}
            className={`rounded-xl px-3 py-2 text-left text-[15px] ${current === id ? "bg-raised font-medium text-fg" : "text-muted hover:bg-raised/70 hover:text-fg"}`}
          >
            {screenLabel(id)}
          </button>
        ))}
      </nav>
      <div className="min-w-0 flex-1">
        <div className="relative">
          {current === "mensajes" ? null : (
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
              <MessageDashboard />
            </>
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
      return null;
    default: {
      const exhaustive: never = screen;
      return exhaustive;
    }
  }
}
