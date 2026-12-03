import {
  agencyReport,
  agencySyncedKindGross,
  changeRatio,
  type AgencyEarningsRead,
  type MetricEarning,
  type MetricFan,
  type MetricPeriod,
  type MetricTx,
} from "./creator-metrics.ts";
import { formatCents, pct } from "./format.ts";

export const SIN_DATOS = "Sin datos";

export const SCREEN_IDS = ["resumen", "creadoras", "chatters", "fans", "campanas", "masivos", "mensajes"] as const;
export type ScreenId = (typeof SCREEN_IDS)[number];

export const DASHBOARD_ROLES = ["owner", "chatter"] as const;
export type DashboardAudience = (typeof DASHBOARD_ROLES)[number];

export const PERIODS: Array<{ id: MetricPeriod; label: string }> = [
  { id: "day", label: "Hoy" },
  { id: "week", label: "7 días" },
  { id: "month", label: "Mes" },
];

export type WidgetDef = {
  id: string;
  screen: ScreenId;
  label: string;
  revenue: boolean;
  defaultVisible: boolean;
  defaultOrder: number;
  defaultRoles: DashboardAudience[];
};

export type WidgetPlacement = {
  id: string;
  visible: boolean;
  order: number;
  roles: DashboardAudience[];
};

export type DashboardConfig = {
  version: 1;
  widgets: WidgetPlacement[];
};

export const WIDGETS: WidgetDef[] = [
  { id: "ingresos", screen: "resumen", label: "Facturación total", revenue: true, defaultVisible: true, defaultOrder: 10, defaultRoles: ["owner"] },
  { id: "suscripciones", screen: "resumen", label: "Suscripciones", revenue: true, defaultVisible: true, defaultOrder: 20, defaultRoles: ["owner"] },
  { id: "ppv", screen: "resumen", label: "Mensajes y PPV", revenue: true, defaultVisible: true, defaultOrder: 30, defaultRoles: ["owner"] },
  { id: "tips", screen: "resumen", label: "Propinas", revenue: true, defaultVisible: true, defaultOrder: 40, defaultRoles: ["owner"] },
  { id: "posts", screen: "resumen", label: "Posts", revenue: true, defaultVisible: true, defaultOrder: 42, defaultRoles: ["owner"] },
  { id: "referidos", screen: "resumen", label: "Referidos", revenue: true, defaultVisible: true, defaultOrder: 44, defaultRoles: ["owner"] },
  { id: "directos", screen: "resumen", label: "Directos", revenue: true, defaultVisible: true, defaultOrder: 46, defaultRoles: ["owner"] },
  { id: "mensajes", screen: "resumen", label: "Mensajes enviados", revenue: false, defaultVisible: true, defaultOrder: 50, defaultRoles: ["owner", "chatter"] },
  { id: "fans-activos", screen: "resumen", label: "Fans activos", revenue: false, defaultVisible: true, defaultOrder: 60, defaultRoles: ["owner", "chatter"] },
  { id: "nuevos-subs", screen: "resumen", label: "Suscriptores nuevos", revenue: false, defaultVisible: true, defaultOrder: 62, defaultRoles: ["owner"] },
  { id: "compras", screen: "resumen", label: "Compras", revenue: false, defaultVisible: true, defaultOrder: 64, defaultRoles: ["owner"] },
  { id: "fans-online", screen: "resumen", label: "Fans online", revenue: false, defaultVisible: true, defaultOrder: 66, defaultRoles: ["owner"] },
  { id: "tendencia", screen: "resumen", label: "Ingresos", revenue: true, defaultVisible: true, defaultOrder: 70, defaultRoles: ["owner"] },
  { id: "canales", screen: "resumen", label: "Ingresos por canal", revenue: true, defaultVisible: true, defaultOrder: 72, defaultRoles: ["owner"] },
  { id: "reparto", screen: "resumen", label: "Reparto de ingresos", revenue: true, defaultVisible: true, defaultOrder: 74, defaultRoles: ["owner"] },
  { id: "mejor-dia", screen: "resumen", label: "Mejor día", revenue: true, defaultVisible: true, defaultOrder: 76, defaultRoles: ["owner"] },
  { id: "mejor-hora", screen: "resumen", label: "Mejor hora", revenue: true, defaultVisible: true, defaultOrder: 77, defaultRoles: ["owner"] },
  { id: "clv", screen: "resumen", label: "Valor medio por suscriptor (CLV)", revenue: true, defaultVisible: true, defaultOrder: 78, defaultRoles: ["owner"] },
  { id: "top-fans", screen: "resumen", label: "Top fans", revenue: true, defaultVisible: true, defaultOrder: 79, defaultRoles: ["owner"] },
  { id: "heatmap", screen: "resumen", label: "Mapa de calor", revenue: true, defaultVisible: true, defaultOrder: 80, defaultRoles: ["owner"] },
  { id: "of-estadisticas", screen: "resumen", label: "Estadísticas de OnlyFans", revenue: true, defaultVisible: true, defaultOrder: 75, defaultRoles: ["owner"] },
  { id: "ppv-conversion", screen: "resumen", label: "Conversión de PPV", revenue: true, defaultVisible: true, defaultOrder: 82, defaultRoles: ["owner"] },
  { id: "alertas", screen: "resumen", label: "Alertas", revenue: false, defaultVisible: true, defaultOrder: 90, defaultRoles: ["owner", "chatter"] },
  { id: "informe-creadora", screen: "creadoras", label: "Informe por creadora", revenue: true, defaultVisible: true, defaultOrder: 5, defaultRoles: ["owner"] },
  { id: "creadoras-cuentas", screen: "creadoras", label: "Tarjetas", revenue: true, defaultVisible: true, defaultOrder: 10, defaultRoles: ["owner"] },
  { id: "creadoras-ingresos", screen: "creadoras", label: "Tabla por creadora", revenue: true, defaultVisible: true, defaultOrder: 20, defaultRoles: ["owner"] },
  { id: "comparativa", screen: "creadoras", label: "Comparativa detallada", revenue: true, defaultVisible: true, defaultOrder: 30, defaultRoles: ["owner"] },
  { id: "comparativa-facturacion", screen: "creadoras", label: "Comparativa de facturación", revenue: true, defaultVisible: true, defaultOrder: 15, defaultRoles: ["owner"] },
  { id: "rendimiento", screen: "creadoras", label: "Detalle de una creadora (canales, reparto y mapa de calor)", revenue: true, defaultVisible: true, defaultOrder: 40, defaultRoles: ["owner"] },
  { id: "chatters-ventas", screen: "chatters", label: "Ranking de chatters", revenue: false, defaultVisible: true, defaultOrder: 10, defaultRoles: ["owner", "chatter"] },
  { id: "chatters-respuesta", screen: "chatters", label: "Ingresos por chatter", revenue: false, defaultVisible: true, defaultOrder: 20, defaultRoles: ["owner", "chatter"] },
  { id: "chatters-turnos", screen: "chatters", label: "Turnos ahora", revenue: false, defaultVisible: true, defaultOrder: 30, defaultRoles: ["owner"] },
  { id: "chatters-leaderboard", screen: "chatters", label: "Leaderboard", revenue: false, defaultVisible: true, defaultOrder: 5, defaultRoles: ["owner", "chatter"] },
  { id: "chatters-por-turno", screen: "chatters", label: "Ranking por turno", revenue: false, defaultVisible: true, defaultOrder: 15, defaultRoles: ["owner"] },
  { id: "chatters-sin-contestar", screen: "chatters", label: "Tiempo de respuesta y chats sin contestar", revenue: false, defaultVisible: true, defaultOrder: 40, defaultRoles: ["owner", "chatter"] },
  { id: "nuevos-bienvenida", screen: "fans", label: "Respuesta al mensaje de bienvenida", revenue: false, defaultVisible: true, defaultOrder: 110, defaultRoles: ["owner", "chatter"] },
  { id: "nuevos-compra", screen: "fans", label: "Compraron / no compraron", revenue: false, defaultVisible: true, defaultOrder: 120, defaultRoles: ["owner", "chatter"] },
  { id: "nuevos-duracion", screen: "fans", label: "Duración de la suscripción", revenue: false, defaultVisible: true, defaultOrder: 130, defaultRoles: ["owner", "chatter"] },
  { id: "nuevos-segmentos", screen: "fans", label: "Conversión a cada segmento", revenue: false, defaultVisible: true, defaultOrder: 140, defaultRoles: ["owner", "chatter"] },
  { id: "nuevos-flujo", screen: "fans", label: "Altas, bajas y renovaciones", revenue: false, defaultVisible: true, defaultOrder: 105, defaultRoles: ["owner", "chatter"] },
  { id: "fans-segmentos", screen: "fans", label: "Segmentos", revenue: false, defaultVisible: true, defaultOrder: 10, defaultRoles: ["owner", "chatter"] },
  { id: "fans-ltv", screen: "fans", label: "Lista de fans", revenue: false, defaultVisible: true, defaultOrder: 20, defaultRoles: ["owner", "chatter"] },
  { id: "fans-segmentos-ingresos", screen: "fans", label: "Ingresos por segmento", revenue: true, defaultVisible: true, defaultOrder: 15, defaultRoles: ["owner"] },
  { id: "campanas-estado", screen: "campanas", label: "Estado", revenue: false, defaultVisible: true, defaultOrder: 10, defaultRoles: ["owner", "chatter"] },
  { id: "campanas-resultado", screen: "campanas", label: "Resultado", revenue: true, defaultVisible: true, defaultOrder: 20, defaultRoles: ["owner"] },
];

const WIDGET_BY_ID = new Map(WIDGETS.map((widget) => [widget.id, widget]));

export type CardId = "ingresos" | "suscripciones" | "ppv" | "tips" | "mensajes" | "fans-activos";

export type Figure = { value: string; hint: string };

export type SummaryRead = {
  creatorId: string;
  earningsSyncedAt: string | null;
  fansSyncedAt: string | null;
  earnings: MetricEarning[] | null;
  transactions: MetricTx[] | null;
  fans: MetricFan[];
  archived?: boolean;
  paused?: boolean;
  waiting?: boolean;
  lastStatus?: string | null;
  unavailable?: boolean;
};

export type SummaryAlert = { kind: string; text: string };

export type SummarySeriesPoint = { label: string; grossCents: number };

export type SummaryFigures = {
  cards: Record<CardId, Figure>;
  tendencia: SummarySeriesPoint[] | null;
  alertas: SummaryAlert[] | null;
};

export type DashboardAccess = {
  role: "owner" | "member";
  perms: string[];
  creatorIds: string[];
};

/** Enlaces guardados de antes de reorganizar Informes. */
const LEGACY_SCREENS: Record<string, ScreenId> = {
  rendimiento: "creadoras",
  nuevos: "fans",
  segmentos: "fans",
  informes: "creadoras",
  "informes-creadoras": "creadoras",
  "informes-equipo": "chatters",
  "informes-fans": "fans",
  "informes-conversaciones": "mensajes",
  "informes-mensajes": "mensajes",
  "informes-masivos": "masivos",
};

export function isScreenId(value: string): value is ScreenId {
  return (SCREEN_IDS as readonly string[]).includes(value);
}

export function parseScreen(value: string): ScreenId {
  const id = value.replace(/^#/, "").trim();
  const base = id.split(/[:/]/)[0] ?? id;
  return isScreenId(base) ? base : LEGACY_SCREENS[id] ?? LEGACY_SCREENS[base] ?? "resumen";
}

/** Id de un masivo en #masivos:<id> o #masivos/<id>, para abrir el informe ya desplegado. */
export function parseScreenFocus(value: string): string | null {
  const id = value.replace(/^#/, "").trim();
  const parts = id.split(/[:/]/);
  if (parts[0] === "masivos" && parts[1] && /^[0-9a-f-]{8,}$/i.test(parts[1])) return parts[1].toLowerCase();
  return null;
}

export function screenLabel(screen: ScreenId): string {
  switch (screen) {
    case "resumen":
      return "Resumen";
    case "creadoras":
      return "Creadoras";
    case "chatters":
      return "Chatters";
    case "fans":
      return "Fans";
    case "campanas":
      return "Campañas";
    case "mensajes":
      return "Message dashboard";
    case "masivos":
      return "Masivos";
    default: {
      const exhaustive: never = screen;
      return exhaustive;
    }
  }
}

export function screenBlurb(screen: ScreenId): string {
  switch (screen) {
    case "resumen":
      return "Cifras del rango elegido con lo leído de OnlyFans hasta el último corte.";
    case "creadoras":
      return "Una fila por creadora con columnas a elegir, informe, comparativa y detalle de canales, reparto y mapa de calor.";
    case "chatters":
      return "Ventas y ranking: ventas atribuidas, PPV, conversión, respuesta y turnos.";
    case "fans":
      return "Suscriptores nuevos, altas y bajas, y segmentos: Whale, Top spender, Spender, Low spender y New.";
    case "campanas":
      return "Estado de las campañas guardadas. Esta fase aún no pinta el resultado.";
    case "mensajes":
      return "Todas las conversaciones: quién envía cada mensaje, a quién y cuánto tarda en responder.";
    case "masivos":
      return "Tus masivos y automáticos, con envíos a mano. Cancelar o duplicar sin dar rodeos.";
    default: {
      const exhaustive: never = screen;
      return exhaustive;
    }
  }
}

/**
 * Público del dashboard. La dueña y quien tenga «estadisticas» (Admin, Supervisor, Analyst) ven
 * la vista de agencia con el dinero. El resto, la de chatter con sus propios números.
 * Acepta el rol suelto por compatibilidad: sin permisos, un miembro es chatter.
 */
export function audienceOf(access: "owner" | "member" | { role: "owner" | "member"; perms?: readonly string[] }): DashboardAudience {
  if (typeof access === "string") return access === "owner" ? "owner" : "chatter";
  if (access.role === "owner") return "owner";
  return access.perms?.includes("estadisticas") ? "owner" : "chatter";
}

function seesEveryCreator(access: { role: "owner" | "member"; perms?: readonly string[] }): boolean {
  return access.role === "owner" || (access.perms?.includes("todas") ?? false);
}

export function screensFor(access: { role: "owner" | "member"; perms: string[] } | null): ScreenId[] {
  if (!access) return [];
  // Dueña, Admin y Supervisor (permiso «estadisticas»): todo, con el dinero de la agencia.
  if (access.role === "owner" || audienceOf(access) === "owner") return [...SCREEN_IDS];
  // Chatter: sus números, fans de sus creadoras y, con el permiso de analítica, sus propios mensajes. Sin dinero ajeno.
  const screens: ScreenId[] = ["resumen", "chatters", "fans"];
  if (access.perms.includes("campanas")) screens.push("campanas", "masivos");
  if (access.perms.includes("analitica")) screens.push("mensajes");
  return screens;
}

export function widgetDef(id: string): WidgetDef | null {
  return WIDGET_BY_ID.get(id) ?? null;
}

export function defaultDashboardConfig(): DashboardConfig {
  return normalizeDashboardConfig({ version: 1, widgets: [] });
}

export function normalizeDashboardConfig(raw: unknown): DashboardConfig {
  const incoming = new Map<string, WidgetPlacement>();
  const record = asRecord(raw);
  const list = record && Array.isArray(record.widgets) ? record.widgets : [];
  for (const item of list) {
    const row = asRecord(item);
    if (!row || typeof row.id !== "string") continue;
    const def = WIDGET_BY_ID.get(row.id);
    if (!def) continue;
    incoming.set(def.id, {
      id: def.id,
      visible: row.visible !== false,
      order: typeof row.order === "number" && Number.isFinite(row.order) ? row.order : def.defaultOrder,
      roles: readRoles(row.roles, def),
    });
  }
  const widgets = WIDGETS.map((def) => incoming.get(def.id) ?? defaultPlacement(def));
  return { version: 1, widgets: denseOrders(widgets) };
}

export function sameDashboardConfig(left: unknown, right: unknown): boolean {
  return JSON.stringify(normalizeDashboardConfig(left)) === JSON.stringify(normalizeDashboardConfig(right));
}

export function widgetsFor(config: unknown, screen: ScreenId, audience: DashboardAudience): WidgetPlacement[] {
  return normalizeDashboardConfig(config).widgets.filter((widget) => {
    const def = WIDGET_BY_ID.get(widget.id);
    if (!def || def.screen !== screen || !widget.visible) return false;
    if (def.revenue && audience !== "owner") return false;
    return widget.roles.includes(audience);
  });
}

export function setWidgetVisible(config: unknown, id: string, visible: boolean): DashboardConfig {
  const next = normalizeDashboardConfig(config);
  return normalizeDashboardConfig({
    version: 1,
    widgets: next.widgets.map((widget) => (widget.id === id ? { ...widget, visible } : widget)),
  });
}

export function setWidgetRoles(config: unknown, id: string, roles: DashboardAudience[]): DashboardConfig {
  const next = normalizeDashboardConfig(config);
  return normalizeDashboardConfig({
    version: 1,
    widgets: next.widgets.map((widget) => (widget.id === id ? { ...widget, roles } : widget)),
  });
}

export function moveWidget(config: unknown, id: string, direction: -1 | 1): DashboardConfig {
  const next = normalizeDashboardConfig(config);
  const def = WIDGET_BY_ID.get(id);
  if (!def) return next;
  const siblings = next.widgets.filter((widget) => WIDGET_BY_ID.get(widget.id)?.screen === def.screen);
  const index = siblings.findIndex((widget) => widget.id === id);
  const current = siblings[index];
  const swap = siblings[index + direction];
  if (!current || !swap) return next;
  return normalizeDashboardConfig({
    version: 1,
    widgets: next.widgets.map((widget) => {
      if (widget.id === current.id) return { ...widget, order: swap.order };
      if (widget.id === swap.id) return { ...widget, order: current.order };
      return widget;
    }),
  });
}

export function visibleCreators<T extends { id: string }>(
  access: { role: "owner" | "member"; creatorIds: string[]; perms?: readonly string[] } | null,
  creators: T[],
): T[] {
  if (!access) return [];
  if (seesEveryCreator(access)) return creators;
  const allowed = new Set(access.creatorIds);
  return creators.filter((creator) => allowed.has(creator.id));
}

export function scopedCreators<T extends { id: string }>(
  access: { role: "owner" | "member"; creatorIds: string[]; perms?: readonly string[] } | null,
  creators: T[],
  selectedId: string,
): T[] {
  const visible = visibleCreators(access, creators);
  if (selectedId === "all" || !visible.some((creator) => creator.id === selectedId)) return visible;
  return visible.filter((creator) => creator.id === selectedId);
}

export function selectionValue(visibleIds: string[], selectedId: string): string {
  if (selectedId !== "all" && visibleIds.includes(selectedId)) return selectedId;
  return "all";
}

export function alertLabelsFor(
  creators: Array<{ id: string; name: string }>,
  sessions: Array<{ creatorId: string; label: string }>,
): string[] {
  const ids = new Set(creators.map((creator) => creator.id));
  const labels = new Set<string>();
  for (const creator of creators) {
    if (creator.name.trim()) labels.add(creator.name);
  }
  for (const session of sessions) {
    if (ids.has(session.creatorId) && session.label.trim()) labels.add(session.label);
  }
  return [...labels];
}

/**
 * Alcance de las lecturas. El navegador puede pedir "chat", pero solo la dueña
 * lo recibe. Un chatter se queda en las cuentas asignadas.
 */
export function readsScopeFor(
  access: { role: "owner" | "member" } | null,
  requested: "dashboard" | "chat" | undefined,
): "dashboard" | "chat" {
  if (access?.role !== "owner") return "dashboard";
  return requested === "chat" ? "chat" : "dashboard";
}

/** Ids que devuelve listCreatorReadViews. Un chatter que pide "chat" no sale de sus cuentas. */
export function creatorIdsForReads(
  access: { role: "owner" | "member"; creatorIds: string[]; perms?: readonly string[] } | null,
  accounts: Array<{ creatorId: string | null }>,
  requested: "dashboard" | "chat" | undefined,
): string[] {
  if (readsScopeFor(access, requested) === "chat") {
    return [...new Set(accounts.flatMap((account) => (account.creatorId ? [account.creatorId] : [])))];
  }
  return dashboardCreatorIds(access, accounts);
}

/** El dashboard y un chatter recortan por cuenta asignada. */
export function dashboardCreatorIds(
  access: { role: "owner" | "member"; creatorIds: string[]; perms?: readonly string[] } | null,
  accounts: Array<{ creatorId: string | null }>,
): string[] {
  if (!access) return [];
  const ids = accounts.flatMap((account) => (account.creatorId ? [account.creatorId] : []));
  if (seesEveryCreator(access)) return [...new Set(ids)];
  const allowed = new Set(access.creatorIds);
  return [...new Set(ids.filter((id) => allowed.has(id)))];
}

export function alertsInScope<T extends { text: string }>(alerts: T[] | null, labels: string[]): T[] | null {
  if (alerts == null) return null;
  const prefixes = labels.filter((label) => label.trim()).map((label) => `${label}:`);
  if (prefixes.length === 0) return [];
  return alerts.filter((alert) => prefixes.some((prefix) => alert.text.startsWith(prefix)));
}

export function buildSummary(input: {
  role: "owner" | "member";
  period: MetricPeriod;
  now: Date;
  reads: SummaryRead[];
  alerts: SummaryAlert[] | null;
  alertLabels: string[];
}): SummaryFigures {
  const owner = input.role === "owner";
  const syncedFans = input.reads.filter((read) => read.fansSyncedAt);
  const fansSynced = syncedFans.length > 0;
  const agencyReads: AgencyEarningsRead[] = owner
    ? input.reads.map((read) => ({
        transactions: read.transactions,
        earnings: read.earnings,
        earningsSyncedAt: read.earningsSyncedAt,
        archived: read.archived,
        paused: read.paused,
        waiting: read.waiting,
        lastStatus: read.lastStatus,
        unavailable: read.unavailable,
      }))
    : [];
  const report = agencyReport({
    now: input.now,
    period: input.period,
    reads: agencyReads,
    fans: syncedFans.flatMap((read) => read.fans),
    fansSynced,
  });
  const kind = (name: string) =>
    owner
      ? agencySyncedKindGross({
          now: input.now,
          period: input.period,
          kind: name,
          reads: agencyReads,
        })
      : null;
  const ratio = owner ? changeRatio(report.grossCents, report.previousGrossCents) : null;
  return {
    cards: {
      ingresos: moneyFigure(owner ? report.grossCents : null, incomeHint(owner && report.partial, ratio)),
      suscripciones: moneyFigure(kind("subscription"), ""),
      ppv: moneyFigure(kind("message"), ""),
      tips: moneyFigure(kind("tip"), ""),
      mensajes: { value: SIN_DATOS, hint: "" },
      "fans-activos": {
        value: report.activeFans == null ? SIN_DATOS : String(report.activeFans),
        hint: "",
      },
    },
    tendencia: owner && report.series.length > 0 ? report.series.map((point) => ({ label: point.label, grossCents: point.grossCents })) : null,
    alertas: alertsInScope(input.alerts, input.alertLabels),
  };
}

export function cardOf(figures: SummaryFigures, id: CardId): Figure {
  switch (id) {
    case "ingresos":
    case "suscripciones":
    case "ppv":
    case "tips":
    case "mensajes":
    case "fans-activos":
      return figures.cards[id];
    default: {
      const exhaustive: never = id;
      return exhaustive;
    }
  }
}

export function isCardId(id: string): id is CardId {
  switch (id) {
    case "ingresos":
    case "suscripciones":
    case "ppv":
    case "tips":
    case "mensajes":
    case "fans-activos":
      return true;
    default:
      return false;
  }
}

function incomeHint(partial: boolean, ratio: number | null): string {
  const parts: string[] = [];
  if (partial) parts.push("Parcial");
  if (ratio != null) parts.push(`Variación ${pct(ratio)}`);
  return parts.join(". ");
}

function moneyFigure(cents: number | null, hint: string): Figure {

  if (cents == null) return { value: SIN_DATOS, hint: "" };
  return { value: formatCents(cents), hint };
}

function defaultPlacement(def: WidgetDef): WidgetPlacement {
  return {
    id: def.id,
    visible: def.defaultVisible,
    order: def.defaultOrder,
    roles: readRoles(def.defaultRoles, def),
  };
}

function readRoles(value: unknown, def: WidgetDef): DashboardAudience[] {
  if (def.revenue) return ["owner"];
  const picked = Array.isArray(value) ? DASHBOARD_ROLES.filter((role) => value.includes(role)) : [];
  if (picked.length > 0) return [...picked];
  return [...def.defaultRoles];
}

function denseOrders(widgets: WidgetPlacement[]): WidgetPlacement[] {
  const next: WidgetPlacement[] = [];
  for (const screen of SCREEN_IDS) {
    const list = widgets
      .filter((widget) => WIDGET_BY_ID.get(widget.id)?.screen === screen)
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    list.forEach((widget, index) => next.push({ ...widget, order: (index + 1) * 10 }));
  }
  return next;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
