/**
 * Informe por creadora con métricas elegibles, como el modal «Creator report metrics» de Infloww.
 * Cada métrica dice de dónde sale. Si OnlyFans no da el dato, el valor es null («Sin datos»).
 * Los importes de OnlyFans (Estado de cuenta) mandan sobre cualquier cálculo cuando cubren el rango exacto.
 */
import {
  churnKeys,
  exactMoneyFor,
  newSubKeys,
  ofStatsOf,
  rangeBounds,
  responseOf,
  salesOf,
  subscriberFlowOf,
  summaryOf,
  type Basis,
  type InsightData,
  type InsightQuery,
} from "./dashboard-insights.ts";
import type { ValueKind } from "./dashboard-format.ts";

export type ReportMetricId =
  | "totalSubs" | "subsNew" | "subsRecurring" | "tips" | "messages" | "engagementRatio" | "streams" | "posts" | "total"
  | "avgHourly" | "refunds" | "contribution" | "ofRanking" | "following" | "renewOn" | "renewOnPct" | "visitors"
  | "visitorsGuest" | "visitorsUser" | "newSubs" | "renewals" | "newSubLtv" | "newSubConversion" | "activeFans"
  | "expiredChange" | "spenders" | "avgPerSpender" | "avgPerTx" | "totalFans" | "avgPerFan" | "avgSubLength"
  | "replyTime" | "fansChatted" | "messagesSent" | "ppvsSent";

export type ReportGroupId = "ingresos" | "fans" | "chat";
export type ReportMetric = { id: ReportMetricId; label: string; short: string; group: ReportGroupId; kind: ValueKind | "percentRank" | "days"; defaultOn: boolean; source: string };
export const REPORT_GROUPS: { id: ReportGroupId; label: string }[] = [
  { id: "ingresos", label: "Ingresos" },
  { id: "fans", label: "Fans" },
  { id: "chat", label: "Chat" },
];

/** Mismo orden que Infloww. `defaultOn` = activada por defecto allí. */
export const REPORT_METRICS: readonly ReportMetric[] = [
  { id: "totalSubs", label: "Ganancias totales por suscripciones", short: "Suscripciones", group: "ingresos", kind: "money", defaultOn: true, source: "OnlyFans · Estado de cuenta (suscripciones)" },
  { id: "subsNew", label: "Ganancias por suscripciones nuevas", short: "Susc. nuevas", group: "ingresos", kind: "money", defaultOn: false, source: "OnlyFans · transacciones «Suscripción desde…»" },
  { id: "subsRecurring", label: "Ganancias por suscripciones recurrentes", short: "Susc. recurrentes", group: "ingresos", kind: "money", defaultOn: false, source: "OnlyFans · transacciones «Suscripción recurrente…»" },
  { id: "tips", label: "Propinas", short: "Propinas", group: "ingresos", kind: "money", defaultOn: true, source: "OnlyFans · Estado de cuenta (propinas)" },
  { id: "messages", label: "Mensajes", short: "Mensajes $", group: "ingresos", kind: "money", defaultOn: true, source: "OnlyFans · Estado de cuenta (mensajes)" },
  { id: "engagementRatio", label: "Ratio de ingresos por interacción", short: "Ratio interacción", group: "ingresos", kind: "ratio", defaultOn: true, source: "(Mensajes + propinas) ÷ total, con cifras de OnlyFans" },
  { id: "streams", label: "Directos", short: "Directos", group: "ingresos", kind: "money", defaultOn: false, source: "OnlyFans · Estado de cuenta (flujos)" },
  { id: "posts", label: "Posts", short: "Posts", group: "ingresos", kind: "money", defaultOn: false, source: "OnlyFans · Estado de cuenta (posts)" },
  { id: "total", label: "Ganancias totales", short: "Total", group: "ingresos", kind: "money", defaultOn: true, source: "OnlyFans · Estado de cuenta (total)" },
  { id: "avgHourly", label: "Media de ganancias por hora", short: "$/hora", group: "ingresos", kind: "money", defaultOn: false, source: "Total ÷ horas del rango" },
  { id: "refunds", label: "Reembolsos", short: "Reembolsos", group: "ingresos", kind: "money", defaultOn: false, source: "OnlyFans · contracargos (aún no se leen)" },
  { id: "contribution", label: "Contribución %", short: "Contribución", group: "ingresos", kind: "ratio", defaultOn: true, source: "Total de la creadora ÷ total de las creadoras elegidas" },
  { id: "ofRanking", label: "Ranking OF", short: "Ranking", group: "fans", kind: "percentRank", defaultOn: true, source: "OnlyFans · banner «TOP X %» (performerTop)" },
  { id: "following", label: "Siguiendo", short: "Siguiendo", group: "fans", kind: "number", defaultOn: false, source: "OnlyFans · perfil (aún no se lee)" },
  { id: "renewOn", label: "Fans con renovación activa", short: "Renovación on", group: "fans", kind: "number", defaultOn: true, source: "OnlyFans · lista de fans activos (renovación automática)" },
  { id: "renewOnPct", label: "% con renovación activa", short: "% renovación", group: "fans", kind: "ratio", defaultOn: false, source: "Fans con renovación ÷ fans activos" },
  { id: "visitors", label: "Visitantes de perfil", short: "Visitantes", group: "fans", kind: "number", defaultOn: true, source: "OnlyFans · Reach > Visitantes de perfil (total)" },
  { id: "visitorsGuest", label: "Visitantes invitados", short: "Invitados", group: "fans", kind: "number", defaultOn: false, source: "OnlyFans · Reach > Visitantes de perfil (invitados)" },
  { id: "visitorsUser", label: "Visitantes usuarios", short: "Usuarios", group: "fans", kind: "number", defaultOn: false, source: "OnlyFans · Reach > Visitantes de perfil (usuarios)" },
  { id: "newSubs", label: "Suscriptores nuevos", short: "Nuevos", group: "fans", kind: "number", defaultOn: true, source: "OnlyFans · lista de fans (fecha de alta) y avisos de suscripción" },
  { id: "renewals", label: "Renovaciones", short: "Renovaciones", group: "fans", kind: "number", defaultOn: true, source: "OnlyFans · avisos y transacciones de renovación" },
  { id: "newSubLtv", label: "LTV de suscriptores nuevos", short: "LTV nuevos", group: "fans", kind: "money", defaultOn: true, source: "Gasto en el rango de los fans nuevos ÷ fans nuevos" },
  { id: "newSubConversion", label: "Conversión a suscriptor nuevo", short: "Conversión", group: "fans", kind: "ratio", defaultOn: true, source: "Suscriptores nuevos ÷ visitantes de perfil" },
  { id: "activeFans", label: "Fans activos", short: "Activos", group: "fans", kind: "number", defaultOn: true, source: "OnlyFans · lista de fans activos" },
  { id: "expiredChange", label: "Fans caducados en el rango", short: "Caducados", group: "fans", kind: "number", defaultOn: false, source: "OnlyFans · fans caducados y avisos de baja" },
  { id: "spenders", label: "Fans que gastan", short: "Que gastan", group: "fans", kind: "number", defaultOn: true, source: "OnlyFans · transacciones con fan" },
  { id: "avgPerSpender", label: "Gasto medio por fan que gasta", short: "Media / que gasta", group: "fans", kind: "money", defaultOn: true, source: "Transacciones ÷ fans que gastan" },
  { id: "avgPerTx", label: "Gasto medio por transacción", short: "Media / tx", group: "fans", kind: "money", defaultOn: false, source: "Transacciones ÷ número de transacciones" },
  { id: "totalFans", label: "Total de fans", short: "Total fans", group: "fans", kind: "number", defaultOn: false, source: "OnlyFans · lista de fans (activos y caducados)" },
  { id: "avgPerFan", label: "Ganancia media por fan", short: "Media / fan", group: "fans", kind: "money", defaultOn: true, source: "Total ÷ fans activos" },
  { id: "avgSubLength", label: "Duración media de la suscripción", short: "Duración susc.", group: "fans", kind: "days", defaultOn: false, source: "OnlyFans · lista de fans (alta → fin o hoy)" },
  { id: "replyTime", label: "Tiempo de respuesta", short: "Respuesta", group: "chat", kind: "minutes", defaultOn: true, source: "Chats sincronizados" },
  { id: "fansChatted", label: "Fans con chat", short: "Con chat", group: "chat", kind: "number", defaultOn: true, source: "Chats sincronizados" },
  { id: "messagesSent", label: "Mensajes enviados", short: "Enviados", group: "chat", kind: "number", defaultOn: true, source: "Chats sincronizados" },
  { id: "ppvsSent", label: "PPV enviados", short: "PPV enviados", group: "chat", kind: "number", defaultOn: true, source: "Chats sincronizados (mensajes con precio)" },
];


const METRIC_BY_ID = new Map(REPORT_METRICS.map((metric) => [metric.id, metric]));

/** Las métricas activas, agrupadas (Ingresos, Fans, Chat) y en el orden elegido dentro de cada grupo. */
export function groupedMetrics(ids: ReportMetricId[]): Array<{ id: ReportGroupId; label: string; metrics: ReportMetric[] }> {
  const wanted = ids.map((id) => METRIC_BY_ID.get(id)).filter((metric): metric is ReportMetric => Boolean(metric));
  return REPORT_GROUPS.map((group) => ({
    ...group,
    metrics: wanted.filter((metric) => metric.group === group.id),
  })).filter((group) => group.metrics.length > 0);
}

export type ReportPrefs = { order: ReportMetricId[]; on: ReportMetricId[] };
export const REPORT_PREF_KEY = "creator-report";

export function defaultReportPrefs(): ReportPrefs {
  return { order: REPORT_METRICS.map((metric) => metric.id), on: REPORT_METRICS.filter((metric) => metric.defaultOn).map((metric) => metric.id) };
}

/** Limpia lo guardado: ids desconocidos fuera; métricas nuevas al final con su valor por defecto. */
export function normalizeReportPrefs(value: unknown): ReportPrefs {
  const known = new Set<string>(REPORT_METRICS.map((metric) => metric.id));
  const raw = value && typeof value === "object" ? (value as { order?: unknown; on?: unknown }) : {};
  if (!Array.isArray(raw.order)) return defaultReportPrefs();
  const order = [...new Set(raw.order.filter((id): id is ReportMetricId => typeof id === "string" && known.has(id)))];
  const seen = new Set(order);
  const missing = REPORT_METRICS.filter((metric) => !seen.has(metric.id));
  const on = new Set(Array.isArray(raw.on) ? raw.on.filter((id): id is ReportMetricId => typeof id === "string" && known.has(id)) : []);
  for (const metric of missing) if (metric.defaultOn) on.add(metric.id);
  return { order: [...order, ...missing.map((metric) => metric.id)], on: [...order, ...missing.map((metric) => metric.id)].filter((id) => on.has(id)) };
}

/** Mueve una métrica de `from` a `to` (arrastrar y soltar o flechas). */
export function moveMetric(order: ReportMetricId[], from: number, to: number): ReportMetricId[] {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return order;
  const next = [...order];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

export type CreatorReportRow = { creatorId: string; creatorName: string; values: Record<ReportMetricId, number | null> };

const subsetOf = (data: InsightData, creatorId: string): InsightData => ({
  ...data,
  creators: data.creators.filter((creator) => creator.id === creatorId),
  transactions: data.transactions.filter((row) => row.creatorId === creatorId),
  earnings: data.earnings.filter((row) => row.creatorId === creatorId),
  fans: data.fans.filter((row) => row.creatorId === creatorId),
  fansSyncedCreatorIds: data.fansSyncedCreatorIds.filter((id) => id === creatorId),
  earningsSyncedCreatorIds: data.earningsSyncedCreatorIds.filter((id) => id === creatorId),
  messages: data.messages.filter((row) => row.creatorId === creatorId),
  attributions: data.attributions.filter((row) => row.creatorId === creatorId),
  snapshots: data.snapshots.filter((row) => row.creatorId === creatorId),
  subEvents: (data.subEvents ?? []).filter((row) => row.creatorId === creatorId),
  statValues: (data.statValues ?? []).filter((row) => row.creatorId === creatorId),
});

const div = (a: number | null, b: number | null) => (a == null || b == null || b === 0 ? null : a / b);

/** Una fila por creadora; nunca se mezclan creadoras salvo en «Contribución %». */
export function creatorReportOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date): CreatorReportRow[] {
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  const until = Math.min(end, now.getTime());
  const hours = Math.max(1, (until - start) / 3_600_000);
  const rows = data.creators.map((creator): CreatorReportRow => {
    const sub = subsetOf(data, creator.id);
    const summary = summaryOf(sub, query, cutAt, now);
    const stats = ofStatsOf(sub, query)[0];
    // Misma cifra que «Estadísticas de OnlyFans»: el periodo exacto o, si no coincide, el último leído.
    const exact = (query.basis === "gross" ? stats?.gross : stats?.net) ?? exactMoneyFor(sub, creator.id, query.from, query.to, query.basis);
    const basis: Basis = query.basis;
    const txIn = sub.transactions.filter((tx) => {
      const at = Date.parse(tx.at);
      return at >= start && at < end;
    });
    const txSum = (kind: string) => (sub.transactions.length === 0 ? null : txIn.filter((tx) => tx.kind === kind).reduce((sum, tx) => sum + (basis === "gross" ? tx.grossCents : tx.netCents ?? tx.grossCents), 0));
    const sales = salesOf(sub, cutAt).filter((sale) => sale.at >= start && sale.at < end && sale.fanKey);
    const salesSource = sub.transactions.length > 0;
    const pick = (sale: { gross: number; net: number }) => (basis === "gross" ? sale.gross : sale.net);
    const spenders = new Map<string, number>();
    for (const sale of sales) spenders.set(sale.fanKey!, (spenders.get(sale.fanKey!) ?? 0) + pick(sale));
    const spent = [...spenders.values()].reduce((sum, value) => sum + value, 0);
    const fansSynced = sub.fansSyncedCreatorIds.length > 0;
    const active = fansSynced ? sub.fans.filter((fan) => fan.status === "active") : [];
    const renewKnown = active.some((fan) => fan.renewAuto != null);
    const renewOn = fansSynced && renewKnown ? active.filter((fan) => fan.renewAuto === true).length : null;
    const newKeys = summary.kpis.newSubs.value == null ? null : newSubKeys(sub, start, end);
    const newSpend = newKeys
      ? [...newKeys].reduce((sum, key) => {
          const fanKey = key.slice(key.indexOf("|") + 1);
          const fan = sub.fans.find((item) => item.fanKey === fanKey);
          return sum + (fan?.spentCents ?? spenders.get(fanKey) ?? 0);
        }, 0)
      : null;
    const spenderIds = new Set(spenders.keys());
    if (fansSynced) for (const fan of sub.fans) if ((fan.spentCents ?? 0) > 0) spenderIds.add(fan.fanKey);
    const flow = subscriberFlowOf(sub, query, cutAt);
    const lengths = sub.fans.flatMap((fan) => {
      const from = fan.subscribedAt ? Date.parse(fan.subscribedAt) : NaN;
      if (!Number.isFinite(from)) return [];
      const to = fan.status === "active" ? now.getTime() : fan.expiresAt ? Date.parse(fan.expiresAt) : NaN;
      return Number.isFinite(to) && to >= from ? [(to - from) / 86_400_000] : [];
    });
    const response = responseOf(sub, query, cutAt, now);
    const sent = sub.messages.filter((message) => {
      const at = Date.parse(message.at);
      return !message.fromFan && at >= start && at < end;
    });
    const hasChats = sub.messages.length > 0;
    const money = (channel: "subs" | "tips" | "messages" | "streams" | "posts") => {
      if (!exact) return summary.kpis[channel].value;
      if (exact.byChannel[channel] != null) return exact.byChannel[channel]!;
      return exact.total != null ? 0 : null;
    };
    const total = exact?.total ?? summary.kpis.total.value;
    const engagement = money("messages") == null && money("tips") == null ? null : (money("messages") ?? 0) + (money("tips") ?? 0);
    const visitors = stats?.visitors.total ?? null;
    return {
      creatorId: creator.id,
      creatorName: creator.name,
      values: {
        totalSubs: money("subs"),
        subsNew: txSum("subscription"),
        subsRecurring: txSum("renewal"),
        tips: money("tips"),
        messages: money("messages"),
        engagementRatio: div(engagement, total),
        streams: money("streams"),
        posts: money("posts"),
        total,
        avgHourly: total == null ? null : total / hours,
        refunds: null,
        contribution: null,
        ofRanking: stats?.ranking ?? null,
        following: null,
        renewOn,
        renewOnPct: div(renewOn, fansSynced ? active.length : null),
        visitors,
        visitorsGuest: stats?.visitors.guest ?? null,
        visitorsUser: stats?.visitors.user ?? null,
        newSubs: summary.kpis.newSubs.value,
        renewals: flow.totals.renewals,
        newSubLtv: salesSource ? div(newSpend, newKeys?.size ?? null) : null,
        newSubConversion: div(summary.kpis.newSubs.value, visitors),
        activeFans: summary.kpis.activeFans.value,
        expiredChange: fansSynced || (sub.subEvents ?? []).length > 0 ? churnKeys(sub, start, end).size : null,
        spenders: salesSource || fansSynced ? spenderIds.size : null,
        avgPerSpender: salesSource ? div(spent, spenders.size) : null,
        avgPerTx: salesSource ? div(spent, sales.length) : null,
        totalFans: fansSynced ? sub.fans.length : null,
        avgPerFan: div(total, summary.kpis.activeFans.value),
        avgSubLength: lengths.length > 0 ? lengths.reduce((sum, value) => sum + value, 0) / lengths.length : null,
        replyTime: response.avgMinutes,
        fansChatted: hasChats ? new Set(sent.map((message) => message.fanKey ?? message.threadKey)).size : null,
        messagesSent: hasChats ? sent.length : null,
        ppvsSent: hasChats ? sent.filter((message) => (message.priceCents ?? 0) > 0 && !message.massId).length : null,
      },
    };
  });
  const agencyTotal = rows.reduce((sum, row) => sum + (row.values.total ?? 0), 0);
  for (const row of rows) row.values.contribution = row.values.total == null ? null : div(row.values.total, agencyTotal);
  return rows;
}

