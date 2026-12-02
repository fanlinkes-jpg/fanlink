import type { StorageStateFile } from "../sessions/storage-state.ts";
import { awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import { sessionForApi, signedHeaders, type SignedChatDeps } from "./of-chat-api.ts";
import { loadSignRules } from "./of-sign.ts";
import { failureDebugLine, indexDebugLine, itemShape, listsDebugEnabled, pageDebugLine, verdictOf, type ItemVerdict } from "./lists-debug.ts";
import { fanWrapperKey, parseFansJson, unwrapFanRecord, type FanRow } from "./parse.ts";
import { withSqlTransaction, type ReadSql } from "./store.ts";

/**
 * Lectura completa de las listas de OnlyFans. Solo GET.
 * Rutas sacadas del bundle público de la web de OnlyFans (app.js y los trozos lists-subscribers y lists-subscribes):
 * - Activos / Caducados: GET /api2/v2/subscriptions/subscribers?type=active|expired&limit=10&offset=N&format=infinite → {list, hasMore}
 * - Seguidos (Following): la página «Following» de la web NO lee /lists/following/users: lee
 *   GET /api2/v2/subscriptions/subscribes?limit=10&offset=N&format=infinite&type=all → {list, hasMore}
 * - Renew On / Renew Off: GET /api2/v2/lists/{id}/users?offset=N&limit=10&format=infinite. El id real de la lista del sistema
 *   se busca en GET /api2/v2/lists (la web busca por `type`); si no aparece se prueba con el tipo tal cual (rebill_on, rebill_off).
 * 10 es el tamaño de página que usa la propia web. Entre dos peticiones de la misma cuenta pasa el hueco normal (1,5 s).
 * 401 y 429 paran toda la lectura. Un 400/403/404 en una lista la deja incompleta con su código y se sigue con la siguiente.
 * Nunca se da por completa una lista cortada.
 */
export const OF_PAGE_SIZE = 10;
export const OF_PAGE_CAP = 1_500;

export type OfListKey = "active" | "expired" | "following" | "rebill_on" | "rebill_off";

export const OF_LIST_NAMES: Record<OfListKey, string> = {
  active: "Activos",
  expired: "Caducados",
  following: "Seguidos",
  rebill_on: "Renew On",
  rebill_off: "Renew Off",
};

export const OF_LISTS_INDEX_PATH = "/api2/v2/lists?limit=100&offset=0&format=infinite";

/** Id real de cada lista del sistema (rebill_on, rebill_off) en la cuenta. Si no se conoce, el tipo tal cual. */
export type OfListIds = Partial<Record<"rebill_on" | "rebill_off", string>>;

export function ofListPath(key: OfListKey, offset: number, ids: OfListIds = {}): string {
  switch (key) {
    case "active":
    case "expired":
      return `/api2/v2/subscriptions/subscribers?type=${key}&limit=${OF_PAGE_SIZE}&offset=${offset}&format=infinite`;
    case "following":
      return `/api2/v2/subscriptions/subscribes?limit=${OF_PAGE_SIZE}&offset=${offset}&format=infinite&type=all`;
    default:
      return `/api2/v2/lists/${encodeURIComponent(ids[key] ?? key)}/users?offset=${offset}&limit=${OF_PAGE_SIZE}&format=infinite`;
  }
}

/** Compatibilidad: rutas por lista con los ids por defecto. */
export const OF_LIST_PATHS: Record<OfListKey, (offset: number) => string> = {
  active: (offset) => ofListPath("active", offset),
  expired: (offset) => ofListPath("expired", offset),
  following: (offset) => ofListPath("following", offset),
  rebill_on: (offset) => ofListPath("rebill_on", offset),
  rebill_off: (offset) => ofListPath("rebill_off", offset),
};

/** Un id de lista de OnlyFans: número o texto corto de letras, cifras, guion y guion bajo. */
function listIdOf(row: Record<string, unknown>): string | null {
  const raw = row.id ?? row.listId;
  const id = typeof raw === "number" || typeof raw === "string" ? String(raw).trim() : "";
  return /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : null;
}

const SYSTEM_LIST_TYPES = new Set(["rebill_on", "rebill_off", "following"]);

/**
 * Busca en la respuesta de /lists el id y el total de las listas del sistema.
 * Se reconoce por `type` (o `listType`) y, si no lo trae, porque el propio id sea el tipo.
 * Sin id real de una lista no se pide su ruta: ya no se usa el tipo como si fuera el id.
 */
export function systemListsOf(body: unknown): { ids: OfListIds; totals: Partial<Record<OfListKey, number>> } {
  const ids: OfListIds = {};
  const totals: Partial<Record<OfListKey, number>> = {};
  for (const item of listItems(body) ?? []) {
    const row = asRecord(item);
    if (!row) continue;
    const typeRaw = typeof row.type === "string" ? row.type : typeof row.listType === "string" ? row.listType : null;
    const id = listIdOf(row);
    const type = typeRaw && SYSTEM_LIST_TYPES.has(typeRaw) ? typeRaw : typeRaw == null && id && SYSTEM_LIST_TYPES.has(id) ? id : null;
    if (type !== "rebill_on" && type !== "rebill_off" && type !== "following") continue;
    if (type !== "following" && id) ids[type] = id;
    const count = row.usersCount ?? row.users_count;
    if (typeof count === "number" && Number.isFinite(count) && count >= 0) totals[type] = count;
  }
  return { ids, totals };
}

export type OfUserRow = FanRow & {
  tipsCents: number | null;
  messagesCents: number | null;
  subscribesCents: number | null;
  postsCents: number | null;
  /** Cuándo la creadora empezó a seguir al fan. Solo en la lista Seguidos, de subscribedByData. */
  followedAt?: string | null;
};

export const DECLARED_TOTAL_PREFIX = "OnlyFans declara ";

/** Motivo que se guarda cuando la lista está completa pero OnlyFans declaró más usuarios. */
export function declaredTotalReason(declared: number): string {
  return `${DECLARED_TOTAL_PREFIX}${declared}`;
}

/** El total declarado persistido en `reason`, o null si el motivo es otro. */
export function declaredTotalOf(reason: string | null | undefined): number | null {
  if (!reason || !reason.startsWith(DECLARED_TOTAL_PREFIX)) return null;
  const n = Number(reason.slice(DECLARED_TOTAL_PREFIX.length));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export type OfListRead = {
  key: OfListKey;
  /** La lectura llegó hasta el final (hasMore=false o página vacía). */
  complete: boolean;
  pages: number;
  reason: string | null;
  /** Total que OnlyFans declaró en el índice, si es mayor que los fans únicos leídos. */
  declared?: number | null;
  /** Código HTTP del fallo, si lo hubo. */
  status?: number | null;
  /** La lectura paró por algo que afecta a toda la cuenta (401, 429, sesión). */
  stopAll?: boolean;
  fans: OfUserRow[];
};

export type OfPage = { ok: boolean; status: number | null; body: unknown; reason: string | null; stop: boolean };
export type OfGet = (path: string) => Promise<OfPage>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function moneyCents(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.round(value * 100);
  if (typeof value === "string" && /^\d+(\.\d{1,2})?$/.test(value.trim())) return Math.round(Number(value.trim()) * 100);
  return null;
}

/** El desglose por fan que OnlyFans da en la propia fila: suscripciones, propinas, posts y mensajes de pago (neto). */
export function breakdownOf(item: unknown): Pick<OfUserRow, "tipsCents" | "messagesCents" | "subscribesCents" | "postsCents"> {
  const record = asRecord(item);
  const nested = asRecord(record?.subscribedOnData) ?? asRecord(record?.subscribedByData);
  const source = nested ?? record ?? {};
  return {
    subscribesCents: moneyCents(source.subscribesSumm ?? source.subscribesSum),
    tipsCents: moneyCents(source.tipsSumm ?? source.tipsSum),
    postsCents: moneyCents(source.postsSumm ?? source.postsSum),
    messagesCents: moneyCents(source.messagesSumm ?? source.messagesSum),
  };
}


/**
 * Fecha real del follow: la suscripción de la creadora AL fan (`subscribedByData`),
 * nunca la suscripción del fan a ella. Conserva la hora.
 */
export function followedAtOf(item: unknown): string | null {
  const record = asRecord(item);
  const by = asRecord(record?.subscribedByData);
  if (!by) return null;
  return stampOf(by.subscribeAt) ?? stampOf(by.subscribedAt) ?? stampOf(by.startDate) ?? stampOf(by.date);
}

function stampOf(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 1_000_000_000) {
    const millis = value > 10_000_000_000 ? value : value * 1000;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== "string") return null;
  const match = value.match(/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/);
  if (!match) return null;
  const raw = match[0].includes(" ") ? match[0].replace(" ", "T") : match[0];
  const date = new Date(raw.length === 10 ? `${raw}T00:00:00.000Z` : raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function listItems(body: unknown): unknown[] | null {
  const list = Array.isArray(body) ? body : asRecord(body)?.list;
  return Array.isArray(list) ? list : null;
}

function hasMoreOf(body: unknown, count: number): boolean {
  const flag = asRecord(body)?.hasMore;
  if (typeof flag === "boolean") return flag;
  return count >= OF_PAGE_SIZE;
}

/**
 * En «Following» (subscriptions/subscribes) `subscribedByData` es la suscripción de la creadora AL fan, no la del fan a ella:
 * su fecha, su caducidad y su gasto no son del fan. Solo vale `subscribedOnData` (lo que el fan pagó a la creadora).
 */
function fanSideOf(key: OfListKey, item: unknown): unknown {
  if (key !== "following") return item;
  const record = asRecord(item);
  if (!record) return item;
  const { subscribedByData: _by, subscribedByExpire: _exp, subscribedByExpireDate: _date, subscribedByAutoprolong: _auto, ...rest } = record;
  return rest;
}

export type OfReadProgress = (key: OfListKey, read: number, pages: number) => void;

/**
 * Pagina una lista hasta el final. `status` fuerza el estado de los fans de las listas de suscriptores
 * (la ruta ya dice si son activos o caducados), para no depender de adivinarlo por la fecha.
 * - Renew On/Off solo se piden con el id real de /lists (`requireIds`); sin él la lista queda «Sin datos», no en 404 ni en 0.
 * - Si OnlyFans devuelve elementos (o declara un total > 0) y ninguno da fila, la forma no se reconoce:
 *   la lista queda incompleta («Sin datos», no 0) y `warn` deja la forma de la respuesta, sin valores.
 */
export async function readOfList(
  get: OfGet,
  key: OfListKey,
  now: Date = new Date(),
  opts: {
    ids?: OfListIds;
    onPage?: OfReadProgress;
    debug?: (line: string) => void;
    requireIds?: boolean;
    expectedTotal?: number | null;
    warn?: (line: string) => void;
  } = {},
): Promise<OfListRead> {
  const forced = key === "active" ? "active" : key === "expired" ? "expired" : null;
  if ((key === "rebill_on" || key === "rebill_off") && opts.requireIds && !opts.ids?.[key]) {
    opts.warn?.(`[fanlink:listas-of] lista=${key} sin-id-en-indice (no se pide la ruta)`);
    return { key, complete: false, pages: 0, reason: `${OF_LIST_NAMES[key]}: OnlyFans no ha dado el id de la lista (sin datos).`, status: null, fans: [] };
  }
  const byKey = new Map<string, OfUserRow>();
  let pages = 0;
  let seen = 0;
  let performers = 0;
  let wrapped = 0;
  /** Filas descartadas por un motivo conocido y válido: la propia cuenta (isAuth) u otra creadora en Seguidos (isPerformer). */
  let knownDrops = 0;
  let firstShape: string | null = null;
  const unrecognized = (status: number | null): OfListRead => {
    opts.warn?.(
      `[fanlink:listas-of] lista=${key} forma-no-reconocida elementos=${seen} filas=0 performers=${performers} envueltas=${wrapped} declarado=${opts.expectedTotal ?? "sin"} elemento=${firstShape ?? "ninguno"}`,
    );
    return {
      key,
      complete: false,
      pages,
      reason: `${OF_LIST_NAMES[key]}: OnlyFans devolvió elementos con un formato que no se reconoce (sin datos).`,
      status,
      fans: [],
    };
  };
  for (let page = 0; page < OF_PAGE_CAP; page += 1) {
    const path = ofListPath(key, page * OF_PAGE_SIZE, opts.ids);
    const read = await get(path);
    if (!read.ok) {
      opts.debug?.(failureDebugLine({ key, page: page + 1, path, status: read.status }));
      const code = read.status ?? null;
      const stopAll = code === 401 || code === 429 || code == null;
      const reason = code != null && code !== 401 && code !== 429
        ? `Error ${code} en ${OF_LIST_NAMES[key]}`
        : (read.reason ?? `OnlyFans respondió ${code ?? "sin estado"}.`);
      return { key, complete: false, pages, reason, status: code, stopAll, fans: [...byKey.values()] };
    }
    const items = listItems(read.body);
    if (!items) {
      (opts.debug ?? opts.warn)?.(pageDebugLine({ key, page: page + 1, path, status: read.status, body: read.body, items: null, verdicts: [] }));
    }
    if (!items) return { key, complete: false, pages, reason: `${OF_LIST_NAMES[key]}: OnlyFans no devolvió la lista con el formato esperado.`, status: read.status, fans: [...byKey.values()] };
    pages += 1;
    const verdicts: ItemVerdict[] = [];
    for (const raw of items) {
      seen += 1;
      const record = asRecord(raw);
      const flat = record ? unwrapFanRecord(record) : raw;
      if (record && flat !== record) wrapped += 1;
      if (asRecord(flat)?.isPerformer === true) performers += 1;
      const item = fanSideOf(key, flat);
      const row = parseFansJson([item], now, { keepPerformers: key !== "following" })[0];
      if (!firstShape && !row) firstShape = itemShape([raw]);
      const verdict = verdictOf(item, Boolean(row));
      if (opts.debug) verdicts.push(verdict);
      if (!row) {
        if (verdict === "isAuth" || verdict === "isPerformer") knownDrops += 1;
        continue;
      }
      const followedAt = key === "following" ? followedAtOf(flat) : null;
      byKey.set(row.fanKey, { ...row, status: forced ?? row.status, ...breakdownOf(item), followedAt });
    }
    if (opts.debug) {
      const base = pageDebugLine({ key, page: pages, path, status: read.status, body: read.body, items, verdicts });
      const first = asRecord(items[0]);
      const wrapperKey = first ? fanWrapperKey(first) : null;
      opts.debug(`${base} performers=${performers} envueltas=${wrapped}${wrapperKey && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(wrapperKey) ? ` envuelta-en=${wrapperKey}` : ""}`);
    }
    opts.onPage?.(key, byKey.size, pages);
    if (items.length === 0 || !hasMoreOf(read.body, items.length)) {
      // Todo lo recibido eran creadoras (Seguidos) o la propia cuenta: la forma es válida y la lista de fans está de verdad vacía.
      const unexplained = seen - knownDrops;
      if (byKey.size === 0 && (unexplained > 0 || (seen === 0 && (opts.expectedTotal ?? 0) > 0))) return unrecognized(read.status);
      // OnlyFans declara más usuarios de los que se leyeron (y las creadoras o la propia cuenta descartadas no lo explican).
      // Puede ser un total desfasado o usuarios duplicados entre páginas: se registra `total-menor` y no se pone «Sin datos».
      const declared = opts.expectedTotal;
      const accounted = byKey.size + knownDrops;
      if (declared != null && declared > accounted) {
        opts.warn?.(`[fanlink:listas-of] lista=${key} total-menor declarado=${declared} leidos=${accounted} filas=${byKey.size}`);
        return { key, complete: true, pages, reason: declaredTotalReason(declared), declared, fans: [...byKey.values()] };
      }
      return { key, complete: true, pages, reason: null, fans: [...byKey.values()] };
    }
  }
  return { key, complete: false, pages, reason: `${OF_LIST_NAMES[key]}: se llegó al tope de páginas.`, fans: [...byKey.values()] };
}

/** Un GET firmado a OnlyFans con el hueco normal entre peticiones. Nunca escribe. */
export function signedGet(state: StorageStateFile, deps: SignedChatDeps): OfGet {
  return async (path) => {
    const auth = sessionForApi(state, deps.now());
    if ("reason" in auth) return { ok: false, status: null, body: null, reason: "La sesión de OnlyFans no está lista.", stop: true };
    let rules = deps.rules;
    if (!rules) {
      try {
        rules = await loadSignRules(deps.fetch, deps.now());
      } catch {
        return { ok: false, status: null, body: null, reason: "No se han podido cargar las reglas de firma.", stop: true };
      }
    }
    if (deps.accountId && deps.sleep) await awaitAccountGap(deps.accountId, deps.now, deps.sleep, deps.minGapMs ?? REQUEST_GAP_MS);
    let response: Response;
    try {
      response = await deps.fetch(`https://onlyfans.com${path}`, { method: "GET", headers: signedHeaders(rules, path, auth, deps.now()) });
    } catch {
      return { ok: false, status: null, body: null, reason: "No se ha podido conectar con OnlyFans.", stop: true };
    }
    if (response.status === 401) return { ok: false, status: 401, body: null, reason: "OnlyFans ha rechazado la sesión (401).", stop: true };
    if (response.status === 429) return { ok: false, status: 429, body: null, reason: "OnlyFans pide esperar (429).", stop: true };
    if (!response.ok) return { ok: false, status: response.status, body: null, reason: `OnlyFans respondió ${response.status}.`, stop: false };
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { ok: true, status: response.status, body, reason: null, stop: false };
  };
}

export type OfListsSummary = Array<{ key: OfListKey; fans: number; complete: boolean; reason: string | null; declared?: number | null }>;

/** Estado en vivo de la lectura de listas de una creadora. Solo lo ve la dueña. */
export type OfListsProgress = {
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  /** Lista que se está leyendo ahora y cuántos fans van. `total` solo si OnlyFans lo dio. */
  current: { key: OfListKey; label: string; read: number; total: number | null; pages: number } | null;
  done: Array<{ key: OfListKey; label: string; fans: number; complete: boolean; reason: string | null; declared?: number | null }>;
  error: string | null;
};

const progressByCreator = new Map<string, OfListsProgress>();

export function ofListsProgress(creatorId: string): OfListsProgress | null {
  return progressByCreator.get(creatorId) ?? null;
}

export function ofListsRunning(creatorId: string): boolean {
  return progressByCreator.get(creatorId)?.running === true;
}

/** Marca un fallo antes de leer (sin sesión, sin firma...). Se ve en el panel y se guarda en `of_list_sync`. */
export async function noteOfListsFailure(sql: ReadSql | null, creatorId: string, reason: string, now: Date = new Date()): Promise<void> {
  const at = now.toISOString();
  progressByCreator.set(creatorId, { running: false, startedAt: progressByCreator.get(creatorId)?.startedAt ?? at, finishedAt: at, current: null, done: [], error: reason });
  if (!sql) return;
  for (const key of SYNC_ORDER) {
    await sql.query(
      `insert into of_list_sync (creator_id, list_key, fans_count, complete, pages, reason, synced_at)
       values ($1, $2, 0, false, 0, $3, $4)
       on conflict (creator_id, list_key) do update set reason = excluded.reason, synced_at = case when of_list_sync.complete then of_list_sync.synced_at else excluded.synced_at end`,
      [creatorId, key, reason, at],
    ).catch(() => undefined);
  }
}

/** Activos primero: Following necesita saber quién está activo para dar por caducado al resto. */
export const SYNC_ORDER: OfListKey[] = ["active", "expired", "rebill_on", "rebill_off", "following"];

/**
 * Lee, en este orden, activos, caducados, Renew On, Renew Off y Following. 401/429 cortan todo; un 400/404 en una lista solo esa.
 * Guarda los fans en `of_fan_read` (sin pisar con vacío un dato que ya había) y la pertenencia a cada lista.
 * Una lista incompleta guarda lo leído pero queda marcada `complete = false`: las listas de fans no la usan como cifra segura.
 */
export async function syncOfUserLists(
  sql: ReadSql,
  creatorId: string,
  get: OfGet,
  now: Date = new Date(),
  log: (line: string) => void = () => undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<OfListsSummary> {
  // Con FANLINK_LISTS_DEBUG=true, la forma (sin valores) de cada página. Ver lists-debug.ts.
  const debug = listsDebugEnabled(env) ? (line: string) => log(line.replace("[fanlink:listas-of:debug] ", `[fanlink:listas-of:debug] creator=${creatorId} `)) : undefined;
  // La forma no reconocida se anota siempre (sin valores), con o sin FANLINK_LISTS_DEBUG.
  const warn = (line: string) => log(line.replace("[fanlink:listas-of] ", `[fanlink:listas-of] creator=${creatorId} `).replace("[fanlink:listas-of:debug] ", `[fanlink:listas-of:debug] creator=${creatorId} `));
  const summary: OfListsSummary = [];
  const progress: OfListsProgress = { running: true, startedAt: now.toISOString(), finishedAt: null, current: null, done: [], error: null };
  progressByCreator.set(creatorId, progress);
  try {
    // Ids reales de Renew On / Off y totales para «Leyendo X/Y». Si falla, se sigue con los tipos tal cual.
    let ids: OfListIds = {};
    let totals: Partial<Record<OfListKey, number>> = {};
    const index = await get(OF_LISTS_INDEX_PATH);
    if (index.ok) ({ ids, totals } = systemListsOf(index.body));
    debug?.(indexDebugLine({ path: OF_LISTS_INDEX_PATH, status: index.status, body: index.ok ? index.body : null, ids }));
    if (!index.ok && (index.status === 401 || index.status === 429 || index.status == null)) {
      progress.error = index.reason ?? "OnlyFans no respondió.";
      log(`[fanlink:listas-of] creator=${creatorId} estado=error motivo=${progress.error}`);
      for (const key of SYNC_ORDER) {
        const read: OfListRead = { key, complete: false, pages: 0, reason: progress.error, status: index.status, stopAll: true, fans: [] };
        await saveOfList(sql, creatorId, read, now);
        summary.push({ key, fans: 0, complete: false, reason: progress.error });
      }
      return summary;
    }
    let activeComplete = false;
    for (const key of SYNC_ORDER) {
      progress.current = { key, label: OF_LIST_NAMES[key], read: 0, total: totals[key] ?? null, pages: 0 };
      const read = await readOfList(get, key, now, {
        ids,
        debug,
        requireIds: true,
        expectedTotal: totals[key] ?? null,
        warn,
        onPage: (_key, count, pages) => {
          if (progress.current) Object.assign(progress.current, { read: count, pages });
        },
      });
      if (key === "active") activeComplete = read.complete;
      await saveOfList(sql, creatorId, read, now, { activeComplete });
      log(`[fanlink:listas-of] creator=${creatorId} lista=${key} fans=${read.fans.length} paginas=${read.pages} completa=${read.complete}${read.reason ? ` motivo=${read.reason}` : ""}`);
      summary.push({ key, fans: read.fans.length, complete: read.complete, reason: read.reason, declared: read.declared ?? declaredTotalOf(read.reason) });
      progress.done.push({ key, label: OF_LIST_NAMES[key], fans: read.fans.length, complete: read.complete, reason: read.reason, declared: read.declared ?? declaredTotalOf(read.reason) });
      if (!read.complete && read.stopAll) {
        progress.error = read.reason;
        break;
      }
    }
    return summary;
  } catch (error) {
    progress.error = error instanceof Error ? error.message.slice(0, 120) : "error";
    throw error;
  } finally {
    progress.running = false;
    progress.current = null;
    progress.finishedAt = new Date().toISOString();
  }
}

export async function saveOfList(sql: ReadSql, creatorId: string, read: OfListRead, now: Date = new Date(), opts: { activeComplete?: boolean } = {}): Promise<void> {
  const at = now.toISOString();
  await withSqlTransaction(sql, async (sql) => {
    const subscribers = read.key === "active" || read.key === "expired";
    const known = new Map((await sql.query<{ fan_key: string; status: string }>("select fan_key, status from of_fan_read where creator_id = $1", [creatorId])).map((row) => [row.fan_key, row.status]));
    const activeNow = read.key === "following" && opts.activeComplete
      ? new Set((await sql.query<{ fan_key: string }>("select fan_key from of_list_member where creator_id = $1 and list_key = 'active'", [creatorId])).map((row) => row.fan_key))
      : null;
    for (const row of read.fans) {
      let status: string;
      if (subscribers) status = row.status;
      else if (known.has(row.fanKey)) status = known.get(row.fanKey)!;
      else if (read.key === "following") {
        // Regla de FANLINK: Caducados = Seguidos − Activos. Solo si la lista de activos se leyó entera en esta pasada.
        if (!activeNow) continue;
        status = activeNow.has(row.fanKey) ? "active" : "expired";
      } else status = "active"; // Renew On/Off solo traen suscripciones activas.
      await sql.query(
        `insert into of_fan_read (
           creator_id, fan_key, of_user_id, handle, display_name, subscribed_at, status, spent_cents, renew_auto, expires_at, synced_at, origin,
           tips_cents, messages_cents, subscribes_cents, posts_cents
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'onlyfans', $12, $13, $14, $15)
         on conflict (creator_id, fan_key) do update set
           of_user_id = coalesce(excluded.of_user_id, of_fan_read.of_user_id),
           handle = coalesce(excluded.handle, of_fan_read.handle),
           display_name = coalesce(excluded.display_name, of_fan_read.display_name),
           subscribed_at = coalesce(excluded.subscribed_at, of_fan_read.subscribed_at),
           status = ${subscribers ? "excluded.status" : "of_fan_read.status"},
           spent_cents = coalesce(excluded.spent_cents, of_fan_read.spent_cents),
           renew_auto = ${read.key === "rebill_on" ? "true" : read.key === "rebill_off" ? "false" : "coalesce(excluded.renew_auto, of_fan_read.renew_auto)"},
           expires_at = coalesce(excluded.expires_at, of_fan_read.expires_at),
           tips_cents = coalesce(excluded.tips_cents, of_fan_read.tips_cents),
           messages_cents = coalesce(excluded.messages_cents, of_fan_read.messages_cents),
           subscribes_cents = coalesce(excluded.subscribes_cents, of_fan_read.subscribes_cents),
           posts_cents = coalesce(excluded.posts_cents, of_fan_read.posts_cents),
           synced_at = excluded.synced_at`,
        [
          creatorId, row.fanKey, row.ofUserId, row.handle, row.displayName, row.subscribedAt,
          status,
          row.spentCents,
          read.key === "rebill_on" ? true : read.key === "rebill_off" ? false : row.renewAuto,
          row.expiresAt, at, row.tipsCents, row.messagesCents, row.subscribesCents, row.postsCents,
        ],
      );
    }
    if (read.complete) {
      await sql.query("delete from of_list_member where creator_id = $1 and list_key = $2", [creatorId, read.key]);
    }
    const keys = read.fans.map((row) => row.fanKey);
    const followedAts = read.fans.map((row) => row.followedAt ?? null);
    if (keys.length) {
      await sql.query(
        `insert into of_list_member (creator_id, list_key, fan_key, synced_at, followed_at)
         select $1, $2, t.key, $4, t.followed
         from unnest($3::text[], $5::timestamptz[]) as t(key, followed)
         on conflict (creator_id, list_key, fan_key) do update set
           synced_at = excluded.synced_at,
           followed_at = coalesce(excluded.followed_at, of_list_member.followed_at)`,
        [creatorId, read.key, keys, at, followedAts],
      );
    }
    await sql.query(
      `insert into of_list_sync (creator_id, list_key, fans_count, complete, pages, reason, synced_at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (creator_id, list_key) do update set
         -- Un intento fallido no borra la última lectura completa: solo deja su motivo para que se vea.
         fans_count = case when excluded.complete or not of_list_sync.complete then excluded.fans_count else of_list_sync.fans_count end,
         pages = case when excluded.complete or not of_list_sync.complete then excluded.pages else of_list_sync.pages end,
         synced_at = case when excluded.complete or not of_list_sync.complete then excluded.synced_at else of_list_sync.synced_at end,
         complete = excluded.complete or of_list_sync.complete,
         reason = excluded.reason`,
      [creatorId, read.key, keys.length, read.complete, read.pages, read.reason, at],
    );
  });
}
