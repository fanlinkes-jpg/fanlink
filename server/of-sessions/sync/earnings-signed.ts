import type { OfGet } from "./of-user-lists.ts";
import { chartKindOf, parseEarningsJson, type EarningRow, type SectionOutcome } from "./parse.ts";
import { withSqlTransaction, type ReadSql } from "./store.ts";

/**
 * Lectura de ingresos por la API firmada, como las listas (of-user-lists.ts). Es un complemento de la lectura pasiva del corte:
 * solo se pide si la pasiva no capturó ingresos. Un solo GET, sin paralelo ni reintentos, por la cola de la cuenta.
 *
 * Ruta: `GET /api2/v2/earnings/chart` (forma publicada en parse.ts: `{ chartAmount: [{ date, count }], chartCount, total, gross }`,
 * o un bloque así por tipo si no se pide `by`). SIN PROBAR CONTRA ONLYFANS: los nombres `startDate`/`endDate` y el formato AAAA-MM-DD
 * son los de los otros gráficos del repo (trialsChartPath); si OnlyFans espera otra cosa, el resultado será «changed»/«pending» y
 * no se escribe nada. Se cambian en `EarningsChartQuery`, no hay que tocar el resto.
 */
export const EARNINGS_CHART_PATH = "/api2/v2/earnings/chart";
export const EARNINGS_TIMEZONE = "Europe/Madrid";
export const DEFAULT_EARNINGS_DAYS = 30;
export const MAX_EARNINGS_DAYS = 90;
export const EARNINGS_GET_TIMEOUT_MS = 25_000;
const ORIGIN = "onlyfans";

/** Nombres del rango en la query. Parametrizable: sin probar contra OnlyFans. */
export type EarningsChartQuery = { startKey: string; endKey: string; startSuffix: string; endSuffix: string; extra?: string };
/** Petición por defecto: la misma de b5f1bf4 (solo `startDate`/`endDate` con el día). Sin probar contra OnlyFans. */
export const DEFAULT_EARNINGS_QUERY: EarningsChartQuery = { startKey: "startDate", endKey: "endDate", startSuffix: "", endSuffix: "" };

/**
 * Igual que la URL capturada en el navegador de Estado de cuenta > Ganancias:
 * `?startDate=2026-10-29%2000:00:00&endDate=2026-11-28%2023:59:59&withTotal=true&filter[total_amount]=total_amount`.
 * NO es la petición por defecto: solo se vio en el navegador, nunca desde el servidor. Se conserva como pista
 * para probarla (`query: CAPTURED_EARNINGS_QUERY`) cuando haya una línea `resultado=changed` del servidor.
 */
export const CAPTURED_EARNINGS_QUERY: EarningsChartQuery = {
  startKey: "startDate",
  endKey: "endDate",
  startSuffix: " 00:00:00",
  endSuffix: " 23:59:59",
  extra: "withTotal=true&filter[total_amount]=total_amount",
};

/** Día natural (AAAA-MM-DD) en Madrid de un instante. */
export function madridDay(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: EARNINGS_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** Los últimos `days` días naturales de Madrid, ambos incluidos. El fin es hoy en Madrid. */
export function madridDayRange(now: Date, days: number): { start: string; end: string } {
  const count = Number.isFinite(days) ? Math.min(MAX_EARNINGS_DAYS, Math.max(1, Math.floor(days))) : DEFAULT_EARNINGS_DAYS;
  const end = madridDay(now);
  const [y, m, d] = end.split("-").map(Number) as [number, number, number];
  const startDate = new Date(Date.UTC(y, m - 1, d - (count - 1)));
  return { start: startDate.toISOString().slice(0, 10), end };
}

export function earningsDaysFromEnv(raw: string | undefined): number {
  const value = Number(raw);
  return raw && Number.isFinite(value) && value >= 1 ? Math.min(MAX_EARNINGS_DAYS, Math.floor(value)) : DEFAULT_EARNINGS_DAYS;
}

/** Ruta del gráfico con el rango. `by` solo si es un tipo que el parser conoce; sin `by` OnlyFans manda el agregado por tipo. */
export function earningsChartPath(range: { start: string; end: string }, opts: { by?: string | null; query?: EarningsChartQuery } = {}): string {
  const query = opts.query ?? DEFAULT_EARNINGS_QUERY;
  const params = [
    `${encodeURIComponent(query.startKey)}=${encodeURIComponent(`${range.start}${query.startSuffix}`).replace(/%3A/g, ":")}`,
    `${encodeURIComponent(query.endKey)}=${encodeURIComponent(`${range.end}${query.endSuffix}`).replace(/%3A/g, ":")}`,
  ];
  if (query.extra && /^[A-Za-z0-9_\[\]=&]{1,120}$/.test(query.extra)) params.push(query.extra);
  if (opts.by && /^[a-z_]{1,24}$/i.test(opts.by) && chartKindOf(opts.by)) params.push(`by=${encodeURIComponent(opts.by)}`);
  return `${EARNINGS_CHART_PATH}?${params.join("&")}`;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Bloques de gráfico del cuerpo: él mismo si trae `chartAmount`, o cada bloque por tipo (total, tips…). Nunca cuenta `chartCount`. */
function chartBlocks(body: unknown): Record<string, unknown>[] {
  let root = recordOf(body);
  if (!root) return [];
  if (!Array.isArray(root.chartAmount)) {
    for (const key of ["data", "response", "payload", "result"]) {
      const inner = recordOf(root[key]);
      if (inner) {
        root = inner;
        break;
      }
    }
  }
  if (Array.isArray(root.chartAmount)) return [root];
  const blocks: Record<string, unknown>[] = [];
  for (const [key, child] of Object.entries(root)) {
    const block = recordOf(child);
    if (block && chartKindOf(key) && Array.isArray(block.chartAmount)) blocks.push(block);
  }
  return blocks;
}

/** Un cero real: gráfico reconocido con todos sus `chartAmount` vacíos. Cualquier otra forma no lo es. */
export function isEmptyChart(body: unknown): boolean {
  const blocks = chartBlocks(body);
  return blocks.length > 0 && blocks.every((block) => (block.chartAmount as unknown[]).length === 0);
}

/** Solo claves de primer nivel con forma de identificador. Sin valores. */
export function safeKeys(body: unknown): string[] {
  const record = recordOf(body);
  if (!record) return [];
  return Object.keys(record).filter((key) => /^[A-Za-z0-9_]{1,24}$/.test(key)).slice(0, 12);
}

const POINT_DATE_KEYS = ["date", "day", "time", "period", "from", "timestamp", "startDate", "start", "label", "x"];

/**
 * Solo el FORMATO de la fecha del primer punto del gráfico, para el log: cada dígito pasa a «N» («NNNN-NN-NN»,
 * «NNNN-NN-NNTNN:NN:NN.NNNZ») y un número es «epoch-ms» o «epoch-s». Nunca la fecha real ni importes.
 */
export function dateShapeOfBody(body: unknown): string | null {
  const block = chartBlocks(body).find((item) => (item.chartAmount as unknown[]).length > 0);
  const point = block ? (block.chartAmount as unknown[])[0] : null;
  let value: unknown = null;
  if (Array.isArray(point)) value = point[0];
  else {
    const record = recordOf(point);
    if (record) value = POINT_DATE_KEYS.map((key) => record[key]).find((item) => item != null) ?? null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value > 10_000_000_000 ? "epoch-ms" : "epoch-s";
  if (typeof value !== "string") return null;
  if (value.length > 40 || !/^[\d\-:TZ+. ]+$/.test(value)) return "otro";
  return value.replace(/\d/g, "N");
}

export type SignedEarningsRead = {
  outcome: SectionOutcome;
  rows: EarningRow[];
  status: number | null;
  /** Claves de primer nivel de la respuesta (sin valores), solo para el log. */
  keys: string[];
  /** Formato (no valor) de la fecha del primer punto, solo para el log. */
  dateFormat: string | null;
  /** Puntos de `chartAmount` en el cuerpo (todos los bloques), solo para el log. */
  points: number;
  /** Filas que el parser sacó pero caen fuera de la ventana pedida (p. ej. si OnlyFans ignora las fechas), solo para el log. */
  outside: number;
  reason: string | null;
  /** OnlyFans pidió esperar (429): hay que pausar la cuenta. No se reintenta. */
  rateLimited: boolean;
  range: { start: string; end: string };
  path: string;
};

/**
 * Un GET firmado y su veredicto. Solo un 200 con un gráfico reconocible escribe:
 * - filas de `chartAmount` (incluidas las de 0 $): `ok`;
 * - gráfico reconocido y vacío: `empty` (el único cero real);
 * - 401/403/429/5xx, tiempo agotado, sin cuerpo o forma desconocida: `pending` o `changed`, nunca se escribe ni se borra nada.
 */
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

function inclusiveDayCount(start: string, end: string): number {
  const [ys, ms, ds] = start.split("-").map(Number) as [number, number, number];
  const [ye, me, de] = end.split("-").map(Number) as [number, number, number];
  const from = Date.UTC(ys, ms - 1, ds);
  const to = Date.UTC(ye, me - 1, de);
  return Math.round((to - from) / 86_400_000) + 1;
}

/** True si AAAA-MM-DD es un día real del calendario. Date.UTC pasa el 31 de febrero al mes siguiente. */
function isRealDay(day: string): boolean {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const utc = new Date(Date.UTC(year, month - 1, date));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date;
}

/** Rango manual AAAA-MM-DD. Tope 90 días, ambos incluidos. No lee ni escribe nada. */
export function explicitEarningsRange(range: { start: string; end: string }): { ok: true; range: { start: string; end: string } } | { ok: false; reason: string } {
  if (!DAY_KEY.test(range.start) || !DAY_KEY.test(range.end)) return { ok: false, reason: "El rango no es una fecha válida." };
  if (!isRealDay(range.start) || !isRealDay(range.end)) return { ok: false, reason: "El rango no es una fecha válida." };
  if (range.start > range.end) return { ok: false, reason: "La fecha desde es posterior a la fecha hasta." };
  if (inclusiveDayCount(range.start, range.end) > MAX_EARNINGS_DAYS) return { ok: false, reason: "El rango supera 90 días." };
  return { ok: true, range: { start: range.start, end: range.end } };
}

/** Importe del rango leído. Si hay filas «total», solo esas, para no sumar también el desglose. Sin filas y lectura vacía: 0. Si la lectura no es fiable: null. */
export function earningsRangeAmountCents(
  rows: readonly { kind: string; amountCents: number }[],
  outcome: "ok" | "empty" | "changed" | "pending" | null,
): number | null {
  if (outcome === "empty") return 0;
  if (outcome !== "ok") return null;
  const totals = rows.filter((row) => row.kind === "total");
  const use = totals.length > 0 ? totals : rows;
  return use.reduce((sum, row) => sum + row.amountCents, 0);
}

export async function readSignedEarnings(input: {
  get: OfGet;
  now: Date;
  days?: number;
  range?: { start: string; end: string };
  by?: string | null;
  query?: EarningsChartQuery;
  timeoutMs?: number;
}): Promise<SignedEarningsRead> {
  const range = input.range ?? madridDayRange(input.now, input.days ?? DEFAULT_EARNINGS_DAYS);
  const path = earningsChartPath(range, { by: input.by ?? null, query: input.query });
  const base = { rows: [] as EarningRow[], keys: [] as string[], dateFormat: null as string | null, points: 0, outside: 0, range, path: EARNINGS_CHART_PATH, rateLimited: false };
  // El tiempo máximo vive en el fetch (AbortSignal que se crea al salir la petición, ver el runtime), no aquí: así la espera en la
  // cola de la cuenta no cuenta y no se tira un resultado de una petición que sí salió. `timeoutMs` solo si quien llama lo pide.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let page: Awaited<ReturnType<OfGet>> | "timeout";
  try {
    const pending = input.get(path);
    if (input.timeoutMs != null && input.timeoutMs > 0) {
      const timeout = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), input.timeoutMs);
      });
      page = await Promise.race([pending, timeout]);
    } else {
      page = await pending;
    }
  } catch {
    clearTimeout(timer);
    return { ...base, outcome: "pending", status: null, reason: "sin datos todavía (ingresos)" };
  }
  clearTimeout(timer);
  if (page === "timeout") return { ...base, outcome: "pending", status: null, reason: "sin datos todavía (ingresos)" };
  if (!page.ok || page.status !== 200) {
    return { ...base, outcome: "pending", status: page.status, rateLimited: page.status === 429, reason: "sin datos todavía (ingresos)" };
  }
  const keys = safeKeys(page.body);
  const dateFormat = dateShapeOfBody(page.body);
  const points = chartBlocks(page.body).reduce((total, block) => total + (block.chartAmount as unknown[]).length, 0);
  const parsed = parseEarningsJson(page.body, input.now, { by: input.by ?? null });
  const rows = parsed.filter((row) => row.day >= range.start && row.day <= range.end);
  const seen = { ...base, status: 200, keys, dateFormat, points, outside: parsed.length - rows.length };
  if (rows.length > 0) return { ...seen, outcome: "ok", rows, reason: null };
  if (isEmptyChart(page.body)) return { ...seen, outcome: "empty", reason: null };
  return { ...seen, outcome: "changed", reason: "página cambiada (ingresos)" };
}

/** Quita de una razón solo la parte que habla de ingresos («sin datos todavía (ingresos). sin datos todavía (fans)»). */
export function reasonWithoutEarnings(reason: string | null): string | null {
  if (!reason) return null;
  const parts = reason.split(/\.\s+/).map((part) => part.trim().replace(/\.$/, "")).filter(Boolean);
  const rest = parts.filter((part) => !part.toLowerCase().includes("(ingresos)"));
  if (rest.length === parts.length) return reason;
  return rest.length > 0 ? rest.join(". ") : null;
}

function zeroTotalRows(range: { start: string; end: string }): EarningRow[] {
  const rows: EarningRow[] = [];
  const [y, m, d] = range.start.split("-").map(Number) as [number, number, number];
  for (let offset = 0; offset < MAX_EARNINGS_DAYS; offset += 1) {
    const day = new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
    if (day > range.end) break;
    rows.push({ day, kind: "total", amountCents: 0, currency: "USD" });
  }
  return rows;
}

export type SaveSignedResult = { written: boolean; why: "ok" | "sin-escritura" | "creadora-borrada" };

/**
 * Un gráfico vacío solo es un 0 real si no hay ventas en la ventana. Si hay movimientos (`of_transaction`) o filas de
 * `of_earning` con importe > 0 en esos días, un 200 vacío (p. ej. si OnlyFans ignora startDate/endDate) se trata como
 * `changed` y no se escribe: no se pisan datos reales con ceros. Sin probar contra OnlyFans.
 */
export async function resolveSignedEarnings(sql: ReadSql, creatorId: string, read: SignedEarningsRead): Promise<SignedEarningsRead> {
  if (read.outcome !== "empty") return read;
  if (await hasKnownSalesInWindow(sql, creatorId, read.range)) {
    return { ...read, outcome: "changed", reason: "página cambiada (ingresos)" };
  }
  return read;
}

/** Movimientos en la ventana (días de Madrid) o filas guardadas con importe > 0 en esos días. */
export async function hasKnownSalesInWindow(sql: ReadSql, creatorId: string, range: { start: string; end: string }): Promise<boolean> {
  const txs = await sql.query(
    `select 1 as ok from of_transaction
     where creator_id = $1
       and (occurred_at at time zone 'Europe/Madrid')::date between $2::date and $3::date
     limit 1`,
    [creatorId, range.start, range.end],
  );
  if (txs.length > 0) return true;
  const rows = await sql.query(
    `select 1 as ok from of_earning
     where creator_id = $1 and day between $2::date and $3::date and amount_cents > 0
     limit 1`,
    [creatorId, range.start, range.end],
  );
  return rows.length > 0;
}

/**
 * Escribe una lectura firmada buena. Una sola transacción:
 * - si la creadora está borrada (of_deleted_creator) no escribe nada: no vuelve a la vida;
 * - borra solo los días de la ventana y reinserta (idempotente, sin duplicados; los días fuera de la ventana no se tocan);
 * - marca `earnings_synced_at` y quita «(ingresos)» de la razón. Una razón más nueva que no habla de ingresos (login…) no se pisa.
 * Con `pending`/`changed` no se llama: no toca nada. Un `empty` con ventas en la ventana tampoco escribe (ver resolveSignedEarnings).
 */
export async function saveSignedEarnings(sql: ReadSql, creatorId: string, read: SignedEarningsRead, now = new Date()): Promise<SaveSignedResult> {
  if (read.outcome !== "ok" && read.outcome !== "empty") return { written: false, why: "sin-escritura" };
  const syncedAt = now.toISOString();
  return withSqlTransaction(sql, async (tx) => {
    const deleted = await tx.query("select 1 as gone from of_deleted_creator where creator_id = $1", [creatorId]).catch(() => []);
    if (deleted.length > 0) return { written: false, why: "creadora-borrada" } as const;
    if (read.outcome === "empty" && await hasKnownSalesInWindow(tx, creatorId, read.range)) {
      return { written: false, why: "sin-escritura" } as const;
    }
    const state = await tx.query<{ last_reason: string | null }>("select last_reason from of_sync_state where creator_id = $1 for update", [creatorId]);
    await tx.query("delete from of_earning where creator_id = $1 and day between $2::date and $3::date", [creatorId, read.range.start, read.range.end]);
    // Gráfico reconocido y vacío = cero real: un total de 0 por día de la ventana. Así «0 $» (se vio el gráfico) se distingue de
    // «Sin datos» (nunca se vio ningún gráfico) en el informe. Solo ventana; nada fuera de ella.
    const rows = read.outcome === "empty" ? zeroTotalRows(read.range) : read.rows;
    for (const row of rows) {
      await tx.query(
        `insert into of_earning (creator_id, day, kind, amount_cents, currency, synced_at, origin)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (creator_id, day, kind) do update set amount_cents = excluded.amount_cents, currency = excluded.currency, synced_at = excluded.synced_at`,
        [creatorId, row.day, row.kind, row.amountCents, row.currency, syncedAt, ORIGIN],
      );
    }
    if (state.length > 0) {
      const current = state[0]?.last_reason ?? null;
      const touchesEarnings = !current || /\(ingresos\)/i.test(current);
      const next = touchesEarnings ? reasonWithoutEarnings(current) : current;
      await tx.query(
        `update of_sync_state set
           earnings_synced_at = $2,
           last_reason = $3,
           last_status = case when $4::boolean and $3::text is null then 'ok' else last_status end,
           consecutive_failures = case when $4::boolean and $3::text is null then 0 else consecutive_failures end
         where creator_id = $1`,
        [creatorId, syncedAt, next, touchesEarnings],
      );
    }
    return { written: true, why: "ok" } as const;
  });
}

/** Línea de log sin secretos: ruta (sin query), estado, forma (solo claves) y filas. */
export function signedEarningsLogLine(creatorId: string, read: SignedEarningsRead, saved: SaveSignedResult | null): string {
  const keys = read.keys.length ? ` claves=${read.keys.join(",")}` : "";
  const fecha = read.dateFormat ? ` fecha=${read.dateFormat}` : "";
  const wrote = saved ? ` escrito=${saved.written ? "sí" : `no(${saved.why})`}` : "";
  const shape = read.status === 200 ? ` puntos=${read.points ?? 0} fuera=${read.outside ?? 0}` : "";
  return `[fanlink:ingresos-firmados] creator=${creatorId} ruta=${read.path} status=${read.status ?? "sin-respuesta"} resultado=${read.outcome} filas=${read.rows.length}${shape}${fecha}${keys}${wrote}`;
}

/**
 * Aviso para un 401/403 de la firmada. No marca la sesión ni pausa la cuenta (un 403 puede ser la ruta o la query, no la sesión) y
 * no se reintenta: solo deja una línea clara en el log. Con otro estado devuelve null.
 */
export function signedEarningsWarning(creatorId: string, read: Pick<SignedEarningsRead, "status" | "path">): string | null {
  if (read.status !== 401 && read.status !== 403) return null;
  return `[fanlink:ingresos-firmados] AVISO creator=${creatorId} ruta=${read.path} status=${read.status}: OnlyFans rechazó la petición firmada de ingresos. No se toca la sesión ni se reintenta; si se repite, revisar Reconectar y la ruta (sin probar contra OnlyFans).`;
}

/**
 * ¿Hay que pedir los ingresos firmados? Siempre que la lectura pasiva no trajo filas de gráfico (`earnings` vacío), aunque haya
 * movimientos (payouts/transactions dan «ok» pero no son la serie diaria ni por tipo). No depende de `earningsCaptured`.
 * No se pide con la lectura bloqueada, en curso o pidiendo login.
 */
export function shouldReadSignedEarnings(read: { earnings: readonly unknown[]; loginRequired?: boolean; alreadyRunning?: boolean }, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FANLINK_EARNINGS_SIGNED === "false") return false;
  if (read.alreadyRunning || read.loginRequired) return false;
  return read.earnings.length === 0;
}
