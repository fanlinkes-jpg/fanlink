/**
 * Cálculo del Dashboard (CDF-20). Todo sale de lo guardado de OnlyFans y del CRM; si falta un dato,
 * la cifra es null y la pantalla pinta «Sin datos». Nada se inventa.
 *
 * - Las cifras van hasta el último corte (`cutAt`): el dashboard no es en tiempo real.
 * - Neto: el neto que da OnlyFans; si una venta no lo trae, el 80 % del bruto (la comisión fija de OnlyFans).
 * - Días, horas y semanas en Europe/Madrid.
 */
import { addMadridDays, madridInstant, madridParts, durationMinutes, windowStartingOn, cellStatus, type ShiftSlot, type ShiftStatus } from "./staff-shifts.ts";
import { FAN_SEGMENT_IDS, countSegments, fanSegments, spendSegmentOf, isNewFan, type FanSegmentId } from "./fan-segments.ts";

export type Basis = "net" | "gross";
export type Granularity = "hour" | "day" | "week" | "month";
export type Channel = "subs" | "messages" | "tips" | "posts" | "referrals" | "streams" | "other";
export const CHANNELS: readonly Channel[] = ["subs", "messages", "tips", "posts", "referrals", "streams", "other"];
export const CHANNEL_LABELS: Record<Channel, string> = {
  subs: "Suscripciones",
  messages: "Mensajes",
  tips: "Propinas",
  posts: "Posts",
  referrals: "Referidos",
  streams: "Directos",
  other: "Sin desglosar",
};

export const OF_NET_SHARE = 0.8;

export type InsightTx = {
  creatorId: string;
  key: string;
  at: string;
  grossCents: number;
  netCents: number | null;
  kind: string;
  fanKey: string | null;
};
export type InsightEarning = { creatorId: string; day: string; kind: string; amountCents: number };
export type InsightFan = {
  creatorId: string;
  fanKey: string;
  name: string | null;
  handle: string | null;
  status: "active" | "expired";
  subscribedAt: string | null;
  expiresAt: string | null;
  renewAuto: boolean | null;
  spentCents: number | null;
};
export type InsightMessage = {
  creatorId: string;
  key: string;
  threadKey: string;
  fanKey: string | null;
  at: string;
  fromFan: boolean;
  priceCents: number | null;
  purchased: boolean | null;
  authorId: string | null;
  massId: string | null;
};
export type InsightAttribution = {
  saleKey: string;
  creatorId: string;
  fanKey: string | null;
  kind: string;
  at: string;
  grossCents: number;
  chatterId: string | null;
  chatterName: string | null;
};
export type InsightCreator = { id: string; name: string; tag: string | null; avatarUrl?: string | null };
export type InsightStaff = { id: string; name: string; roleLabel: string; lastSeenAt: string | null; week: ShiftSlot[] };
/** Cifras sueltas leídas en un corte: fans online, visitas al perfil, clics de enlaces, ranking… */
export type InsightSnapshot = { creatorId: string; metric: SnapshotMetric; takenAt: string; value: number };
export type SnapshotMetric = "online" | "profile_visitors" | "link_clicks" | "of_ranking" | "following";

/** Altas, renovaciones y bajas que avisa OnlyFans (notificaciones de suscripción). */
export type InsightSubEvent = { creatorId: string; key: string; fanKey: string | null; at: string; type: "new" | "renewal" | "churn" };

export type InsightData = {
  creators: InsightCreator[];
  transactions: InsightTx[];
  earnings: InsightEarning[];
  fans: InsightFan[];
  fansSyncedCreatorIds: string[];
  earningsSyncedCreatorIds: string[];
  /** Creadoras cuyos fans salen de los chats sincronizados porque la lista de fans no se pudo leer. */
  fansFromChatsCreatorIds?: string[];
  /** Creadoras cuyas ventas salen de las notificaciones de compra porque no hay ingresos leídos. Dato parcial. */
  salesFromNotificationCreatorIds?: string[];
  messages: InsightMessage[];
  attributions: InsightAttribution[];
  staff: InsightStaff[];
  snapshots: InsightSnapshot[];
  /** Notificaciones de alta / renovación / baja. Opcional: sin ellas solo cuenta la lista de fans. */
  subEvents?: InsightSubEvent[];
  /** Nombre visible del fan por creadora|fan (hilos de chat), para listas sin la lista de fans. */
  fanNames?: Record<string, string>;
  /** Cifras exactas de las pantallas de Estadísticas de OnlyFans (neto/bruto por tipo, saldos, visitantes, ranking) por periodo. */
  statValues?: InsightStatValue[];
  /** Creadoras con la cuenta fallando de verdad (error o sesión no disponible; no las archivadas ni pausadas). Sin datos del rango, la cifra es «Parcial». */
  failingCreatorIds?: string[];
};

/** Cifra leída tal cual de OnlyFans para un periodo (`startDay`..`endDay`, días de la cuenta). Dinero en céntimos. */
export type InsightStatValue = { creatorId: string; key: string; startDay: string; endDay: string; value: number; capturedAt: string; payload?: unknown };

export type InsightQuery = {
  /** Primer día (YYYY-MM-DD, Madrid), incluido. */
  from: string;
  /** Último día (YYYY-MM-DD, Madrid), incluido. */
  to: string;
  basis: Basis;
  granularity: Granularity;
};

export type Kpi = { value: number | null; previous: number | null; change: number | null; spark: Array<number | null> };

export type Sale = {
  creatorId: string;
  at: number;
  day: string;
  hour: number | null;
  weekday: number;
  channel: Channel;
  kind: string;
  fanKey: string | null;
  gross: number;
  net: number;
};

const DAY_MS = 86_400_000;

// ---------- fechas ----------

export function dayKey(at: Date | number | string): string {
  const parts = madridParts(new Date(at));
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function parseDay(day: string): { year: number; month: number; day: number } {
  const [year, month, date] = day.split("-").map(Number);
  return { year: year ?? 2026, month: month ?? 1, day: date ?? 1 };
}

export function dayStart(day: string): Date {
  const parts = parseDay(day);
  return madridInstant(parts.year, parts.month, parts.day, 0);
}

export function shiftDay(day: string, delta: number): string {
  const next = addMadridDays(parseDay(day), delta);
  return `${next.year}-${String(next.month).padStart(2, "0")}-${String(next.day).padStart(2, "0")}`;
}

export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  let cursor = from;
  while (cursor <= to && days.length < 400) {
    days.push(cursor);
    cursor = shiftDay(cursor, 1);
  }
  return days;
}

/** Periodo anterior de la misma longitud, justo antes. */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const length = daysBetween(from, to).length;
  return { from: shiftDay(from, -length), to: shiftDay(from, -1) };
}

/** Rango por defecto: los últimos 30 días hasta hoy (hoy queda abierto hasta el corte). */
export function defaultRange(now: Date, days = 30): { from: string; to: string } {
  const to = dayKey(now);
  return { from: shiftDay(to, -(days - 1)), to };
}

export function rangeBounds(from: string, to: string, cutAt: Date): { start: number; end: number } {
  const start = dayStart(from).getTime();
  const end = Math.min(dayStart(shiftDay(to, 1)).getTime(), cutAt.getTime());
  return { start, end };
}

// ---------- ventas ----------

export function channelOf(kind: string): Channel | null {
  switch (kind) {
    case "subscription":
    case "renewal":
      return "subs";
    case "message":
    case "ppv":
    case "mass":
      return "messages";
    case "tip":
      return "tips";
    case "post":
      return "posts";
    case "referral":
      return "referrals";
    case "stream":
      return "streams";
    default:
      return null;
  }
}

/** El gráfico `total` no cubre un canal: no basta para tirar el desglose ni el respaldo. */
export function cutChannelsOf(
  data: { earnings?: Array<{ creatorId: string; kind: string }>; transactions?: Array<{ creatorId: string; kind: string }> },
  creatorId: string,
): Set<Channel> {
  const set = new Set<Channel>();
  for (const row of data.earnings ?? []) {
    if (row.creatorId !== creatorId) continue;
    const channel = row.kind === "total" ? null : channelOf(row.kind);
    if (channel) set.add(channel);
  }
  for (const row of data.transactions ?? []) {
    if (row.creatorId !== creatorId) continue;
    const channel = channelOf(row.kind);
    if (channel) set.add(channel);
  }
  return set;
}

export function amountOf(row: { grossCents: number; netCents: number | null }, basis: Basis): number {
  if (basis === "gross") return row.grossCents;
  return row.netCents ?? Math.round(row.grossCents * OF_NET_SHARE);
}

/**
 * Ventas hasta el corte. Con transacciones de un día manda ese detalle; un día de una creadora sin
 * transacciones usa la fila diaria de la gráfica de ingresos (sin hora: no entra en hora ni mapa de calor).
 */
export function salesOf(data: Pick<InsightData, "transactions" | "earnings">, cutAt: Date): Sale[] {
  const sales: Sale[] = [];
  // La cobertura es por canal: una propina en notificaciones no tira las suscripciones del corte de ese día.
  const txCover = new Set<string>();
  for (const tx of data.transactions) {
    const at = Date.parse(tx.at);
    if (!Number.isFinite(at) || at >= cutAt.getTime()) continue;
    const channel = channelOf(tx.kind);
    if (!channel) continue;
    const parts = madridParts(new Date(at));
    const day = dayKey(at);
    txCover.add(`${tx.creatorId}|${day}|${channel}`);
    sales.push({
      creatorId: tx.creatorId,
      at,
      day,
      hour: parts.hour,
      weekday: parts.weekday,
      channel,
      kind: tx.kind,
      fanKey: tx.fanKey,
      gross: tx.grossCents,
      net: amountOf(tx, "net"),
    });
  }
  for (const row of data.earnings) {
    if (row.kind === "total") continue;
    const channel = channelOf(row.kind);
    if (!channel) continue;
    if (txCover.has(`${row.creatorId}|${row.day}|${channel}`)) continue;
    const at = dayStart(row.day).getTime() + 12 * 3_600_000;
    if (at >= cutAt.getTime()) continue;
    sales.push({
      creatorId: row.creatorId,
      at,
      day: row.day,
      hour: null,
      weekday: madridParts(new Date(at)).weekday,
      channel,
      kind: row.kind,
      fanKey: null,
      gross: row.amountCents,
      net: Math.round(row.amountCents * OF_NET_SHARE),
    });
  }
  // Si el corte trajo el total y el desglose (corte + respaldo) no llega, el resto queda en «Sin desglosar».
  // Así no se pierde facturación ni se suma dos veces el total con las notificaciones.
  for (const row of data.earnings) {
    if (row.kind !== "total") continue;
    const at = dayStart(row.day).getTime() + 12 * 3_600_000;
    if (at >= cutAt.getTime()) continue;
    const already = sales.filter((sale) => sale.creatorId === row.creatorId && sale.day === row.day).reduce((sum, sale) => sum + sale.gross, 0);
    const remainder = row.amountCents - already;
    if (remainder <= 0) continue;
    sales.push({
      creatorId: row.creatorId,
      at,
      day: row.day,
      hour: null,
      weekday: madridParts(new Date(at)).weekday,
      channel: "other",
      kind: "total",
      fanKey: null,
      gross: remainder,
      net: Math.round(remainder * OF_NET_SHARE),
    });
  }
  return sales.sort((a, b) => a.at - b.at);
}

function pick(sale: Sale, basis: Basis): number {
  return basis === "net" ? sale.net : sale.gross;
}

function sumOf<T>(rows: readonly T[], fn: (row: T) => number): number {
  let total = 0;
  for (const row of rows) total += fn(row);
  return total;
}

export function changeOf(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return (current - previous) / previous;
}

function kpi(value: number | null, previous: number | null, spark: Array<number | null>): Kpi {
  return { value, previous, change: changeOf(value, previous), spark };
}

// ---------- altas, bajas y renovaciones ----------

/** ¿Hay alguna fuente de altas? La lista de fans (con fecha de suscripción) o los avisos de suscripción. */
export function hasNewSubSource(data: InsightData): boolean {
  return data.fansSyncedCreatorIds.length > 0 || (data.subEvents ?? []).some((event) => event.type === "new");
}

/**
 * Altas en [from, to): fans con fecha de suscripción en el rango (lista de fans) y avisos de «se ha suscrito».
 * Un fan cuenta una vez por creadora. Nunca se mezclan creadoras: la clave es creadora|fan.
 */
export function newSubKeys(data: InsightData, from: number, to: number): Set<string> {
  const keys = new Set<string>();
  for (const fan of data.fans) {
    const at = fan.subscribedAt ? Date.parse(fan.subscribedAt) : NaN;
    if (Number.isFinite(at) && at >= from && at < to) keys.add(`${fan.creatorId}|${fan.fanKey}`);
  }
  for (const event of data.subEvents ?? []) {
    if (event.type !== "new") continue;
    const at = Date.parse(event.at);
    if (Number.isFinite(at) && at >= from && at < to) keys.add(`${event.creatorId}|${event.fanKey ?? `aviso:${event.key}`}`);
  }
  return keys;
}

export function churnKeys(data: InsightData, from: number, to: number): Set<string> {
  const keys = new Set<string>();
  for (const fan of data.fans) {
    if (fan.status !== "expired" || !fan.expiresAt) continue;
    const at = Date.parse(fan.expiresAt);
    if (Number.isFinite(at) && at >= from && at < to) keys.add(`${fan.creatorId}|${fan.fanKey}`);
  }
  for (const event of data.subEvents ?? []) {
    if (event.type !== "churn") continue;
    const at = Date.parse(event.at);
    if (Number.isFinite(at) && at >= from && at < to) keys.add(`${event.creatorId}|${event.fanKey ?? `aviso:${event.key}`}`);
  }
  return keys;
}

export function renewalKeys(data: InsightData, from: number, to: number): Set<string> {
  const keys = new Set<string>();
  for (const tx of data.transactions) {
    if (tx.kind !== "renewal") continue;
    const at = Date.parse(tx.at);
    if (Number.isFinite(at) && at >= from && at < to) keys.add(`${tx.creatorId}|${tx.fanKey ?? tx.key}|${dayKey(at)}`);
  }
  for (const event of data.subEvents ?? []) {
    if (event.type !== "renewal") continue;
    const at = Date.parse(event.at);
    if (Number.isFinite(at) && at >= from && at < to) keys.add(`${event.creatorId}|${event.fanKey ?? event.key}|${dayKey(at)}`);
  }
  return keys;
}

export type SubscriberFlow = {
  days: Array<{ day: string; newSubs: number | null; churn: number | null; renewals: number | null }>;
  totals: { newSubs: number | null; churn: number | null; renewals: number | null; net: number | null };
};

/**
 * Altas frente a bajas y renovaciones por día. Cada serie es «Sin datos» (null) si no hay fuente:
 * - altas: lista de fans con fecha o avisos de suscripción;
 * - bajas: fans caducados con fecha de fin o avisos de baja;
 * - renovaciones: movimientos de renovación o avisos de renovación.
 */
export function subscriberFlowOf(data: InsightData, query: InsightQuery, cutAt: Date): SubscriberFlow {
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  const events = data.subEvents ?? [];
  const hasNew = hasNewSubSource(data);
  const hasChurn = data.fans.some((fan) => fan.status === "expired" && fan.expiresAt) || events.some((event) => event.type === "churn");
  const hasRenew = data.transactions.some((tx) => tx.kind === "renewal") || events.some((event) => event.type === "renewal");
  const days = daysBetween(query.from, query.to).filter((day) => dayStart(day).getTime() < end).map((day) => {
    const from = Math.max(start, dayStart(day).getTime());
    const to = Math.min(end, dayStart(shiftDay(day, 1)).getTime());
    return {
      day,
      newSubs: hasNew ? newSubKeys(data, from, to).size : null,
      churn: hasChurn ? churnKeys(data, from, to).size : null,
      renewals: hasRenew ? renewalKeys(data, from, to).size : null,
    };
  });
  const newSubs = hasNew ? newSubKeys(data, start, end).size : null;
  const churn = hasChurn ? churnKeys(data, start, end).size : null;
  const renewals = hasRenew ? renewalKeys(data, start, end).size : null;
  return { days, totals: { newSubs, churn, renewals, net: newSubs != null && churn != null ? newSubs - churn : null } };
}

// ---------- fans online ----------

export type OnlineView = {
  /** Suma de la última lectura de cada creadora (null si nunca se leyó). */
  now: number | null;
  takenAt: string | null;
  /** Media de fans online por día de la semana (lunes = 0) y hora de Madrid. */
  heatmap: number[][] | null;
  readings: number;
};

/**
 * Fans online. La cifra es la última lectura guardada de cada creadora (en el corte, al abrir «Fans online»
 * o cada FANLINK_ONLINE_SNAPSHOT_MIN minutos), sin exigir que caiga justo en la hora del corte.
 * El mapa de calor es la media por hora de las lecturas del rango (suma de creadoras en esa hora).
 */
export function onlineOf(data: InsightData, query: InsightQuery, now: Date): OnlineView {
  const ids = new Set(data.creators.map((creator) => creator.id));
  const rows = data.snapshots.filter((row) => row.metric === "online" && ids.has(row.creatorId) && Number.isFinite(Date.parse(row.takenAt)) && Date.parse(row.takenAt) <= now.getTime() + 60_000);
  const latest = new Map<string, InsightSnapshot>();
  for (const row of rows) {
    const prior = latest.get(row.creatorId);
    if (!prior || prior.takenAt < row.takenAt) latest.set(row.creatorId, row);
  }
  const takenAt = [...latest.values()].map((row) => row.takenAt).sort().at(-1) ?? null;
  const start = dayStart(query.from).getTime();
  const end = dayStart(shiftDay(query.to, 1)).getTime();
  const inRange = rows.filter((row) => {
    const at = Date.parse(row.takenAt);
    return at >= start && at < end;
  });
  // Por creadora y hora concreta: media de sus lecturas. Por hora concreta: suma de creadoras.
  const perCreatorHour = new Map<string, { sum: number; n: number }>();
  for (const row of inRange) {
    const at = Date.parse(row.takenAt);
    const hourKey = `${dayKey(at)}|${madridParts(new Date(at)).hour}`;
    const key = `${row.creatorId}|${hourKey}`;
    const cell = perCreatorHour.get(key) ?? { sum: 0, n: 0 };
    cell.sum += row.value;
    cell.n += 1;
    perCreatorHour.set(key, cell);
  }
  const perHour = new Map<string, number>();
  for (const [key, cell] of perCreatorHour) {
    const hourKey = key.slice(key.indexOf("|") + 1);
    perHour.set(hourKey, (perHour.get(hourKey) ?? 0) + cell.sum / cell.n);
  }
  let heatmap: number[][] | null = null;
  if (perHour.size > 0) {
    const sums = grid();
    const counts = grid();
    for (const [hourKey, value] of perHour) {
      const [day, hour] = hourKey.split("|");
      const weekday = madridParts(new Date(dayStart(day ?? "").getTime() + 12 * 3_600_000)).weekday;
      const h = Number(hour);
      sums[weekday]![h]! += value;
      counts[weekday]![h]! += 1;
    }
    heatmap = sums.map((row, weekday) => row.map((value, hour) => {
      const n = counts[weekday]![hour]!;
      return n > 0 ? Math.round((value / n) * 10) / 10 : 0;
    }));
  }
  return {
    now: latest.size > 0 ? sumOf([...latest.values()], (row) => row.value) : null,
    takenAt,
    heatmap,
    readings: inRange.length,
  };
}

// ---------- resumen ----------

export type SummaryView = {
  hasSales: boolean;
  kpis: {
    total: Kpi;
    subs: Kpi;
    messages: Kpi;
    tips: Kpi;
    posts: Kpi;
    referrals: Kpi;
    streams: Kpi;
    activeFans: Kpi;
    newSubs: Kpi;
    purchases: Kpi;
    fansOnline: Kpi;
    messagesSent: Kpi;
  };
  series: Array<{ label: string; cents: number; partial: boolean }>;
  byChannel: Array<{ label: string } & Record<Channel, number>>;
  breakdown: Array<{ channel: Channel; cents: number; share: number }>;
  bestDay: { totals: number[]; best: number | null } | null;
  bestHour: { totals: number[]; best: number | null } | null;
  clv: { cents: number; avgSubscribers: number } | null;
  topFans: Array<{ creatorId: string; creatorName: string; fanKey: string; name: string; purchases: number; cents: number; lifetimeCents: number | null }>;
  heatmap: { revenue: number[][] | null; activity: number[][] | null; online: number[][] | null };
  online: OnlineView;
  /** Los importes salen tal cual de Estadísticas > Estado de cuenta de OnlyFans para este rango exacto. */
  exactFromOnlyFans?: boolean;
  /** Falta alguna cuenta que falla y no trae nada de este rango: la cifra de ingresos es parcial. */
  partial?: boolean;
};

export function summaryOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date): SummaryView {
  const all = salesOf(data, cutAt);
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  const prev = previousRange(query.from, query.to);
  const prevBounds = rangeBounds(prev.from, prev.to, cutAt);
  const inRange = all.filter((sale) => sale.at >= start && sale.at < end);
  const inPrev = all.filter((sale) => sale.at >= prevBounds.start && sale.at < prevBounds.end);
  const days = daysBetween(query.from, query.to);
  const syncedEarnings = data.earningsSyncedCreatorIds.length > 0 || data.transactions.length > 0;
  const money = (rows: Sale[], channel?: Channel) => {
    if (!syncedEarnings) return null;
    const list = channel ? rows.filter((sale) => sale.channel === channel) : rows;
    return sumOf(list, (sale) => pick(sale, query.basis));
  };
  const daily = (channel?: Channel) => {
    if (!syncedEarnings) return days.map(() => null);
    const map = new Map<string, number>();
    for (const sale of inRange) {
      if (channel && sale.channel !== channel) continue;
      map.set(sale.day, (map.get(sale.day) ?? 0) + pick(sale, query.basis));
    }
    return days.map((day) => map.get(day) ?? 0);
  };
  // Un canal que ninguna fuente trae (ni gráfico del corte, ni movimientos, ni notificaciones) es «Sin datos», no 0 $.
  const covered = new Set<Channel>();
  for (const creator of data.creators) for (const channel of cutChannelsOf(data, creator.id)) covered.add(channel);
  if (data.earnings.some((row) => row.kind === "total")) covered.add("other");
  // Si OnlyFans dio las cifras de este periodo exacto para todas las creadoras (Estado de cuenta), mandan esas.
  const exact = exactMoneyOf(data, query.from, query.to, query.basis);
  const exactPrev = exact ? exactMoneyOf(data, prev.from, prev.to, query.basis) : null;
  const channelKpi = (channel?: Channel): Kpi => {
    if (exact) {
      const value = channel ? exact.byChannel[channel] ?? (channel === "other" ? null : 0) : exact.total;
      const before = exactPrev ? (channel ? exactPrev.byChannel[channel] ?? 0 : exactPrev.total) : money(inPrev, channel);
      return kpi(value ?? null, before ?? null, daily(channel));
    }
    return channel && !covered.has(channel)
      ? kpi(null, null, days.map(() => null))
      : kpi(money(inRange, channel), money(inPrev, channel), daily(channel));
  };

  const fansSynced = data.fansSyncedCreatorIds.length > 0;
  const activeAt = (instant: number) =>
    data.fans.filter((fan) => {
      const sub = fan.subscribedAt ? Date.parse(fan.subscribedAt) : null;
      if (sub != null && sub > instant) return false;
      if (fan.status === "active") return true;
      const exp = fan.expiresAt ? Date.parse(fan.expiresAt) : null;
      return exp != null && exp > instant;
    }).length;
  const activeNow = fansSynced ? data.fans.filter((fan) => fan.status === "active").length : null;
  const activeSpark = fansSynced ? days.map((day) => activeAt(Math.min(dayStart(shiftDay(day, 1)).getTime() - 1, end))) : days.map(() => null);
  const activePrev = fansSynced ? activeAt(prevBounds.end - 1) : null;

  const newSource = hasNewSubSource(data);
  const newIn = (from: number, to: number) => newSubKeys(data, from, to);
  const newSpark = newSource
    ? days.map((day) => newIn(dayStart(day).getTime(), Math.min(dayStart(shiftDay(day, 1)).getTime(), end)).size)
    : days.map(() => null);

  const purchaseKinds = new Set(["message", "post", "ppv", "mass"]);
  const hasPurchaseSource = data.transactions.some((tx) => purchaseKinds.has(tx.kind))
    || data.earnings.some((row) => row.kind === "message" || row.kind === "post")
    || data.messages.some((message) => message.purchased === true);
  const purchases = (rows: Sale[]) => (hasPurchaseSource ? rows.filter((sale) => purchaseKinds.has(sale.kind)).length : null);
  const purchaseSpark = hasPurchaseSource
    ? days.map((day) => inRange.filter((sale) => sale.day === day && purchaseKinds.has(sale.kind)).length)
    : days.map(() => null);

  const online = onlineOf(data, query, now);

  const sent = (from: number, to: number) => data.messages.filter((message) => {
    const at = Date.parse(message.at);
    return !message.fromFan && at >= from && at < to;
  }).length;
  const hasMessages = data.messages.length > 0;

  // Series por granularidad.
  const series = seriesOf(inRange, query, cutAt, now, syncedEarnings);
  const byChannel = days.map((day) => {
    const row = { label: day } as { label: string } & Record<Channel, number>;
    for (const channel of CHANNELS) row[channel] = 0;
    for (const sale of inRange) if (sale.day === day) row[sale.channel] += pick(sale, query.basis);
    return row;
  });
  const total = sumOf(inRange, (sale) => pick(sale, query.basis));
  const breakdown = CHANNELS.map((channel) => {
    const cents = sumOf(inRange.filter((sale) => sale.channel === channel), (sale) => pick(sale, query.basis));
    return { channel, cents, share: total > 0 ? cents / total : 0 };
  }).filter((row) => row.cents > 0);

  const timed = inRange.filter((sale) => sale.hour != null);
  const bestDay = inRange.length > 0
    ? (() => {
        const totals = Array.from({ length: 7 }, () => 0);
        for (const sale of inRange) totals[sale.weekday] = (totals[sale.weekday] ?? 0) + pick(sale, query.basis);
        return { totals, best: argMax(totals) };
      })()
    : null;
  const bestHour = timed.length > 0
    ? (() => {
        const totals = Array.from({ length: 24 }, () => 0);
        for (const sale of timed) totals[sale.hour ?? 0] = (totals[sale.hour ?? 0] ?? 0) + pick(sale, query.basis);
        return { totals, best: argMax(totals) };
      })()
    : null;

  const avgSubscribers = fansSynced && activeSpark.length > 0
    ? sumOf(activeSpark, (value) => value ?? 0) / activeSpark.length
    : null;
  const clv = syncedEarnings && avgSubscribers != null && avgSubscribers > 0
    ? { cents: Math.round(total / avgSubscribers), avgSubscribers: Math.round(avgSubscribers * 10) / 10 }
    : null;

  const fanName = new Map(data.fans.map((fan) => [`${fan.creatorId}|${fan.fanKey}`, fan]));
  const perFan = new Map<string, { creatorId: string; fanKey: string; purchases: number; cents: number }>();
  for (const sale of inRange) {
    if (!sale.fanKey) continue;
    const key = `${sale.creatorId}|${sale.fanKey}`;
    const row = perFan.get(key) ?? { creatorId: sale.creatorId, fanKey: sale.fanKey, purchases: 0, cents: 0 };
    row.purchases += 1;
    row.cents += pick(sale, query.basis);
    perFan.set(key, row);
  }
  // El ranking usa el gasto real de la ficha (spentCents) cuando lo hay; si no, las compras del rango (a menudo solo avisos).
  for (const fan of data.fans) {
    if ((fan.spentCents ?? 0) <= 0) continue;
    const key = `${fan.creatorId}|${fan.fanKey}`;
    if (!perFan.has(key)) perFan.set(key, { creatorId: fan.creatorId, fanKey: fan.fanKey, purchases: 0, cents: 0 });
  }
  const rankOf = (row: { creatorId: string; fanKey: string; cents: number }) => fanName.get(`${row.creatorId}|${row.fanKey}`)?.spentCents ?? row.cents;
  const topFans = [...perFan.values()]
    .sort((a, b) => rankOf(b) - rankOf(a) || b.cents - a.cents || b.purchases - a.purchases)
    .slice(0, 10)
    .map((row) => {
      const fan = fanName.get(`${row.creatorId}|${row.fanKey}`);
      const chatName = data.fanNames?.[`${row.creatorId}|${row.fanKey}`];
      return { ...row, creatorName: data.creators.find((creator) => creator.id === row.creatorId)?.name ?? row.creatorId, name: fan?.name ?? fan?.handle ?? chatName ?? row.fanKey, lifetimeCents: fan?.spentCents ?? null };
    });

  const revenue = timed.length > 0 ? grid() : null;
  if (revenue) for (const sale of timed) revenue[sale.weekday]![sale.hour ?? 0]! += pick(sale, query.basis);
  const fanMessages = data.messages.filter((message) => {
    const at = Date.parse(message.at);
    return message.fromFan && at >= start && at < end;
  });
  const activity = fanMessages.length > 0 ? grid() : null;
  if (activity) {
    for (const message of fanMessages) {
      const parts = madridParts(new Date(message.at));
      activity[parts.weekday]![parts.hour]! += 1;
    }
  }

  // «Parcial»: una cuenta que falla de verdad y no aporta nada del rango. Con cifra exacta de OnlyFans no aplica.
  const rangeFrom = query.from;
  const rangeTo = query.to;
  const partial = exact == null && (data.failingCreatorIds ?? []).some((id) =>
    !inRange.some((sale) => sale.creatorId === id)
    && !data.earnings.some((row) => row.creatorId === id && row.day >= rangeFrom && row.day <= rangeTo));
  return {
    exactFromOnlyFans: exact != null,
    ...(partial ? { partial: true } : {}),
    hasSales: inRange.length > 0,
    kpis: {
      total: channelKpi(),
      subs: channelKpi("subs"),
      messages: channelKpi("messages"),
      tips: channelKpi("tips"),
      posts: channelKpi("posts"),
      referrals: channelKpi("referrals"),
      streams: channelKpi("streams"),
      activeFans: kpi(activeNow, activePrev, activeSpark),
      newSubs: kpi(newSource ? newIn(start, end).size : null, newSource ? newIn(prevBounds.start, prevBounds.end).size : null, newSpark),
      purchases: kpi(purchases(inRange), purchases(inPrev), purchaseSpark),
      fansOnline: kpi(online.now, null, []),
      messagesSent: kpi(hasMessages ? sent(start, end) : null, hasMessages ? sent(prevBounds.start, prevBounds.end) : null,
        hasMessages ? days.map((day) => sent(dayStart(day).getTime(), Math.min(dayStart(shiftDay(day, 1)).getTime(), end))) : days.map(() => null)),
    },
    series,
    byChannel,
    breakdown,
    bestDay,
    bestHour,
    clv,
    topFans,
    heatmap: { revenue, activity, online: online.heatmap },
    online,
  };
}

function grid(): number[][] {
  return Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
}

function argMax(values: number[]): number | null {
  let best: number | null = null;
  values.forEach((value, index) => {
    if (value > 0 && (best == null || value > (values[best] ?? 0))) best = index;
  });
  return best;
}

function seriesOf(sales: Sale[], query: InsightQuery, cutAt: Date, now: Date, synced: boolean): SummaryView["series"] {
  if (!synced) return [];
  const today = dayKey(now);
  const buckets = new Map<string, number>();
  const labels: string[] = [];
  const add = (label: string) => {
    if (!buckets.has(label)) {
      buckets.set(label, 0);
      labels.push(label);
    }
  };
  const days = daysBetween(query.from, query.to);
  if (query.granularity === "hour") {
    for (const day of days) for (let hour = 0; hour < 24; hour += 1) {
      const at = dayStart(day).getTime() + hour * 3_600_000;
      if (at >= cutAt.getTime()) break;
      add(`${day} ${String(hour).padStart(2, "0")}h`);
    }
    for (const sale of sales) if (sale.hour != null) {
      const label = `${sale.day} ${String(sale.hour).padStart(2, "0")}h`;
      buckets.set(label, (buckets.get(label) ?? 0) + pick(sale, query.basis));
    }
  } else {
    const labelOf = (day: string) => (query.granularity === "day" ? day : query.granularity === "week" ? weekLabel(day) : day.slice(0, 7));
    for (const day of days) add(labelOf(day));
    for (const sale of sales) {
      const label = labelOf(sale.day);
      buckets.set(label, (buckets.get(label) ?? 0) + pick(sale, query.basis));
    }
  }
  const partialLabel = query.granularity === "hour" ? null : query.granularity === "day" ? today : query.granularity === "week" ? weekLabel(today) : today.slice(0, 7);
  return labels.map((label) => ({ label, cents: buckets.get(label) ?? 0, partial: label === partialLabel }));
}

/** Semana que empieza en lunes: «sem. 2026-11-23». */
export function weekLabel(day: string): string {
  const weekday = madridParts(new Date(dayStart(day).getTime() + 12 * 3_600_000)).weekday;
  return `sem. ${shiftDay(day, -weekday)}`;
}

function latestSnapshotTotal(snapshots: InsightSnapshot[], metric: SnapshotMetric, creatorIds: string[], cutAt: Date): number | null {
  const latest = new Map<string, InsightSnapshot>();
  for (const row of snapshots) {
    if (row.metric !== metric || !creatorIds.includes(row.creatorId)) continue;
    if (Date.parse(row.takenAt) > cutAt.getTime() + 15 * 60_000) continue;
    const prior = latest.get(row.creatorId);
    if (!prior || prior.takenAt < row.takenAt) latest.set(row.creatorId, row);
  }
  if (latest.size === 0) return null;
  return sumOf([...latest.values()], (row) => row.value);
}

function snapshotSum(snapshots: InsightSnapshot[], metric: SnapshotMetric, creatorId: string, start: number, end: number): number | null {
  const rows = snapshots.filter((row) => row.metric === metric && row.creatorId === creatorId && Date.parse(row.takenAt) >= start && Date.parse(row.takenAt) < end);
  if (rows.length === 0) return null;
  return sumOf(rows, (row) => row.value);
}

// ---------- tabla por creadora ----------

export const CREATOR_COLUMNS = [
  { id: "subsTotal", label: "Suscripciones (total)", kind: "money" },
  { id: "subsNew", label: "Suscripciones nuevas", kind: "money" },
  { id: "subsRecurring", label: "Suscripciones recurrentes", kind: "money" },
  { id: "tips", label: "Propinas", kind: "money" },
  { id: "messages", label: "Mensajes", kind: "money" },
  { id: "engagementRatio", label: "Ratio engagement", kind: "ratio" },
  { id: "posts", label: "Posts", kind: "money" },
  { id: "total", label: "Total", kind: "money" },
  { id: "avgHourly", label: "Media por hora", kind: "money" },
  { id: "refunds", label: "Reembolsos", kind: "money" },
  { id: "contribution", label: "% contribución", kind: "ratio" },
  { id: "ofRanking", label: "Ranking OF", kind: "number" },
  { id: "following", label: "Siguiendo", kind: "number" },
  { id: "renewOn", label: "Fans con renovación", kind: "number" },
  { id: "profileVisitors", label: "Visitas al perfil", kind: "number" },
  { id: "newSubscribers", label: "Nuevos suscriptores", kind: "number" },
  { id: "renewals", label: "Renovaciones", kind: "number" },
  { id: "newSubLtv", label: "LTV nuevo suscriptor", kind: "money" },
  { id: "newSubConversion", label: "Conversión nuevo suscriptor", kind: "ratio" },
  { id: "activeFans", label: "Fans activos", kind: "number" },
  { id: "expiredFans", label: "Caducados en el rango", kind: "number" },
  { id: "totalFans", label: "Total fans", kind: "number" },
  { id: "avgSubDays", label: "Duración media (días)", kind: "number" },
  { id: "spenders", label: "Nº compradores", kind: "number" },
  { id: "avgPerSpender", label: "Gasto medio por comprador", kind: "money" },
  { id: "avgPerTx", label: "Gasto medio por transacción", kind: "money" },
  { id: "avgPerFan", label: "Gasto medio por fan", kind: "money" },
  { id: "replyMinutes", label: "Tiempo de respuesta (min)", kind: "number" },
  { id: "fansChatted", label: "Fans chateados", kind: "number" },
  { id: "messagesSent", label: "Mensajes enviados", kind: "number" },
  { id: "ppvSent", label: "PPV enviados", kind: "number" },
] as const;

export type CreatorColumnId = (typeof CREATOR_COLUMNS)[number]["id"];
export const DEFAULT_CREATOR_COLUMNS: CreatorColumnId[] = ["total", "subsTotal", "messages", "tips", "contribution", "activeFans", "newSubscribers", "spenders", "replyMinutes"];

export type CreatorRow = { creatorId: string; name: string; tag: string | null; values: Record<CreatorColumnId, number | null>; changes: Partial<Record<CreatorColumnId, number | null>> };

export function creatorRowsOf(data: InsightData, query: InsightQuery, cutAt: Date): { rows: CreatorRow[]; cards: { creators: number; messageCents: number | null; totalCents: number | null; refundCents: number | null } } {
  const all = salesOf(data, cutAt);
  const current = rangeBounds(query.from, query.to, cutAt);
  const prev = previousRange(query.from, query.to);
  const prevBounds = rangeBounds(prev.from, prev.to, cutAt);
  const totalAll = sumOf(all.filter((sale) => sale.at >= current.start && sale.at < current.end), (sale) => pick(sale, query.basis));
  const prevTotalAll = sumOf(all.filter((sale) => sale.at >= prevBounds.start && sale.at < prevBounds.end), (sale) => pick(sale, query.basis));
  const build = (creator: InsightCreator, bounds: { start: number; end: number }, agencyTotal: number) => {
    const synced = data.earningsSyncedCreatorIds.includes(creator.id) || data.transactions.some((tx) => tx.creatorId === creator.id);
    const fansSynced = data.fansSyncedCreatorIds.includes(creator.id);
    const sales = all.filter((sale) => sale.creatorId === creator.id && sale.at >= bounds.start && sale.at < bounds.end);
    const hasTx = data.transactions.some((tx) => tx.creatorId === creator.id);
    const money = (filter: (sale: Sale) => boolean) => (synced ? sumOf(sales.filter(filter), (sale) => pick(sale, query.basis)) : null);
    const total = money(() => true);
    const fans = data.fans.filter((fan) => fan.creatorId === creator.id);
    const ownData = { ...data, fans, subEvents: (data.subEvents ?? []).filter((event) => event.creatorId === creator.id), fansSyncedCreatorIds: fansSynced ? [creator.id] : [] };
    const newSource = hasNewSubSource(ownData);
    const newAll = newSubKeys(ownData, bounds.start, bounds.end);
    const newKeys = new Set([...newAll].map((key) => key.slice(key.indexOf("|") + 1)));
    const newSpend = sumOf(sales.filter((sale) => sale.fanKey && newKeys.has(sale.fanKey)), (sale) => pick(sale, query.basis));
    const newBuyers = new Set(sales.filter((sale) => sale.fanKey && newKeys.has(sale.fanKey) && sale.channel !== "subs").map((sale) => sale.fanKey)).size;
    const spenderKeys = new Set(sales.filter((sale) => sale.fanKey).map((sale) => sale.fanKey));
    const timedSales = sales.filter((sale) => sale.fanKey);
    const msgs = data.messages.filter((message) => message.creatorId === creator.id && Date.parse(message.at) >= bounds.start && Date.parse(message.at) < bounds.end);
    const hasMsgs = data.messages.some((message) => message.creatorId === creator.id);
    const sent = msgs.filter((message) => !message.fromFan);
    const replies = replyMinutes(msgs);
    const active = fansSynced ? fans.filter((fan) => fan.status === "active").length : null;
    const lengths = fans.flatMap((fan) => {
      const sub = fan.subscribedAt ? Date.parse(fan.subscribedAt) : NaN;
      if (!Number.isFinite(sub)) return [];
      const until = fan.status === "active" ? bounds.end : fan.expiresAt ? Date.parse(fan.expiresAt) : NaN;
      if (!Number.isFinite(until) || until < sub) return [];
      return [(until - sub) / DAY_MS];
    });
    const hours = Math.max(1, (bounds.end - bounds.start) / 3_600_000);
    const subsTotal = money((sale) => sale.channel === "subs");
    const messagesCents = money((sale) => sale.channel === "messages");
    const tipsCents = money((sale) => sale.channel === "tips");
    const values: Record<CreatorColumnId, number | null> = {
      subsTotal,
      subsNew: hasTx ? money((sale) => sale.kind === "subscription") : null,
      subsRecurring: hasTx ? money((sale) => sale.kind === "renewal") : null,
      tips: tipsCents,
      messages: messagesCents,
      engagementRatio: total != null && total > 0 ? ((messagesCents ?? 0) + (tipsCents ?? 0)) / total : null,
      posts: money((sale) => sale.channel === "posts"),
      total,
      avgHourly: total != null ? Math.round(total / hours) : null,
      refunds: null,
      contribution: total != null && agencyTotal > 0 ? total / agencyTotal : null,
      ofRanking: latestSnapshotTotal(data.snapshots, "of_ranking", [creator.id], new Date(bounds.end)),
      following: latestSnapshotTotal(data.snapshots, "following", [creator.id], new Date(bounds.end)),
      renewOn: fansSynced && fans.some((fan) => fan.renewAuto != null) ? fans.filter((fan) => fan.status === "active" && fan.renewAuto === true).length : null,
      profileVisitors: snapshotSum(data.snapshots, "profile_visitors", creator.id, bounds.start, bounds.end),
      newSubscribers: newSource ? newAll.size : null,
      renewals: hasTx || (ownData.subEvents ?? []).some((event) => event.type === "renewal") ? renewalKeys({ ...ownData, transactions: data.transactions.filter((tx) => tx.creatorId === creator.id) }, bounds.start, bounds.end).size : null,
      newSubLtv: newSource && hasTx && newAll.size > 0 ? Math.round(newSpend / newAll.size) : null,
      newSubConversion: newSource && hasTx && newAll.size > 0 ? newBuyers / newAll.size : null,
      activeFans: active,
      expiredFans: fansSynced && fans.some((fan) => fan.expiresAt) ? fans.filter((fan) => fan.status === "expired" && fan.expiresAt && Date.parse(fan.expiresAt) >= bounds.start && Date.parse(fan.expiresAt) < bounds.end).length : null,
      totalFans: fansSynced ? fans.length : null,
      avgSubDays: lengths.length > 0 ? Math.round(sumOf(lengths, (value) => value) / lengths.length) : null,
      spenders: hasTx ? spenderKeys.size : null,
      avgPerSpender: hasTx && spenderKeys.size > 0 ? Math.round(sumOf(timedSales, (sale) => pick(sale, query.basis)) / spenderKeys.size) : null,
      avgPerTx: hasTx && sales.length > 0 ? Math.round((total ?? 0) / sales.length) : null,
      avgPerFan: total != null && active != null && active > 0 ? Math.round(total / active) : null,
      replyMinutes: replies.length > 0 ? Math.round(sumOf(replies, (value) => value) / replies.length) : null,
      fansChatted: hasMsgs ? new Set(sent.map((message) => message.fanKey ?? message.threadKey)).size : null,
      messagesSent: hasMsgs ? sent.length : null,
      ppvSent: hasMsgs ? sent.filter((message) => (message.priceCents ?? 0) > 0 && !message.massId).length : null,
    };
    return values;
  };
  const rows = data.creators.map((creator) => {
    const values = build(creator, current, totalAll);
    const before = build(creator, prevBounds, prevTotalAll);
    const changes: Partial<Record<CreatorColumnId, number | null>> = {};
    for (const column of CREATOR_COLUMNS) {
      if (column.id === "ofRanking" || column.id === "following" || column.id === "totalFans") continue;
      changes[column.id] = changeOf(values[column.id], before[column.id]);
    }
    return { creatorId: creator.id, name: creator.name, tag: creator.tag, values, changes };
  });
  const synced = data.earningsSyncedCreatorIds.length > 0 || data.transactions.length > 0;
  return {
    rows,
    cards: {
      creators: data.creators.length,
      messageCents: synced ? sumOf(rows, (row) => row.values.messages ?? 0) : null,
      totalCents: synced ? totalAll : null,
      refundCents: null,
    },
  };
}

/** Minutos desde el primer mensaje del fan hasta la respuesta, por bloque de mensajes del fan. */
export function replyMinutes(messages: readonly InsightMessage[], authorId?: string): number[] {
  const byThread = new Map<string, InsightMessage[]>();
  for (const message of messages) {
    const key = `${message.creatorId}:${message.threadKey}`;
    const list = byThread.get(key) ?? [];
    list.push(message);
    byThread.set(key, list);
  }
  const minutes: number[] = [];
  for (const list of byThread.values()) {
    const ordered = [...list].sort((a, b) => a.at.localeCompare(b.at));
    let index = 0;
    while (index < ordered.length) {
      if (!ordered[index]?.fromFan) {
        index += 1;
        continue;
      }
      const start = ordered[index]!;
      while (index < ordered.length && ordered[index]?.fromFan) index += 1;
      const reply = ordered[index];
      if (!reply) continue;
      if (authorId && reply.authorId !== authorId) continue;
      const delta = (Date.parse(reply.at) - Date.parse(start.at)) / 60_000;
      if (delta >= 0) minutes.push(delta);
    }
  }
  return minutes;
}

// ---------- comparativa diaria ----------

export type DailyRow = {
  day: string;
  partial: boolean;
  totalCents: number | null;
  newSubs: number | null;
  newSubsCents: number | null;
  recurringCents: number | null;
  tipsCents: number | null;
  messagesCents: number | null;
  chatVsSubs: number | null;
  clicks: number | null;
  conversion: number | null;
};

export function dailyRowsOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date): DailyRow[] {
  const all = salesOf(data, cutAt);
  const today = dayKey(now);
  const synced = data.earningsSyncedCreatorIds.length > 0 || data.transactions.length > 0;
  const hasTx = data.transactions.length > 0;
  const newSource = hasNewSubSource(data);
  const ids = data.creators.map((creator) => creator.id);
  return daysBetween(query.from, query.to).filter((day) => dayStart(day).getTime() < cutAt.getTime()).reverse().map((day) => {
    const sales = all.filter((sale) => sale.day === day);
    const money = (filter: (sale: Sale) => boolean) => (synced ? sumOf(sales.filter(filter), (sale) => pick(sale, query.basis)) : null);
    const subs = money((sale) => sale.channel === "subs");
    const msgs = money((sale) => sale.channel === "messages");
    const start = dayStart(day).getTime();
    const end = dayStart(shiftDay(day, 1)).getTime();
    const newSubs = newSource ? newSubKeys(data, start, end).size : null;
    const clickRows = ids.map((id) => snapshotSum(data.snapshots, "link_clicks", id, start, end)).filter((value): value is number => value != null);
    const clicks = clickRows.length > 0 ? sumOf(clickRows, (value) => value) : null;
    return {
      day,
      partial: day >= today,
      totalCents: money(() => true),
      newSubs,
      newSubsCents: hasTx ? money((sale) => sale.kind === "subscription") : null,
      recurringCents: hasTx ? money((sale) => sale.kind === "renewal") : null,
      tipsCents: money((sale) => sale.channel === "tips"),
      messagesCents: msgs,
      chatVsSubs: msgs != null && subs != null && subs > 0 ? msgs / subs : null,
      clicks,
      conversion: clicks != null && clicks > 0 && newSubs != null ? newSubs / clicks : null,
    };
  });
}

// ---------- chatters ----------

export type ChatterRow = {
  userId: string;
  name: string;
  salesCents: number | null;
  ppvSent: number | null;
  ppvBought: number | null;
  conversion: number | null;
  replyMinutes: number | null;
  fansChatted: number | null;
  messagesSent: number | null;
  shiftHours: number | null;
  /** PPV vendidos en el rango: ventas de PPV o masivo atribuidas a esta persona. */
  ppvSold: number | null;
  /** Fans distintos que le compraron algo en el rango. */
  buyers: number | null;
  /** Facturación atribuida entre fans que compraron. */
  avgPerFan: number | null;
  /** Turno habitual: «Mañana · 08:00–16:00», «Tarde · …», «Noche · …» o «Sin turno». */
  shift: string;
  /** Puesto dentro de su turno (1 = mejor). Null sin ventas. */
  shiftRank: number | null;
};

/** Leaderboard: puesto por facturación atribuida (y PPV vendidos para desempatar). */
export type LeaderboardRow = {
  position: number;
  userId: string;
  name: string;
  shift: string;
  self: boolean;
  salesCents: number | null;
  ppvSold: number | null;
  conversion: number | null;
  avgPerFan: number | null;
};

/** on: conectado en turno · late: más de 10 min sin entrar · idle: en turno sin conexión reciente · absent: turno de hoy acabado sin entrar. */
export type ShiftNow = { userId: string; name: string; roleLabel: string; status: "on" | "late" | "idle" | "absent"; label: string };

/** Quién está en turno ahora, quién llega tarde y quién faltó hoy (staff_shift, Europe/Madrid). */
export function shiftsNow(staff: readonly InsightStaff[], now: Date): ShiftNow[] {
  const today = madridParts(now);
  const out: ShiftNow[] = [];
  for (const person of staff) {
    for (const back of [0, 1]) {
      const weekday = (today.weekday - back + 7) % 7;
      const slot = person.week.find((item) => item.weekday === weekday);
      if (!slot || slot.off) continue;
      const window = windowStartingOn(slot, addMadridDays(today, -back));
      if (!window || now.getTime() < window.start.getTime()) continue;
      const status: ShiftStatus = cellStatus(slot, person.lastSeenAt, now);
      const inside = now.getTime() < window.end.getTime();
      if (inside) {
        out.push({ userId: person.id, name: person.name, roleLabel: person.roleLabel, status: status === "on" ? "on" : status === "late" ? "late" : "idle", label: shiftLabel(slot) });
        break;
      }
      if (back === 0 && status === "absent") {
        out.push({ userId: person.id, name: person.name, roleLabel: person.roleLabel, status: "absent", label: shiftLabel(slot) });
        break;
      }
    }
  }
  return out;
}

export function chattersOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date): {
  rows: ChatterRow[];
  series: Array<{ label: string } & Record<string, number | string>>;
  top: Array<{ userId: string; name: string; cents: number }>;
  totalCents: number;
  unattributedCents: number;
  shifts: ShiftNow[];
} {
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  const days = daysBetween(query.from, query.to);
  const names = new Map(data.staff.map((person) => [person.id, person.name]));
  const amount = (row: InsightAttribution) => (query.basis === "gross" ? row.grossCents : Math.round(row.grossCents * OF_NET_SHARE));
  const sales = data.attributions.filter((row) => {
    const at = Date.parse(row.at);
    return at >= start && at < end;
  });
  const msgs = data.messages.filter((message) => {
    const at = Date.parse(message.at);
    return at >= start && at < end;
  });
  const ids = [...new Set([
    ...sales.flatMap((row) => (row.chatterId ? [row.chatterId] : [])),
    ...msgs.flatMap((message) => (message.authorId ? [message.authorId] : [])),
  ])];
  for (const row of sales) if (row.chatterId && row.chatterName && !names.has(row.chatterId)) names.set(row.chatterId, row.chatterName);
  const rows = ids.map((userId) => {
    const mine = sales.filter((row) => row.chatterId === userId);
    const own = msgs.filter((message) => message.authorId === userId && !message.fromFan);
    const ppv = own.filter((message) => (message.priceCents ?? 0) > 0 && !message.massId);
    const bought = ppv.filter((message) => message.purchased === true).length;
    const replies = replyMinutes(msgs, userId);
    const person = data.staff.find((item) => item.id === userId);
    const soldRows = mine.filter((row) => row.kind === "ppv" || row.kind === "mass");
    const ppvSold = soldRows.length > 0 ? soldRows.length : bought > 0 ? bought : own.length > 0 || mine.length > 0 ? 0 : null;
    const buyerKeys = new Set(mine.flatMap((row) => (row.fanKey ? [`${row.creatorId}|${row.fanKey}`] : [])));
    const salesCents = mine.length > 0 ? sumOf(mine, amount) : null;
    return {
      userId,
      name: names.get(userId) ?? userId,
      salesCents,
      ppvSent: own.length > 0 ? ppv.length : null,
      ppvBought: own.length > 0 ? bought : null,
      conversion: ppv.length > 0 && ppvSold != null ? Math.min(1, ppvSold / ppv.length) : null,
      ppvSold,
      buyers: mine.length > 0 ? buyerKeys.size : null,
      avgPerFan: salesCents != null && buyerKeys.size > 0 ? Math.round(salesCents / buyerKeys.size) : null,
      shift: person ? shiftGroupOf(person.week) : "Sin turno",
      shiftRank: null as number | null,
      replyMinutes: replies.length > 0 ? Math.round(sumOf(replies, (value) => value) / replies.length) : null,
      fansChatted: own.length > 0 ? new Set(own.map((message) => message.fanKey ?? message.threadKey)).size : null,
      messagesSent: own.length > 0 ? own.length : null,
      shiftHours: person ? scheduledHours(person.week, query.from, query.to) : null,
    };
  }).sort((a, b) => (b.salesCents ?? -1) - (a.salesCents ?? -1) || (b.ppvSold ?? -1) - (a.ppvSold ?? -1));
  // Ranking por turno: dentro de cada turno, por facturación atribuida.
  const byShift = new Map<string, number>();
  for (const row of rows) {
    if (row.salesCents == null) continue;
    const next = (byShift.get(row.shift) ?? 0) + 1;
    byShift.set(row.shift, next);
    row.shiftRank = next;
  }
  const series = days.map((day) => {
    const row: { label: string } & Record<string, number | string> = { label: day };
    for (const id of ids) row[id] = 0;
    for (const sale of sales) {
      if (!sale.chatterId || dayKey(sale.at) !== day) continue;
      row[sale.chatterId] = Number(row[sale.chatterId] ?? 0) + amount(sale);
    }
    return row;
  });
  const top = rows.filter((row) => (row.salesCents ?? 0) > 0).map((row) => ({ userId: row.userId, name: row.name, cents: row.salesCents ?? 0 }));
  const shifts = shiftsNow(data.staff, now);
  return {
    rows,
    series,
    top,
    totalCents: sumOf(sales, amount),
    unattributedCents: sumOf(sales.filter((row) => !row.chatterId), amount),
    shifts,
  };
}

function shiftLabel(slot: ShiftSlot): string {
  const fmt = (minutes: number | null) => (minutes == null ? "--:--" : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
  return `${fmt(slot.startMinutes)}–${fmt(slot.endMinutes)}`;
}

/** Horas de turno programadas en el rango (según el horario semanal guardado). */
export function scheduledHours(week: readonly ShiftSlot[], from: string, to: string): number | null {
  if (week.every((slot) => slot.off)) return null;
  let minutes = 0;
  for (const day of daysBetween(from, to)) {
    const weekday = madridParts(new Date(dayStart(day).getTime() + 12 * 3_600_000)).weekday;
    const slot = week[weekday];
    if (slot && !slot.off) minutes += durationMinutes(slot);
  }
  return Math.round((minutes / 60) * 10) / 10;
}

// ---------- suscriptores nuevos ----------

export type NewSubsView = {
  count: number | null;
  welcome: { replied: number; waiting: number; avgMinutes: number | null; interactionRate: number | null } | null;
  purchase: { bought: number; notBought: number; ratio: number | null } | null;
  duration: { active: number[]; expired: number[]; buckets: string[] } | null;
  segments: Array<{ id: FanSegmentId; count: number }> | null;
  flow: SubscriberFlow;
};

export const DURATION_BUCKETS = ["< 1 mes", "1–3 meses", "3–6 meses", "6–12 meses", "> 12 meses"];

export function newSubsOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date): NewSubsView {
  const flow = subscriberFlowOf(data, query, cutAt);
  if (!hasNewSubSource(data)) return { count: null, welcome: null, purchase: null, duration: null, segments: null, flow };
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  // Altas: fans de la lista con fecha en el rango y fans de los avisos de suscripción (con su fecha de alta).
  const freshKeys = newSubKeys(data, start, end);
  const byKey = new Map(data.fans.map((fan) => [`${fan.creatorId}|${fan.fanKey}`, fan]));
  const eventAt = new Map<string, string>();
  for (const event of data.subEvents ?? []) {
    if (event.type !== "new") continue;
    const key = `${event.creatorId}|${event.fanKey ?? `aviso:${event.key}`}`;
    const prior = eventAt.get(key);
    if (!prior || event.at < prior) eventAt.set(key, event.at);
  }
  const fresh: InsightFan[] = [...freshKeys].map((key) => {
    const known = byKey.get(key);
    const at = known?.subscribedAt && Date.parse(known.subscribedAt) >= start && Date.parse(known.subscribedAt) < end ? known.subscribedAt : eventAt.get(key) ?? known?.subscribedAt ?? null;
    if (known) return { ...known, subscribedAt: at };
    const creatorId = key.slice(0, key.indexOf("|"));
    const fanKey = key.slice(key.indexOf("|") + 1);
    return { creatorId, fanKey, name: data.fanNames?.[key] ?? null, handle: null, status: "active", subscribedAt: at, expiresAt: null, renewAuto: null, spentCents: null };
  });
  let replied = 0;
  let waiting = 0;
  const minutes: number[] = [];
  const hasMessages = data.messages.length > 0;
  if (hasMessages) {
    for (const fan of fresh) {
      const since = Date.parse(fan.subscribedAt ?? "");
      const thread = data.messages
        .filter((message) => message.creatorId === fan.creatorId && message.fanKey === fan.fanKey && Date.parse(message.at) >= since)
        .sort((a, b) => a.at.localeCompare(b.at));
      const welcome = thread.find((message) => !message.fromFan);
      if (!welcome) continue;
      const answer = thread.find((message) => message.fromFan && message.at >= welcome.at);
      if (answer) {
        replied += 1;
        minutes.push((Date.parse(answer.at) - Date.parse(welcome.at)) / 60_000);
      } else waiting += 1;
    }
  }
  const sales = salesOf(data, cutAt).filter((sale) => sale.channel !== "subs" && sale.fanKey);
  const buyers = new Set(sales.map((sale) => `${sale.creatorId}|${sale.fanKey}`));
  const hasTx = data.transactions.length > 0;
  const bought = fresh.filter((fan) => buyers.has(`${fan.creatorId}|${fan.fanKey}`) || ((fan.spentCents ?? 0) > 0 && !hasTx)).length;
  const knownSpend = fresh.filter((fan) => fan.spentCents != null).length;
  const purchase = hasTx || knownSpend > 0
    ? { bought, notBought: fresh.length - bought, ratio: fresh.length > 0 ? bought / fresh.length : null }
    : null;
  const bucketOf = (days: number) => (days < 30 ? 0 : days < 90 ? 1 : days < 180 ? 2 : days < 365 ? 3 : 4);
  const active = [0, 0, 0, 0, 0];
  const expired = [0, 0, 0, 0, 0];
  let durationKnown = false;
  for (const fan of data.fans) {
    const sub = fan.subscribedAt ? Date.parse(fan.subscribedAt) : NaN;
    if (!Number.isFinite(sub)) continue;
    if (fan.status === "active") {
      active[bucketOf((now.getTime() - sub) / DAY_MS)]! += 1;
      durationKnown = true;
    } else if (fan.expiresAt) {
      const until = Date.parse(fan.expiresAt);
      if (!Number.isFinite(until) || until < sub) continue;
      expired[bucketOf((until - sub) / DAY_MS)]! += 1;
      durationKnown = true;
    }
  }
  const counts = countSegments(fresh, now);
  const anySpend = fresh.some((fan) => fan.spentCents != null);
  return {
    count: fresh.length,
    welcome: hasMessages ? { replied, waiting, avgMinutes: minutes.length > 0 ? Math.round(sumOf(minutes, (value) => value) / minutes.length) : null, interactionRate: replied + waiting > 0 ? replied / (replied + waiting) : null } : null,
    purchase,
    duration: durationKnown ? { active, expired, buckets: DURATION_BUCKETS } : null,
    segments: anySpend ? FAN_SEGMENT_IDS.map((id) => ({ id, count: counts[id] })) : null,
    flow,
  };
}

// ---------- segmentos ----------

export type SegmentFan = {
  creatorId: string;
  creatorName: string;
  fanKey: string;
  name: string;
  handle: string | null;
  spentCents: number | null;
  subscribedAt: string | null;
  status: "active" | "expired";
  segments: FanSegmentId[];
};

export function segmentsOf(data: InsightData, now: Date): { counts: Record<FanSegmentId | "unknown", number> | null; fans: SegmentFan[] } {
  if (data.fansSyncedCreatorIds.length === 0) return { counts: null, fans: [] };
  const names = new Map(data.creators.map((creator) => [creator.id, creator.name]));
  const fans = data.fans.map((fan) => ({
    creatorId: fan.creatorId,
    creatorName: names.get(fan.creatorId) ?? fan.creatorId,
    fanKey: fan.fanKey,
    name: fan.name ?? fan.handle ?? fan.fanKey,
    handle: fan.handle,
    spentCents: fan.spentCents,
    subscribedAt: fan.subscribedAt,
    status: fan.status,
    segments: fanSegments(fan, now),
  })).sort((a, b) => (b.spentCents ?? -1) - (a.spentCents ?? -1));
  return { counts: countSegments(data.fans, now), fans };
}

// ---------- alertas ----------

export type InsightAlert = { kind: "session" | "sync" | "drop" | "whale" | "shift" | "proxy"; level: "alta" | "media"; text: string; action: { label: string; href: string; thread?: { creatorId: string; fanKey: string } } | null };

/**
 * Alertas accionables: bajada de ingresos de una creadora frente al periodo anterior (más del 20 %),
 * fans que gastan mucho (Whale) sin renovación automática, y retrasos de turno.
 */
export function insightAlertsOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date, money: boolean): InsightAlert[] {
  const alerts: InsightAlert[] = [];
  if (money) {
    const { rows } = creatorRowsOf(data, query, cutAt);
    for (const row of rows) {
      const change = row.changes.total;
      if (change != null && change <= -0.2) {
        alerts.push({ kind: "drop", level: change <= -0.4 ? "alta" : "media", text: `${row.name}: los ingresos bajan un ${Math.round(Math.abs(change) * 100)} % frente al periodo anterior.`, action: { label: "Ver rendimiento", href: `/#rendimiento` } });
      }
    }
  }
  const names = new Map(data.creators.map((creator) => [creator.id, creator.name]));
  for (const fan of data.fans) {
    if (fan.status !== "active" || fan.renewAuto !== false) continue;
    if (spendSegmentOf(fan.spentCents) !== "whale") continue;
    alerts.push({ kind: "whale", level: "alta", text: `${names.get(fan.creatorId) ?? fan.creatorId}: ${fan.name ?? fan.handle ?? fan.fanKey} (Whale) tiene la renovación apagada.`, action: { label: "Ir al chat", href: "/mensajes", thread: { creatorId: fan.creatorId, fanKey: fan.fanKey } } });
  }
  for (const shift of chattersOf(data, query, cutAt, now).shifts) {
    if (shift.status === "late") alerts.push({ kind: "shift", level: "media", text: `${shift.name}: lleva más de 10 minutos de retraso (${shift.label}).`, action: { label: "Ver turnos", href: "/administrar?tab=empleados" } });
    if (shift.status === "absent") alerts.push({ kind: "shift", level: "alta", text: `${shift.name}: ausente en su turno (${shift.label}).`, action: { label: "Ver turnos", href: "/administrar?tab=empleados" } });
  }
  return alerts;
}

// ---------- turnos, leaderboard, PPV, segmentos y respuesta ----------

/** Turno habitual según el horario semanal (la hora de entrada más repetida). */
export function shiftGroupOf(week: readonly ShiftSlot[]): string {
  const starts = new Map<number, { n: number; slot: ShiftSlot }>();
  for (const slot of week) {
    if (slot.off || slot.startMinutes == null) continue;
    const prior = starts.get(slot.startMinutes);
    starts.set(slot.startMinutes, { n: (prior?.n ?? 0) + 1, slot });
  }
  const best = [...starts.entries()].sort((a, b) => b[1].n - a[1].n || a[0] - b[0])[0];
  if (!best) return "Sin turno";
  const start = best[0];
  const name = start < 6 * 60 || start >= 22 * 60 ? "Noche" : start < 14 * 60 ? "Mañana" : "Tarde";
  return `${name} · ${shiftLabel(best[1].slot)}`;
}

/**
 * Leaderboard de chatters. Con `selfId` (vista de chatter) solo se ven puesto, nombre y turno de los demás:
 * sus importes, PPV y conversión van a null. Las cifras propias sí salen. Nunca hay totales de agencia.
 */
export function leaderboardOf(rows: readonly ChatterRow[], selfId?: string): LeaderboardRow[] {
  const ranked = rows.filter((row) => row.salesCents != null || (row.ppvSold ?? 0) > 0);
  return ranked.map((row, index) => {
    const self = row.userId === selfId;
    const hide = selfId != null && !self;
    return {
      position: index + 1,
      userId: row.userId,
      name: row.name,
      shift: row.shift,
      self,
      salesCents: hide ? null : row.salesCents,
      ppvSold: hide ? null : row.ppvSold,
      conversion: hide ? null : row.conversion,
      avgPerFan: hide ? null : row.avgPerFan,
    };
  });
}

export type PpvConversion = {
  sent: number | null;
  paid: number | null;
  rate: number | null;
  avgPaidCents: number | null;
  /** De dónde sale «pagados»: la marca de compra del chat o, si el chat no la trae, las ventas de PPV. */
  paidSource: "chat" | "ventas" | null;
};

/**
 * Conversión de PPV en el rango: PPV enviados (mensajes de pago salientes directos, sin masivos), pagados,
 * porcentaje y precio medio pagado (bruto o neto según el selector).
 */
export function ppvConversionOf(data: InsightData, query: InsightQuery, cutAt: Date): PpvConversion {
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  const sentRows = data.messages.filter((message) => {
    const at = Date.parse(message.at);
    return !message.fromFan && (message.priceCents ?? 0) > 0 && !message.massId && at >= start && at < end;
  });
  const sent = data.messages.length > 0 ? sentRows.length : null;
  const price = (cents: number) => (query.basis === "gross" ? cents : Math.round(cents * OF_NET_SHARE));
  const flagged = sentRows.filter((message) => message.purchased != null);
  if (flagged.length > 0) {
    const paidRows = sentRows.filter((message) => message.purchased === true);
    return {
      sent,
      paid: paidRows.length,
      rate: sentRows.length > 0 ? paidRows.length / sentRows.length : null,
      avgPaidCents: paidRows.length > 0 ? Math.round(sumOf(paidRows, (row) => price(row.priceCents ?? 0)) / paidRows.length) : null,
      paidSource: "chat",
    };
  }
  const sales = salesOf(data, cutAt).filter((sale) => sale.at >= start && sale.at < end && (sale.kind === "ppv" || sale.kind === "mass" || (sale.kind === "message" && sale.fanKey)));
  if (sales.length === 0 && !data.transactions.some((tx) => tx.kind === "ppv" || tx.kind === "message")) {
    return { sent, paid: null, rate: null, avgPaidCents: null, paidSource: null };
  }
  return {
    sent,
    paid: sales.length,
    rate: sent != null && sent > 0 ? Math.min(1, sales.length / sent) : null,
    avgPaidCents: sales.length > 0 ? Math.round(sumOf(sales, (sale) => pick(sale, query.basis)) / sales.length) : null,
    paidSource: "ventas",
  };
}

export type SegmentRevenue = Array<{ id: FanSegmentId | "unknown"; fans: number; cents: number | null }>;

/**
 * Fans y facturación del rango por segmento. El segmento es el del gasto total del fan (y New si se suscribió
 * en los últimos 30 días; New se suma a su tramo). «unknown»: fans sin gasto conocido y ventas sin fan identificado.
 */
export function segmentRevenueOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date): SegmentRevenue | null {
  if (data.fansSyncedCreatorIds.length === 0) return null;
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  const counts = countSegments(data.fans, now);
  const segOf = new Map(data.fans.map((fan) => [`${fan.creatorId}|${fan.fanKey}`, fanSegments(fan, now)]));
  const synced = data.earningsSyncedCreatorIds.length > 0 || data.transactions.length > 0;
  const cents: Record<FanSegmentId | "unknown", number> = { whale: 0, top: 0, spender: 0, low: 0, freeloader: 0, new: 0, unknown: 0 };
  for (const sale of salesOf(data, cutAt)) {
    if (sale.at < start || sale.at >= end) continue;
    const value = pick(sale, query.basis);
    const segs = sale.fanKey ? segOf.get(`${sale.creatorId}|${sale.fanKey}`) : undefined;
    const tier = segs?.find((id) => id !== "new");
    if (tier) cents[tier] += value;
    else cents.unknown += value;
    if (segs?.includes("new")) cents.new += value;
  }
  const ids: Array<FanSegmentId | "unknown"> = [...FAN_SEGMENT_IDS, "unknown"];
  return ids.map((id) => ({ id, fans: counts[id], cents: synced ? cents[id] : null }));
}

export type ResponseView = {
  avgMinutes: number | null;
  medianMinutes: number | null;
  replied: number;
  unanswered: Array<{ creatorId: string; creatorName: string; fanKey: string | null; threadKey: string; name: string; waitingMinutes: number; since: string }>;
  unansweredCount: number | null;
};

/**
 * Tiempo de respuesta (del primer mensaje del fan a la respuesta) y chats sin contestar: hilos cuyo último
 * mensaje es del fan. Sale de los chats sincronizados; sin chats es «Sin datos».
 */
export function responseOf(data: InsightData, query: InsightQuery, cutAt: Date, now: Date): ResponseView {
  if (data.messages.length === 0) return { avgMinutes: null, medianMinutes: null, replied: 0, unanswered: [], unansweredCount: null };
  const { start, end } = rangeBounds(query.from, query.to, cutAt);
  const inRange = data.messages.filter((message) => {
    const at = Date.parse(message.at);
    return at >= start && at < end;
  });
  const minutes = replyMinutes(inRange).sort((a, b) => a - b);
  const names = new Map(data.creators.map((creator) => [creator.id, creator.name]));
  const fanName = new Map(data.fans.map((fan) => [`${fan.creatorId}|${fan.fanKey}`, fan.name ?? fan.handle ?? null]));
  const last = new Map<string, InsightMessage>();
  for (const message of data.messages) {
    if (Date.parse(message.at) > now.getTime()) continue;
    const key = `${message.creatorId}|${message.threadKey}`;
    const prior = last.get(key);
    if (!prior || prior.at < message.at) last.set(key, message);
  }
  const unanswered = [...last.values()]
    .filter((message) => message.fromFan && Date.parse(message.at) >= start)
    .map((message) => ({
      creatorId: message.creatorId,
      creatorName: names.get(message.creatorId) ?? message.creatorId,
      fanKey: message.fanKey,
      threadKey: message.threadKey,
      name: (message.fanKey ? fanName.get(`${message.creatorId}|${message.fanKey}`) ?? data.fanNames?.[`${message.creatorId}|${message.fanKey}`] : null) ?? message.fanKey ?? message.threadKey,
      waitingMinutes: Math.max(0, Math.round((now.getTime() - Date.parse(message.at)) / 60_000)),
      since: message.at,
    }))
    .sort((a, b) => b.waitingMinutes - a.waitingMinutes);
  const median = minutes.length === 0 ? null : minutes.length % 2 === 1 ? minutes[(minutes.length - 1) / 2]! : (minutes[minutes.length / 2 - 1]! + minutes[minutes.length / 2]!) / 2;
  return {
    avgMinutes: minutes.length > 0 ? Math.round(sumOf(minutes, (value) => value) / minutes.length) : null,
    medianMinutes: median == null ? null : Math.round(median),
    replied: minutes.length,
    unanswered: unanswered.slice(0, 25),
    unansweredCount: unanswered.length,
  };
}

export { isNewFan };

// ---------- cifras exactas de OnlyFans (Estadísticas > Estado de cuenta) ----------

const EARN_CHANNEL: Record<string, Channel> = {
  subscription: "subs",
  renewal: "subs",
  message: "messages",
  ppv: "messages",
  tip: "tips",
  post: "posts",
  stream: "streams",
  referral: "referrals",
};

/** Canal de una clave de gráfico de OnlyFans (`subscribes`, `tips_chat`, `chat_messages`, `stream`…). */
export function statChannelOf(rawKind: string): Channel | "total" | null {
  const key = rawKind.toLowerCase();
  if (key === "total" || key === "all") return "total";
  if (/stream/.test(key)) return "streams";
  if (/^ref/.test(key)) return "referrals";
  if (/^subscri/.test(key)) return "subs";
  if (/^tip/.test(key)) return "tips";
  if (/message/.test(key)) return "messages";
  if (/^post/.test(key)) return "posts";
  return EARN_CHANNEL[key] ?? null;
}

export type ExactMoney = { total: number | null; byChannel: Partial<Record<Channel, number>>; capturedAt: string };

/**
 * Lo que OnlyFans dice para una creadora y ese periodo exacto (neto o bruto), sin cálculos propios.
 * Los subtipos (`tips_chat`) no se suman si viene el tipo padre (`tips`).
 */
export function exactMoneyFor(data: InsightData, creatorId: string, from: string, to: string, basis: Basis): ExactMoney | null {
  const prefix = `earn.${basis === "gross" ? "gross" : "net"}.`;
  const rows = (data.statValues ?? []).filter((row) => row.creatorId === creatorId && row.startDay === from && row.endDay === to && row.key.startsWith(prefix));
  if (rows.length === 0) return null;
  const kinds = new Map(rows.map((row) => [row.key.slice(prefix.length), row]));
  const byChannel: Partial<Record<Channel, number>> = {};
  let total: number | null = null;
  for (const [kind, row] of kinds) {
    const channel = statChannelOf(kind);
    if (!channel) continue;
    if (channel === "total") {
      total = row.value;
      continue;
    }
    if ([...kinds.keys()].some((other) => other !== kind && kind.startsWith(`${other}_`))) continue;
    byChannel[channel] = (byChannel[channel] ?? 0) + row.value;
  }
  const channels = Object.values(byChannel);
  if (total == null && channels.length > 0) total = channels.reduce((sum, value) => sum + (value ?? 0), 0);
  const capturedAt = rows.map((row) => row.capturedAt).sort().at(-1) ?? "";
  return { total, byChannel, capturedAt };
}

/** Suma de las creadoras solo si TODAS tienen la lectura de OnlyFans de ese periodo exacto; si falta una, null. */
export function exactMoneyOf(data: InsightData, from: string, to: string, basis: Basis): ExactMoney | null {
  if (data.creators.length === 0) return null;
  const per = data.creators.map((creator) => exactMoneyFor(data, creator.id, from, to, basis));
  if (per.some((item) => item == null || item.total == null)) return null;
  const byChannel: Partial<Record<Channel, number>> = {};
  for (const item of per) for (const [channel, value] of Object.entries(item!.byChannel)) byChannel[channel as Channel] = (byChannel[channel as Channel] ?? 0) + (value ?? 0);
  return {
    total: per.reduce((sum, item) => sum + (item!.total ?? 0), 0),
    byChannel,
    capturedAt: per.map((item) => item!.capturedAt).sort()[0] ?? "",
  };
}

/** Última cifra con nombre de OnlyFans para una creadora (saldos, ranking, visitantes…), del periodo exacto si lo hay. */
export function statValueOf(data: InsightData, creatorId: string, key: string, from?: string, to?: string): InsightStatValue | null {
  const rows = (data.statValues ?? []).filter((row) => row.creatorId === creatorId && row.key === key);
  const exact = from && to ? rows.filter((row) => row.startDay === from && row.endDay === to) : rows;
  return [...exact].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt)).at(-1) ?? null;
}

export type OfStatsRow = {
  creatorId: string;
  creatorName: string;
  /** Periodo que leyó OnlyFans. `exact` = coincide con el rango elegido. */
  period: { startDay: string; endDay: string; exact: boolean } | null;
  net: ExactMoney | null;
  gross: ExactMoney | null;
  balance: { current: number | null; pending: number | null };
  ranking: number | null;
  visitors: { total: number | null; guest: number | null; user: number | null; durationTotal: number | null; durationGuest: number | null; durationUser: number | null };
  /** Principales países de Reach > Visitantes de perfil (invitados / usuarios / total), tal cual. */
  countries: StatCountry[];
  capturedAt: string | null;
};

export type StatCountry = { country: string; guest: number | null; user: number | null; total: number | null };

/** La pantalla Estado de cuenta + Visitantes de perfil por creadora, tal cual la da OnlyFans. */
export function ofStatsOf(data: InsightData, query: InsightQuery): OfStatsRow[] {
  return data.creators.map((creator) => {
    const own = (data.statValues ?? []).filter((row) => row.creatorId === creator.id && row.key.startsWith("earn."));
    const exactNet = exactMoneyFor(data, creator.id, query.from, query.to, "net");
    // Si no hay lectura del rango exacto, se enseña la última que haya, marcada con su periodo.
    const latest = [...own].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt)).at(-1) ?? null;
    const period = exactNet
      ? { startDay: query.from, endDay: query.to, exact: true }
      : latest ? { startDay: latest.startDay, endDay: latest.endDay, exact: false } : null;
    const from = period?.startDay;
    const to = period?.endDay;
    const visitor = (key: string) => (statValueOf(data, creator.id, key, query.from, query.to) ?? statValueOf(data, creator.id, key))?.value ?? null;
    const ranking = statValueOf(data, creator.id, "of_ranking")?.value
      ?? (() => {
        const snap = data.snapshots.filter((row) => row.creatorId === creator.id && row.metric === "of_ranking").sort((a, b) => a.takenAt.localeCompare(b.takenAt)).at(-1);
        return snap ? snap.value / 100 : null;
      })();
    return {
      creatorId: creator.id,
      creatorName: creator.name,
      period,
      net: from && to ? exactMoneyFor(data, creator.id, from, to, "net") : null,
      gross: from && to ? exactMoneyFor(data, creator.id, from, to, "gross") : null,
      balance: { current: statValueOf(data, creator.id, "balance.current")?.value ?? null, pending: statValueOf(data, creator.id, "balance.pending")?.value ?? null },
      ranking,
      visitors: {
        total: visitor("visitors.total"),
        guest: visitor("visitors.guest"),
        user: visitor("visitors.user"),
        durationTotal: visitor("visitors.duration.total"),
        durationGuest: visitor("visitors.duration.guest"),
        durationUser: visitor("visitors.duration.user"),
      },
      countries: (() => {
        const row = statValueOf(data, creator.id, "visitors.countries", query.from, query.to) ?? statValueOf(data, creator.id, "visitors.countries");
        return Array.isArray(row?.payload) ? (row.payload as StatCountry[]).slice(0, 20) : [];
      })(),
      capturedAt: latest?.capturedAt ?? null,
    };
  });
}
