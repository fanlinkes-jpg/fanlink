/**
 * Lectura de ingresos y fans a partir de JSON o del DOM.
 *
 * Fragilidad: no hay un contrato firmado. Se aceptan nombres de campo
 * habituales (date, subscriptions, tips, messages, posts, subscribedOnData,
 * totalSumm). Si OnlyFans los cambia, la sincronización queda vacía y la
 * razón dice «página cambiada». Si la página no ha pedido el JSON todavía,
 * la razón dice «sin datos todavía». Una lista reconocida y vacía no es un
 * error. No se copian otros campos.
 */

export type EarningKind = "total" | "subscription" | "tip" | "message" | "post" | "stream" | "referral";

export type EarningRow = {
  day: string;
  kind: EarningKind;
  amountCents: number;
  currency: string;
};

export type FanStatus = "active" | "expired";

export type TxKind = "subscription" | "renewal" | "tip" | "message" | "post" | "stream" | "referral";

export type TransactionRow = {
  txKey: string;
  occurredAt: string;
  grossCents: number;
  netCents: number | null;
  kind: TxKind;
  fanKey: string | null;
  currency: string;
};

export type FanRow = {
  fanKey: string;
  ofUserId: string | null;
  handle: string | null;
  displayName: string | null;
  subscribedAt: string | null;
  status: FanStatus;
  spentCents: number | null;
  /** Null si la página no dice si la renovación sigue activa. */
  renewAuto: boolean | null;
  expiresAt: string | null;
};

export type DomEarning = { day: string; kind: string; amount: string; currency: string };
export type DomFan = {
  id: string;
  handle: string;
  name: string;
  subscribed: string;
  status: string;
  spent: string;
};

const KIND_KEYS: Record<string, EarningKind> = {
  total: "total",
  net: "total",
  gross: "total",
  amount: "total",
  earnings: "total",
  subscription: "subscription",
  subscriptions: "subscription",
  subscribes: "subscription",
  subs: "subscription",
  tip: "tip",
  tips: "tip",
  message: "message",
  messages: "message",
  chat: "message",
  ppv: "message",
  chat_messages: "message",
  post: "post",
  posts: "post",
};

const DATE_KEYS = ["date", "day", "time", "period", "from", "timestamp", "startDate", "start", "label", "x"];
const LIST_KEYS = ["list", "earnings", "rows", "items", "data", "chart", "subscribers", "users", "response", "payload", "result", "points", "values", "series", "days", "graph", "entries", "records"];
const SECRET = /password|token|cookie|secret|sess|authorization|csrf/i;

export type SectionOutcome = "ok" | "empty" | "changed" | "pending";

const OUTCOME_RANK: Record<SectionOutcome, number> = { pending: 0, empty: 1, changed: 2, ok: 3 };

/**
 * Varias respuestas de la misma sección se suman así: un cuerpo entendido
 * gana; un cuerpo que no se entiende no queda tapado por una lista vacía previa.
 */
export function preferOutcome(current: SectionOutcome, next: SectionOutcome): SectionOutcome {
  return OUTCOME_RANK[next] > OUTCOME_RANK[current] ? next : current;
}

const EMPTY_LIST_KEYS = [
  "list",
  "items",
  "data",
  "rows",
  "chart",
  "subscribers",
  "users",
  "chats",
  "messages",
  "transactions",
  "history",
  "operations",
  "earnings",
  "chartAmount",
];

/** Lista presente y sin filas. Un objeto sin esas claves no cuenta como vacío. */
export function isRecognizedEmpty(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const lists = EMPTY_LIST_KEYS.filter((key) => Array.isArray(record[key]));
  if (lists.length === 0) return false;
  return lists.every((key) => (record[key] as unknown[]).length === 0);
}

export function outcomeFromParsed(rowCount: number, payload: unknown): SectionOutcome {
  if (rowCount > 0) return "ok";
  if (isRecognizedEmpty(payload)) return "empty";
  return "changed";
}

/**
 * Resultado de una respuesta de ingresos. Una lista de movimientos vacía no prueba que no haya ingresos:
 * solo el gráfico (`/chart`) vacío es un cero real. Sin gráfico visto sigue «sin datos todavía», no un $0.
 */
export function earningsOutcomeFor(path: string | null, rowCount: number, payload: unknown): SectionOutcome {
  const base = outcomeFromParsed(rowCount, payload);
  if (base === "empty" && !/\/chart/i.test(path ?? "")) return "pending";
  return base;
}

export function sectionFailure(label: string, outcome: SectionOutcome): string | null {
  switch (outcome) {
    case "ok":
    case "empty":
      return null;
    case "changed":
      return `página cambiada (${label})`;
    case "pending":
      return `sin datos todavía (${label})`;
    default: {
      const never: never = outcome;
      return never;
    }
  }
}

function isApiPath(path: string): boolean {
  return path.includes("/api2/") || path.includes("/api/");
}

/** Saldos y el HTML de la pantalla no son el gráfico ni los movimientos. */
function isEarningsDataPath(path: string): boolean {
  if (/\/payouts\/(balances|balance|check-receive|requests|cards|bank)/.test(path)) return false;
  if (path.includes("/earnings")) return true;
  if (path.includes("/payouts/transactions")) return true;
  if (/\/statements\/(chart|transactions|earnings)/.test(path)) return true;
  return false;
}

function isFansDataPath(path: string): boolean {
  return path.includes("subscriber") || path.includes("/fans");
}

export function classifyJsonPath(url: string): "earnings" | "fans" | "other" {
  let path = "";
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return "other";
  }
  if (!isApiPath(path)) return "other";
  if (isEarningsDataPath(path)) return "earnings";
  if (isFansDataPath(path)) return "fans";
  return "other";
}

const TX_KINDS: Record<string, TxKind> = {
  subscription: "subscription",
  subscribe: "subscription",
  subscriptions: "subscription",
  new_subscription: "subscription",
  renewal: "renewal",
  renew: "renewal",
  recurring: "renewal",
  tip: "tip",
  tips: "tip",
  message: "message",
  messages: "message",
  ppv: "message",
  chat: "message",
  post: "post",
  posts: "post",
  stream: "stream",
  streaming: "stream",
  referral: "referral",
  ref: "referral",
};

/**
 * Tipo del movimiento: el campo `type`/`kind`/`source` si es de los conocidos; si no, el texto de `type` o
 * `description` («Payment for message from …», «Tip from …», «Subscription …»). Sin pista clara no se adivina.
 */
function txKindOf(record: Record<string, unknown>): TxKind | null {
  const raw = String(record.type ?? record.kind ?? record.source ?? "").toLowerCase().trim();
  const exact = TX_KINDS[raw] ?? TX_KINDS[raw.replace(/[\s-]+/g, "_")];
  if (exact) return exact;
  const text = `${raw} ${typeof record.description === "string" ? record.description.toLowerCase() : ""}`;
  if (/renew|recurr/.test(text)) return "renewal";
  if (/subscri/.test(text)) return "subscription";
  if (/\btips?\b|tipped/.test(text)) return "tip";
  if (/message|chat|ppv/.test(text)) return "message";
  if (/\bposts?\b|media/.test(text)) return "post";
  if (/stream|live/.test(text)) return "stream";
  if (/referr/.test(text)) return "referral";
  return null;
}

export function parseTransactions(value: unknown, now = new Date()): TransactionRow[] {
  const rows: TransactionRow[] = [];
  walkTransactions(value, rows, 0, now);
  return dedupeTransactions(rows);
}

export function parseEarningsJson(value: unknown, now = new Date(), hint: EarningsHint = {}): EarningRow[] {
  const rows: EarningRow[] = [];
  walkEarnings(value, "USD", rows, 0, chartKindOf(hint.by));
  return dedupeEarnings(withoutDoubleTips(rows).filter((row) => dayOk(row.day, now)));
}

/** Clave del bloque del gráfico de la que salió cada fila (solo para los tips). */
const rowBlock = new WeakMap<EarningRow, string>();

/**
 * La variante agregada trae `tips` (el total de propinas) y, a veces, su desglose `tips_post`, `tips_profile`, `tips_chat`.
 * Todos son el tipo «tip» y se sumarían el mismo día: las propinas saldrían dobles. Si viene el bloque `tips`/`tip`, mandan
 * ellos y el desglose se descarta; si solo vienen las partes, se suman (son partes de un mismo total). Sin probar contra OnlyFans.
 */
function withoutDoubleTips(rows: EarningRow[]): EarningRow[] {
  const blocks = rows.map((row) => rowBlock.get(row));
  const hasTotalTips = blocks.some((block) => block === "tips" || block === "tip");
  if (!hasTotalTips) return rows;
  return rows.filter((_, index) => !blocks[index]?.startsWith("tips_"));
}

/**
 * `keepPerformers`: en las listas de suscriptores un fan que también es creadora sigue siendo un suscriptor y cuenta
 * (OnlyFans la incluye en su total). En Seguidos las filas `isPerformer` son otras creadoras y se siguen descartando.
 * `isAuth` (la propia cuenta) siempre queda fuera.
 */
export type FanParseOptions = { keepPerformers?: boolean };

export function parseFansJson(value: unknown, now = new Date(), opts: FanParseOptions = {}): FanRow[] {
  const rows: FanRow[] = [];
  walkFans(value, rows, 0, now, opts);
  return dedupeFans(rows).slice(0, 5000);
}

export function parseEarningsDom(items: unknown, now = new Date()): EarningRow[] {
  if (!Array.isArray(items)) return [];
  const rows: EarningRow[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const day = dayOf(record.day);
    const kind = KIND_KEYS[String(record.kind ?? "").toLowerCase()];
    const amount = cents(record.amount);
    if (!day || !kind || amount == null || !dayOk(day, now)) continue;
    const currency = clean(record.currency, 8)?.toUpperCase() ?? "USD";
    rows.push({ day, kind, amountCents: amount, currency });
  }
  return dedupeEarnings(rows);
}

export function parseFansDom(items: unknown, now = new Date()): FanRow[] {
  if (!Array.isArray(items)) return [];
  const rows: FanRow[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const row = fanFrom({
      id: record.id,
      username: record.handle,
      name: record.name,
      subscribedAt: record.subscribed,
      status: record.status,
      spent: record.spent,
    }, now);
    if (row) rows.push(row);
  }
  return dedupeFans(rows).slice(0, 5000);
}

export type TxCursor = { at: string; key: string };

/** Misma hora y otra clave sigue siendo un movimiento nuevo. La clave ya vista, no. */
export function isAfterTxCursor(
  row: { occurredAt: string; txKey: string },
  cursor: TxCursor | null,
): boolean {
  if (!cursor?.at) return true;
  if (row.occurredAt > cursor.at) return true;
  if (row.occurredAt < cursor.at) return false;
  return row.txKey !== cursor.key;
}

/** Los 400 más antiguos todavía no guardados. El cursor solo llega hasta el último de ese tramo. */
export function takeContiguousTransactions<T extends { occurredAt: string; txKey: string }>(
  rows: T[],
  cursor: TxCursor | null,
  cap = 400,
): T[] {
  return rows
    .filter((row) => isAfterTxCursor(row, cursor))
    .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.txKey.localeCompare(right.txKey))
    .slice(0, cap);
}

export function readFailureReason(input: {
  redirected: boolean;
  wantEarnings: boolean;
  earnings: SectionOutcome;
  fans: SectionOutcome;
  jsonPaths: string[];
}): string | null {
  if (input.redirected) return withPaths("redirigido a login", input.jsonPaths);
  const parts: string[] = [];
  if (input.wantEarnings) {
    const earnings = sectionFailure("ingresos", input.earnings);
    if (earnings) parts.push(earnings);
  }
  const fans = sectionFailure("fans", input.fans);
  if (fans) parts.push(fans);
  if (!parts.length) return null;
  return withPaths(parts.join(". "), input.jsonPaths);
}

export function chartEarnings(rows: EarningRow[]): Array<{ day: string; amountCents: number }> {
  const days = new Map<string, { parts: number; total: number }>();
  for (const row of rows) {
    const slot = days.get(row.day) ?? { parts: 0, total: 0 };
    if (row.kind === "total") slot.total += row.amountCents;
    else slot.parts += row.amountCents;
    days.set(row.day, slot);
  }
  return [...days.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([day, slot]) => ({ day, amountCents: slot.parts > 0 ? slot.parts : slot.total }));
}

/**
 * Gráfico de ingresos de OnlyFans (`GET /api2/v2/earnings/chart?by=…`, forma publicada):
 * `{ chartAmount: [{ date, count }], chartCount: [{ date, count }], total, gross, delta }`.
 * `chartAmount[].count` son dólares del día; `chartCount` es un número de operaciones y no se suma como dinero.
 * La variante agregada trae un bloque así por tipo: `{ total: {…}, subscribes: {…}, tips: {…}, chat_messages: {…}, post: {…}, stream: {…} }`.
 * El tipo sale del parámetro `by` de la petición o de la clave que envuelve el bloque.
 */
export type EarningsHint = { by?: string | null };

const CHART_TYPES: Record<string, EarningKind> = {
  total: "total",
  subscribes: "subscription",
  subscriptions: "subscription",
  subscription: "subscription",
  tips: "tip",
  tip: "tip",
  tips_post: "tip",
  tips_profile: "tip",
  tips_chat: "tip",
  chat_messages: "message",
  messages: "message",
  message: "message",
  post: "post",
  posts: "post",
  stream: "stream",
  streams: "stream",
  ref: "referral",
  referral: "referral",
  referrals: "referral",
};

export function chartKindOf(by: string | null | undefined): EarningKind | null {
  if (!by) return null;
  return CHART_TYPES[by.trim().toLowerCase()] ?? null;
}

function chartRows(record: Record<string, unknown>, kind: EarningKind, currency: string, rows: EarningRow[]): boolean {
  const chart = record.chartAmount;
  if (!Array.isArray(chart)) return false;
  const points: Array<{ day: string; cents: number }> = [];
  for (const item of chart.slice(0, 400)) {
    if (!item || typeof item !== "object") continue;
    // Punto como par `[fecha, importe]` (lo que ya mira dateShapeOfBody en point[0]). Sin probar contra OnlyFans.
    const point = (Array.isArray(item) ? { date: item[0], count: item[1] } : item) as Record<string, unknown>;
    const day = DATE_KEYS.map((key) => chartDayOf(point[key])).find((value) => value != null) ?? null;
    const amount = cents(point.count ?? point.amount ?? point.value);
    if (day && amount != null) points.push({ day, cents: amount });
  }
  // OnlyFans manda `total` (neto) y `gross` del periodo. Si la suma del gráfico es el neto, se lleva a bruto con esa razón;
  // si ya es el bruto, la razón es 1. Sin `gross` se guarda tal cual.
  const sum = points.reduce((total, point) => total + point.cents, 0);
  const gross = cents(record.gross);
  const factor = gross != null && gross > 0 && sum > 0 ? gross / sum : 1;
  for (const point of points) rows.push({ day: point.day, kind, amountCents: Math.round(point.cents * factor), currency });
  return true;
}

function walkEarnings(value: unknown, currency: string, rows: EarningRow[], depth: number, kind: EarningKind | null = null): void {
  if (!value || typeof value !== "object" || depth > 6 || rows.length > 2000) return;
  if (Array.isArray(value)) {
    if (value.length === 2 && dayOf(value[0]) && cents(value[1]) != null) {
      walkEarnings({ date: value[0], total: value[1] }, currency, rows, depth + 1, kind);
      return;
    }
    for (const item of value.slice(0, 120)) walkEarnings(item, currency, rows, depth + 1, kind);
    return;
  }
  const record = value as Record<string, unknown>;
  const nextCurrency = clean(record.currency, 8)?.toUpperCase() ?? currency;
  if (chartRows(record, kind ?? "total", nextCurrency, rows)) return;
  pushEarningPoint(record, nextCurrency, rows);
  for (const [key, child] of Object.entries(record)) {
    if (SECRET.test(key)) continue;
    const typed = CHART_TYPES[key.toLowerCase()];
    if (typed && child && typeof child === "object") {
      const before = rows.length;
      walkEarnings(child, nextCurrency, rows, depth + 1, typed);
      const block = key.toLowerCase();
      if (typed === "tip") for (let index = before; index < rows.length; index += 1) rowBlock.set(rows[index]!, block);
      continue;
    }
    if (LIST_KEYS.includes(key)) {
      walkEarnings(child, nextCurrency, rows, depth + 1, kind);
      continue;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
      if (child && typeof child === "object" && !Array.isArray(child)) {
        walkEarnings({ date: key, ...(child as Record<string, unknown>) }, nextCurrency, rows, depth + 1, kind);
      } else if (typeof child === "number" || typeof child === "string") {
        walkEarnings({ date: key, total: child }, nextCurrency, rows, depth + 1, kind);
      }
    }
  }
}

const KIND_PRIORITY: Array<{ kind: EarningKind; keys: string[] }> = [
  { kind: "subscription", keys: ["subscriptions", "subscription", "subscribes", "subs"] },
  { kind: "tip", keys: ["tips", "tip"] },
  { kind: "message", keys: ["messages", "message", "chat_messages", "chat", "ppv"] },
  { kind: "post", keys: ["posts", "post"] },
  { kind: "total", keys: ["total", "gross", "amount", "earnings", "sum", "value", "summ", "income", "totalAmount", "totalSumm", "chartAmount", "net"] },
];

function pushEarningPoint(record: Record<string, unknown>, currency: string, rows: EarningRow[]): void {
  const day = DATE_KEYS.map((key) => chartDayOf(record[key])).find((value) => value != null) ?? null;
  if (!day) return;
  for (const group of KIND_PRIORITY) {
    for (const key of group.keys) {
      if (!(key in record)) continue;
      const amount = cents(record[key]);
      if (amount == null) continue;
      rows.push({ day, kind: group.kind, amountCents: amount, currency });
      break;
    }
  }
}

function walkFans(value: unknown, rows: FanRow[], depth: number, now: Date, opts: FanParseOptions): void {
  if (!value || typeof value !== "object" || depth > 4 || rows.length > 5000) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 5000)) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const row = fanFrom(item as Record<string, unknown>, now, opts);
        if (row) rows.push(row);
      }
    }
    return;
  }
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if (SECRET.test(key)) continue;
    if (LIST_KEYS.includes(key) || key === "list") walkFans(child, rows, depth + 1, now, opts);
  }
}

const FAN_DATA_KEYS = new Set(["subscribedOnData", "subscribedByData"]);

function hasFanIdentity(record: Record<string, unknown>): boolean {
  return Boolean(clean(record.username, 80) ?? clean(record.handle, 80) ?? clean(record.name, 80) ?? clean(record.displayName, 80) ?? numericId(record.id) ?? numericId(record.userId));
}

/**
 * Una fila envuelta: la persona va dentro de un objeto hijo y fuera quedan solo los datos de la suscripción.
 * Se desenvuelve solo si la fila de fuera no tiene username ni nombre y UN hijo (no subscribedOn/ByData) sí trae identidad.
 * No se adivinan nombres de clave: sirve la que sea. Los datos de suscripción de fuera se conservan.
 */
export function unwrapFanRecord(record: Record<string, unknown>): Record<string, unknown> {
  if (clean(record.username, 80) ?? clean(record.handle, 80) ?? clean(record.name, 80) ?? clean(record.displayName, 80)) return record;
  const children = Object.entries(record).filter(([key, child]) => !FAN_DATA_KEYS.has(key) && !SECRET.test(key) && nestedRecord(child) != null && hasFanIdentity(nestedRecord(child)!));
  if (children.length !== 1) return record;
  const [wrapperKey, inner] = children[0]!;
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key !== wrapperKey && (FAN_DATA_KEYS.has(key) || /^(subscribed|expire|isAuth)/i.test(key))) rest[key] = value;
  }
  // Un null o undefined de la fila interior (p. ej. subscribedOnData: null) no pisa el dato de fuera.
  const merged: Record<string, unknown> = { ...rest };
  for (const [key, value] of Object.entries(nestedRecord(inner) as Record<string, unknown>)) {
    if ((value === null || value === undefined) && merged[key] != null) continue;
    merged[key] = value;
  }
  return merged;
}

/** Nombre de la clave que envuelve a la persona, si la hay. Solo para el log (la clave, nunca un valor). */
export function fanWrapperKey(record: Record<string, unknown>): string | null {
  if (unwrapFanRecord(record) === record) return null;
  return Object.entries(record).find(([key, child]) => !FAN_DATA_KEYS.has(key) && !SECRET.test(key) && nestedRecord(child) != null && hasFanIdentity(nestedRecord(child)!))?.[0] ?? null;
}

/** La propia cuenta (`isAuth`): true, "true" o 1. Otros valores no cuentan. */
export function isAuthFlag(value: unknown): boolean {
  return value === true || value === 1 || (typeof value === "string" && /^(true|1)$/i.test(value.trim()));
}

function fanFrom(rawRecord: Record<string, unknown>, now: Date, opts: FanParseOptions = {}): FanRow | null {
  const record = unwrapFanRecord(rawRecord);
  const nested = nestedRecord(record.subscribedOnData) ?? nestedRecord(record.subscribedByData);
  const handle = clean(record.username, 80) ?? clean(record.handle, 80) ?? clean(nested?.username, 80);
  const displayName = clean(record.name, 80) ?? clean(record.displayName, 80);
  const ofUserId = numericId(record.id) ?? numericId(record.userId);
  if (!handle && !displayName && !ofUserId) return null;
  if (isAuthFlag(record.isAuth) || (record.isPerformer === true && !opts.keepPerformers)) return null;
  const subscribedAt =
    iso(record.subscribedAt) ??
    iso(record.subscribeAt) ??
    iso(nested?.subscribedAt) ??
    iso(nested?.subscribeAt) ??
    iso(nested?.startDate);
  const spent =
    cents(record.spent) ??
    cents(record.totalSumm) ??
    cents(record.totalSpent) ??
    cents(nested?.totalSumm) ??
    cents(nested?.spent);
  const status = fanStatus(record, nested, now);
  const fanKey = (ofUserId ?? handle ?? displayName ?? "").toLowerCase();
  if (!fanKey) return null;
  return {
    fanKey: fanKey.slice(0, 80),
    ofUserId,
    handle: handle ? handle.replace(/^@+/, "") : null,
    displayName,
    subscribedAt,
    status,
    spentCents: spent,
    renewAuto: boolOrNull(nested?.autoRenew ?? nested?.renewedAuto ?? nested?.isAutoRenew ?? nested?.subscribedOnAutoprolong ?? nested?.subscribedByAutoprolong ?? nested?.autoprolong ?? record.autoRenew ?? record.subscribedOnAutoprolong ?? record.subscribedByAutoprolong),
    expiresAt:
      iso(record.expiredAt) ??
      iso(record.expireDate) ??
      iso(nested?.expiredAt) ??
      iso(nested?.expireDate) ??
      iso(nested?.expiredDate),
  };
}

function walkTransactions(value: unknown, rows: TransactionRow[], depth: number, now: Date): void {
  if (!value || typeof value !== "object" || depth > 4 || rows.length > 400) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 2000)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = transactionFrom(item as Record<string, unknown>, now);
      if (row) rows.push(row);
    }
    return;
  }
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if (SECRET.test(key)) continue;
    if (key === "transactions" || key === "history" || key === "operations" || key === "list" || key === "data" || key === "items") {
      walkTransactions(child, rows, depth + 1, now);
    }
  }
}

function transactionFrom(record: Record<string, unknown>, now: Date): TransactionRow | null {
  const txKey = numericId(record.id) ?? clean(record.id, 80);
  const kind = txKindOf(record);
  const gross = cents(record.amount ?? record.gross ?? record.total ?? record.value);
  const occurredAt = isoStamp(record.createdAt ?? record.created_at ?? record.date ?? record.time);
  if (!txKey || !kind || gross == null || !occurredAt || !dayOk(occurredAt.slice(0, 10), now)) return null;
  const user = nestedRecord(record.user) ?? nestedRecord(record.fan) ?? nestedRecord(record.fromUser);
  const fanKey = numericId(user?.id) ?? (clean(user?.username, 80)?.replace(/^@+/, "") ?? null);
  return {
    txKey: txKey.slice(0, 80),
    occurredAt,
    grossCents: gross,
    netCents: cents(record.net ?? record.netAmount ?? record.payout),
    kind,
    fanKey,
    currency: clean(record.currency, 8)?.toUpperCase() ?? "USD",
  };
}

function dedupeTransactions(rows: TransactionRow[]): TransactionRow[] {
  const map = new Map<string, TransactionRow>();
  for (const row of rows) map.set(row.txKey, row);
  return [...map.values()];
}

function boolOrNull(value: unknown): boolean | null {
  if (value === true || value === false) return value;
  return null;
}

function isoStamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 1_000_000_000) {
    const millis = value > 10_000_000_000 ? value : value * 1000;
    const date = new Date(millis);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString();
  }
  if (typeof value !== "string") return null;
  const match = value.match(/\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)?/);
  if (!match) return null;
  const date = new Date(match[0].length === 10 ? `${match[0]}T00:00:00.000Z` : match[0]);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function fanStatus(
  record: Record<string, unknown>,
  nested: Record<string, unknown> | null,
  now: Date,
): FanStatus {
  if (record.subscribedByExpire === true || record.subscribedOnExpiredNow === true || record.isExpired === true) {
    return "expired";
  }
  const label = String(record.status ?? nested?.status ?? "").toLowerCase();
  if (label === "expired" || label === "expirado" || label === "inactive") return "expired";
  const expire = dayOf(record.expiredAt) ?? dayOf(record.expireDate) ?? dayOf(nested?.expiredAt) ?? dayOf(nested?.expireDate);
  const today = now.toISOString().slice(0, 10);
  if (expire && expire < today) return "expired";
  return "active";
}

function dedupeEarnings(rows: EarningRow[]): EarningRow[] {
  const map = new Map<string, EarningRow>();
  for (const row of rows) {
    const key = `${row.day}:${row.kind}:${row.currency}`;
    const prev = map.get(key);
    if (!prev) map.set(key, { ...row });
    else prev.amountCents += row.amountCents;
  }
  return [...map.values()];
}

/** Entre respuestas distintas no se suman: el mismo día se queda una vez. */
export function mergeEarnings(rows: EarningRow[]): EarningRow[] {
  const map = new Map<string, EarningRow>();
  for (const row of rows) {
    const key = `${row.day}:${row.kind}:${row.currency}`;
    const prev = map.get(key);
    if (!prev || row.amountCents > prev.amountCents) map.set(key, { ...row });
  }
  return [...map.values()];
}

export function mergeFans(rows: FanRow[]): FanRow[] {
  const map = new Map<string, FanRow>();
  for (const row of rows) {
    const prev = map.get(row.fanKey);
    if (!prev) {
      map.set(row.fanKey, row);
      continue;
    }
    map.set(row.fanKey, {
      ...prev,
      ...row,
      ofUserId: row.ofUserId ?? prev.ofUserId,
      handle: row.handle ?? prev.handle,
      displayName: row.displayName ?? prev.displayName,
      subscribedAt: row.subscribedAt ?? prev.subscribedAt,
      spentCents: row.spentCents ?? prev.spentCents,
      renewAuto: row.renewAuto ?? prev.renewAuto,
      expiresAt: row.expiresAt ?? prev.expiresAt,
    });
  }
  return [...map.values()];
}

export function mergeTransactions(rows: TransactionRow[]): TransactionRow[] {
  const map = new Map<string, TransactionRow>();
  for (const row of rows) map.set(row.txKey, row);
  return [...map.values()];
}

function dedupeFans(rows: FanRow[]): FanRow[] {
  const map = new Map<string, FanRow>();
  for (const row of rows) map.set(row.fanKey, row);
  return [...map.values()];
}

function nestedRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function cents(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.round(value * 100);
  if (typeof value === "string") {
    const text = value.trim().replace(/^[€$]/, "").replace(/,/g, "").trim();
    if (/^\d+(\.\d{1,2})?$/.test(text)) return Math.round(Number(text) * 100);
  }
  return null;
}

const MADRID_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * Día natural de Madrid de una fecha de GRÁFICO de ingresos. Un instante (número, o texto con hora y zona: `…Z`, `+01:00`)
 * pasa a Madrid: `2026-12-01T23:00:00Z` es el día 2. Un `AAAA-MM-DD` suelto, o con hora pero sin zona, se queda como viene.
 * El resto del parser (fans, caducidades) sigue con `dayOf`. Formato real de OnlyFans: sin probar.
 */
function chartDayOf(value: unknown): string | null {
  let at: Date | null = null;
  if (typeof value === "number" && Number.isFinite(value) && value > 1_000_000_000) {
    at = new Date(value > 10_000_000_000 ? value : value * 1000);
  } else if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)$/i.test(value.trim())) {
    at = new Date(value.trim().replace(" ", "T"));
  }
  if (at && !Number.isNaN(at.getTime())) return MADRID_DAY.format(at);
  return dayOf(value);
}

function dayOf(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 1_000_000_000) {
    const millis = value > 10_000_000_000 ? value : value * 1000;
    const date = new Date(millis);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().slice(0, 10);
  }
  if (typeof value !== "string") return null;
  return value.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
}

function dayOk(day: string, now: Date): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const year = Number(day.slice(0, 4));
  return year >= 2000 && year <= now.getUTCFullYear() + 1;
}

function iso(value: unknown): string | null {
  const day = dayOf(value);
  if (!day) return null;
  return `${day}T00:00:00.000Z`;
}

function numericId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value === "string" && /^\d{1,20}$/.test(value)) return value;
  return null;
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.slice(0, max);
}

function withPaths(reason: string, _paths: string[]): string {
  return reason.slice(0, 180);
}


/**
 * Ranking de la creadora en OnlyFans («top X %»): `performerTop` del JSON de la cuenta (`/users/me`), que la
 * propia web pide al cargar. Número en %, p. ej. 3.5 = top 3,5 %. Null si no viene o no es válido.
 */
export function parsePerformerTop(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const user = record.user && typeof record.user === "object" && !Array.isArray(record.user) ? (record.user as Record<string, unknown>) : null;
  const raw = record.performerTop ?? user?.performerTop;
  const number = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.replace(/[^0-9.,]/g, "").replace(",", ".")) : NaN;
  if (!Number.isFinite(number) || number <= 0 || number > 100) return null;
  return Math.round(number * 100) / 100;
}
