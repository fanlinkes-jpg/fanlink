import { noticeHandleOf, notificationOpensChat, type NotificationKind } from "../../../src/lib/notifications.ts";

type NoticeSql = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

export type NoticeFanTarget = {
  fanKey: string;
  threadKey: string | null;
  fanHandle: string;
  source: "thread" | "fan" | "onlyfans";
};

export type NoticeFanRequest = (path: string) => Promise<{ ok: boolean; status: number; body: unknown }>;

const MISS = Symbol("miss");
const CACHE_TTL_MS = 10 * 60_000;
const cache = new Map<string, { at: number; value: NoticeFanTarget | typeof MISS }>();

/** Tope de usuarios por petición: el panel muestra 10 y, si se expande, no disparamos una ráfaga. */
const OF_RESOLVE_CAP = 10;

export function clearNoticeFanCache(): void {
  cache.clear();
}

export function noticeUserPath(handle: string): string | null {
  const user = noticeHandleOf(handle);
  if (!user || !/^[a-z0-9_]{3,40}$/i.test(user)) return null;
  return `/api2/v2/users/${encodeURIComponent(user)}`;
}

export function noticeUserFromBody(body: unknown): { fanKey: string; fanHandle: string | null } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const idRaw = record.id ?? record.userId;
  const fanKey = typeof idRaw === "number" && Number.isInteger(idRaw) && idRaw > 0
    ? String(idRaw)
    : typeof idRaw === "string" && /^\d{1,18}$/.test(idRaw.trim())
      ? idRaw.trim()
      : null;
  if (!fanKey) return null;
  const username = typeof record.username === "string" ? noticeHandleOf(record.username) : null;
  return { fanKey, fanHandle: username };
}

export async function resolveNoticeFansFromLocal(
  sql: NoticeSql,
  creatorId: string,
  handles: readonly string[],
): Promise<Map<string, NoticeFanTarget>> {
  const wanted = [...new Set(handles.map((handle) => noticeHandleOf(handle)).filter((handle): handle is string => Boolean(handle)))];
  const found = new Map<string, NoticeFanTarget>();
  if (wanted.length === 0) return found;
  const threads = await sql.query<{ thread_key: string; fan_key: string | null; fan_handle: string | null }>(
    `select thread_key, fan_key, fan_handle
       from of_chat_thread
      where creator_id = $1
        and lower(regexp_replace(coalesce(fan_handle, ''), '^@', '')) = any($2::text[])
      order by last_message_at desc nulls last`,
    [creatorId, wanted],
  );
  for (const row of threads) {
    const handle = noticeHandleOf(row.fan_handle);
    if (!handle || found.has(handle)) continue;
    const fanKey = row.fan_key?.trim() || row.thread_key;
    if (!fanKey) continue;
    found.set(handle, { fanKey, threadKey: row.thread_key, fanHandle: handle, source: "thread" });
  }
  const missing = wanted.filter((handle) => !found.has(handle));
  if (missing.length === 0) return found;
  const fans = await sql.query<{ fan_key: string; handle: string | null }>(
    `select fan_key, handle
       from of_fan_read
      where creator_id = $1
        and lower(regexp_replace(coalesce(handle, ''), '^@', '')) = any($2::text[])`,
    [creatorId, missing],
  );
  for (const row of fans) {
    const handle = noticeHandleOf(row.handle);
    if (!handle || found.has(handle) || !row.fan_key) continue;
    found.set(handle, { fanKey: row.fan_key, threadKey: null, fanHandle: handle, source: "fan" });
  }
  return found;
}

export function applyNoticeFanTargets<T extends {
  kind: NotificationKind;
  fanKey: string | null;
  threadKey: string | null;
  fanHandle?: string | null;
}>(rows: readonly T[], byHandle: Map<string, NoticeFanTarget>): T[] {
  return rows.map((row) => {
    if (!notificationOpensChat(row.kind) || row.fanKey || row.threadKey) return row;
    const handle = noticeHandleOf(row.fanHandle);
    const hit = handle ? byHandle.get(handle) : undefined;
    if (!hit) return row;
    return { ...row, fanKey: hit.fanKey, threadKey: row.threadKey ?? hit.threadKey };
  });
}

export async function resolveNoticeFan(
  sql: NoticeSql,
  creatorId: string,
  handle: string,
  options: { request?: NoticeFanRequest; now?: number } = {},
): Promise<NoticeFanTarget | null> {
  const user = noticeHandleOf(handle);
  if (!user) return null;
  const local = await resolveNoticeFansFromLocal(sql, creatorId, [user]);
  const fromDb = local.get(user);
  if (fromDb) return fromDb;
  const now = options.now ?? Date.now();
  const key = `${creatorId}:${user}`;
  const cached = cache.get(key);
  if (cached && now - cached.at < CACHE_TTL_MS) {
    return cached.value === MISS ? null : cached.value;
  }
  if (!options.request) return null;
  const path = noticeUserPath(user);
  if (!path) return null;
  const page = await options.request(path);
  const parsed = page.ok ? noticeUserFromBody(page.body) : null;
  if (!parsed) {
    cache.set(key, { at: now, value: MISS });
    return null;
  }
  const target: NoticeFanTarget = {
    fanKey: parsed.fanKey,
    threadKey: null,
    fanHandle: parsed.fanHandle ?? user,
    source: "onlyfans",
  };
  // Si ya había un hilo con ese fan_key, usamos su thread_key.
  const byId = await sql.query<{ thread_key: string }>(
    `select thread_key from of_chat_thread
      where creator_id = $1 and (fan_key = $2 or thread_key = $2)
      order by last_message_at desc nulls last
      limit 1`,
    [creatorId, parsed.fanKey],
  );
  if (byId[0]?.thread_key) target.threadKey = byId[0].thread_key;
  cache.set(key, { at: now, value: target });
  await rememberNoticeFan(sql, creatorId, user, target);
  return target;
}

export async function resolveMissingNoticeFans(
  sql: NoticeSql,
  creatorId: string,
  handles: readonly string[],
  options: { request?: NoticeFanRequest; now?: number } = {},
): Promise<Map<string, NoticeFanTarget>> {
  const found = await resolveNoticeFansFromLocal(sql, creatorId, handles);
  if (!options.request) return found;
  const pending = [...new Set(handles.map((handle) => noticeHandleOf(handle)).filter((handle): handle is string => Boolean(handle)))]
    .filter((handle) => !found.has(handle))
    .slice(0, OF_RESOLVE_CAP);
  for (const handle of pending) {
    const hit = await resolveNoticeFan(sql, creatorId, handle, options);
    if (hit) found.set(handle, hit);
  }
  return found;
}

async function rememberNoticeFan(
  sql: NoticeSql,
  creatorId: string,
  handle: string,
  target: NoticeFanTarget,
): Promise<void> {
  await sql.query(
    `update of_notification
        set fan_key = coalesce(fan_key, $3),
            thread_key = coalesce(thread_key, $4)
      where creator_id = $1
        and fan_key is null
        and thread_key is null
        and lower(regexp_replace(coalesce(fan_handle, ''), '^@', '')) = $2`,
    [creatorId, handle, target.fanKey, target.threadKey],
  );
}
