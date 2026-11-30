import type { StorageStateFile } from "../sessions/storage-state.ts";
import { awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import { sessionForApi, signedHeaders, type SignedChatDeps } from "./of-chat-api.ts";
import { loadSignRules } from "./of-sign.ts";
import { parseFansJson, type FanRow } from "./parse.ts";
import type { ReadSql } from "./store.ts";

/**
 * Lectura completa de las listas de OnlyFans. Solo GET.
 * Rutas sacadas del bundle público de la web de OnlyFans (app.js y los trozos lists-subscribers y lists-subscribes):
 * - GET /api2/v2/subscriptions/subscribers?type=active|expired&limit=10&offset=N&format=infinite → {list, hasMore}
 * - GET /api2/v2/lists/{id}/users?limit=10&offset=N&format=infinite → {list, hasMore}
 *   Ids de las listas por defecto de OnlyFans: fans, following, rebill_on (Renew On), rebill_off (Renew Off), recent, tagged, purchased.
 * 10 es el tamaño de página que usa la propia web. Entre dos peticiones de la misma cuenta pasa el hueco normal (1,5 s).
 * Si OnlyFans responde 429, 401 o 400 la lectura se para y se marca como incompleta: nunca se da por completa una lista cortada.
 */
export const OF_PAGE_SIZE = 10;
export const OF_PAGE_CAP = 1_500;

export type OfListKey = "active" | "expired" | "following" | "rebill_on" | "rebill_off";

export const OF_LIST_PATHS: Record<OfListKey, (offset: number) => string> = {
  active: (offset) => `/api2/v2/subscriptions/subscribers?type=active&limit=${OF_PAGE_SIZE}&offset=${offset}&format=infinite`,
  expired: (offset) => `/api2/v2/subscriptions/subscribers?type=expired&limit=${OF_PAGE_SIZE}&offset=${offset}&format=infinite`,
  following: (offset) => `/api2/v2/lists/following/users?limit=${OF_PAGE_SIZE}&offset=${offset}&format=infinite`,
  rebill_on: (offset) => `/api2/v2/lists/rebill_on/users?limit=${OF_PAGE_SIZE}&offset=${offset}&format=infinite`,
  rebill_off: (offset) => `/api2/v2/lists/rebill_off/users?limit=${OF_PAGE_SIZE}&offset=${offset}&format=infinite`,
};

export type OfUserRow = FanRow & {
  tipsCents: number | null;
  messagesCents: number | null;
  subscribesCents: number | null;
  postsCents: number | null;
};

export type OfListRead = {
  key: OfListKey;
  /** La lectura llegó hasta el final (hasMore=false o página vacía). */
  complete: boolean;
  pages: number;
  reason: string | null;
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
 * Pagina una lista hasta el final. `status` fuerza el estado de los fans de las listas de suscriptores
 * (la ruta ya dice si son activos o caducados), para no depender de adivinarlo por la fecha.
 */
export async function readOfList(get: OfGet, key: OfListKey, now: Date = new Date()): Promise<OfListRead> {
  const forced = key === "active" ? "active" : key === "expired" ? "expired" : null;
  const byKey = new Map<string, OfUserRow>();
  let pages = 0;
  for (let page = 0; page < OF_PAGE_CAP; page += 1) {
    const read = await get(OF_LIST_PATHS[key](page * OF_PAGE_SIZE));
    if (!read.ok) return { key, complete: false, pages, reason: read.reason ?? `OnlyFans respondió ${read.status ?? "sin estado"}.`, fans: [...byKey.values()] };
    const items = listItems(read.body);
    if (!items) return { key, complete: false, pages, reason: "OnlyFans no devolvió la lista con el formato esperado.", fans: [...byKey.values()] };
    pages += 1;
    for (const item of items) {
      const row = parseFansJson([item], now)[0];
      if (!row) continue;
      byKey.set(row.fanKey, { ...row, status: forced ?? row.status, ...breakdownOf(item) });
    }
    if (items.length === 0 || !hasMoreOf(read.body, items.length)) return { key, complete: true, pages, reason: null, fans: [...byKey.values()] };
  }
  return { key, complete: false, pages, reason: "Se llegó al tope de páginas.", fans: [...byKey.values()] };
}

/** Un GET firmado a OnlyFans con el hueco normal entre peticiones. Nunca escribe. */
export function signedGet(state: StorageStateFile, deps: SignedChatDeps): OfGet {
  return async (path) => {
    const auth = sessionForApi(state, deps.now());
    if ("reason" in auth) return { ok: false, status: null, body: null, reason: "La sesión de OnlyFans no está lista.", stop: true };
    const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
    if (deps.accountId && deps.sleep) await awaitAccountGap(deps.accountId, deps.now, deps.sleep, deps.minGapMs ?? REQUEST_GAP_MS);
    const response = await deps.fetch(`https://onlyfans.com${path}`, { method: "GET", headers: signedHeaders(rules, path, auth, deps.now()) });
    if (response.status === 401) return { ok: false, status: 401, body: null, reason: "OnlyFans ha rechazado la sesión.", stop: true };
    if (response.status === 400) return { ok: false, status: 400, body: null, reason: "OnlyFans rechazó la firma.", stop: true };
    if (response.status === 429) return { ok: false, status: 429, body: null, reason: "OnlyFans pide esperar.", stop: true };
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

export type OfListsSummary = Array<{ key: OfListKey; fans: number; complete: boolean; reason: string | null }>;

/**
 * Lee, en este orden, activos, caducados, Renew On, Renew Off y Following. Si una lectura se corta por 429/401/400 no sigue con las demás.
 * Guarda los fans en `of_fan_read` (sin pisar con vacío un dato que ya había) y la pertenencia a cada lista.
 * Una lista incompleta guarda lo leído pero queda marcada `complete = false`: las listas de fans no la usan como cifra segura.
 */
export async function syncOfUserLists(sql: ReadSql, creatorId: string, get: OfGet, now: Date = new Date(), log: (line: string) => void = () => undefined): Promise<OfListsSummary> {
  const order: OfListKey[] = ["active", "expired", "rebill_on", "rebill_off", "following"];
  const summary: OfListsSummary = [];
  for (const key of order) {
    const read = await readOfList(get, key, now);
    await saveOfList(sql, creatorId, read, now);
    log(`[fanlink:listas-of] creator=${creatorId} lista=${key} fans=${read.fans.length} paginas=${read.pages} completa=${read.complete}${read.reason ? ` motivo=${read.reason}` : ""}`);
    summary.push({ key, fans: read.fans.length, complete: read.complete, reason: read.reason });
    if (!read.complete && /rechaz|esperar|sesión/.test(read.reason ?? "")) break;
  }
  return summary;
}

export async function saveOfList(sql: ReadSql, creatorId: string, read: OfListRead, now: Date = new Date()): Promise<void> {
  const at = now.toISOString();
  await sql.query("begin");
  try {
    const subscribers = read.key === "active" || read.key === "expired";
    const known = new Set((await sql.query<{ fan_key: string }>("select fan_key from of_fan_read where creator_id = $1", [creatorId])).map((row) => row.fan_key));
    for (const row of read.fans) {
      if (!subscribers && !known.has(row.fanKey)) {
        // Las listas Renew On/Off traen fans con suscripción activa. Following puede traer gente que no es fan: no se inventa su estado.
        if (read.key === "following") continue;
      }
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
          subscribers ? row.status : "active",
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
    if (keys.length) {
      await sql.query(
        "insert into of_list_member (creator_id, list_key, fan_key, synced_at) select $1, $2, key, $4 from unnest($3::text[]) as key on conflict (creator_id, list_key, fan_key) do update set synced_at = excluded.synced_at",
        [creatorId, read.key, keys, at],
      );
    }
    await sql.query(
      `insert into of_list_sync (creator_id, list_key, fans_count, complete, pages, reason, synced_at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (creator_id, list_key) do update set fans_count = excluded.fans_count, complete = excluded.complete,
         pages = excluded.pages, reason = excluded.reason, synced_at = excluded.synced_at`,
      [creatorId, read.key, keys.length, read.complete, read.pages, read.reason, at],
    );
    await sql.query("commit");
  } catch (error) {
    await sql.query("rollback").catch(() => undefined);
    throw error;
  }
}
