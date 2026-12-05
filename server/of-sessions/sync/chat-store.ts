import { liveViewDebug } from "../live/debug.ts";
import { vaultFolderMark } from "./vault-model.ts";
import { normalizeOutboundText, outboundTextDelta, OUTBOUND_TIE_MS, type OutboundDraft } from "./author-match.ts";
import { ONLINE_STALE_REASON } from "../send/online-claim.ts";
import { newFanEvents, collapseFans, type ChatMessage, type ChatThread, type ChatUser, type FanMessageEvent } from "./chats.ts";
import { decodeMedia, encodeMedia, oldestCursor } from "./history.ts";
import { withSqlTransaction, type ReadSql } from "./store.ts";
import type { OpenThreadGap } from "./open-thread-refresh.ts";
import { columnExists } from "./schema-columns.ts";
import { CHAT_READ_MARK, invalidateChatViews } from "./chat-view-cache.ts";

const ORIGIN = "onlyfans";
const RECENT_MESSAGES = 60;
const markedReadAt = new Map<string, number>();

/** El POST de marcar leído ganó. Las lecturas empezadas antes no reponen el número. */
export function noteUnreadMarked(creatorId: string, threadKey: string, atMs: number): void {
  markedReadAt.set(`${creatorId}\0${threadKey}`, atMs);
}

export function clearUnreadMarks(): void {
  markedReadAt.clear();
}

export type StoredThread = ChatThread & { creatorId: string; syncedAt: string };
export type StoredChatMessage = ChatMessage & {
  creatorId: string;
  syncedAt: string;
  authorId: string | null;
  authorName: string | null;
  unsended?: boolean;
  unsendedById?: string | null;
  unsendedByName?: string | null;
  unsendedAt?: string | null;
};
export type ChatMeta = {
  creatorId: string;
  consecutiveFailures: number;
  lastAttemptAt: string | null;
  syncedAt: string | null;
  status: "idle" | "ok" | "error";
  reason: string | null;
};

type UpsertSet = Array<[column: string, expression: string, compare?: boolean]>;

/**
 * `set` y `where` del upsert desde una sola lista. Si ninguna columna cambia no se escribe la fila:
 * así `synced_at` (que mira el aviso en directo) solo se mueve cuando hay un dato nuevo.
 */
function upsertSet(table: string, sets: UpsertSet): string {
  const compared = sets.filter(([, , compare]) => compare !== false);
  const current = compared.map(([column]) => `${table}.${column}`).join(", ");
  const next = compared.map(([, expression]) => expression).join(", ");
  const guard = compared.length > 1 ? `(${current}) is distinct from (${next})` : `${current} is distinct from ${next}`;
  return `${sets.map(([column, expression]) => `${column} = ${expression}`).join(",\n           ")}\n         where ${guard}\n         returning 1 ${CHAT_READ_MARK}`;
}

function threadUpsertSet(keepSeen: boolean, keepSub: boolean, keepFlags = false): string {
  const t = "of_chat_thread";
  const sets: UpsertSet = [
    ["fan_key", `coalesce(excluded.fan_key, ${t}.fan_key)`],
    ["fan_handle", `coalesce(excluded.fan_handle, ${t}.fan_handle)`],
    ["fan_name", `coalesce(excluded.fan_name, ${t}.fan_name)`],
    ["last_message_at", `case
             when excluded.last_message_at is null then ${t}.last_message_at
             when ${t}.last_message_at is null or excluded.last_message_at > ${t}.last_message_at then excluded.last_message_at
             else ${t}.last_message_at
           end`],
    ["excerpt", `case
             when excluded.last_message_at is null then ${t}.excerpt
             when ${t}.last_message_at is null or excluded.last_message_at >= ${t}.last_message_at then excluded.excerpt
             else ${t}.excerpt
           end`],
    ["unread", `coalesce(excluded.unread, ${t}.unread)`],
    ["synced_at", "excluded.synced_at", false],
    ["last_from_fan", `case
             when excluded.last_message_at is null then ${t}.last_from_fan
             when ${t}.last_message_at is null or excluded.last_message_at >= ${t}.last_message_at then excluded.last_from_fan
             else ${t}.last_from_fan
           end`],
    ["spent_cents", `coalesce(excluded.spent_cents, ${t}.spent_cents)`],
    ["subscribes_cents", `coalesce(excluded.subscribes_cents, ${t}.subscribes_cents)`],
    ["tips_cents", `coalesce(excluded.tips_cents, ${t}.tips_cents)`],
    ["posts_cents", `coalesce(excluded.posts_cents, ${t}.posts_cents)`],
    ["messages_cents", `coalesce(excluded.messages_cents, ${t}.messages_cents)`],
    ["avatar_url", `coalesce(excluded.avatar_url, ${t}.avatar_url)`],
    ["is_online", `coalesce(excluded.is_online, ${t}.is_online)`],
    ["sub_price_cents", `case when excluded.sub_price_cents > 0 then excluded.sub_price_cents else coalesce(${t}.sub_price_cents, excluded.sub_price_cents) end`],
    ["sub_expires_at", `coalesce(excluded.sub_expires_at, ${t}.sub_expires_at)`],
    ["renew_auto", `coalesce(excluded.renew_auto, ${t}.renew_auto)`],
    ["fan_lists", `coalesce(excluded.fan_lists, ${t}.fan_lists)`],
  ];
  if (keepSub) {
    sets.push(["sub_started_at", `coalesce(excluded.sub_started_at, ${t}.sub_started_at)`]);
    sets.push(["sub_months", `coalesce(excluded.sub_months, ${t}.sub_months)`]);
  }
  if (keepFlags) {
    sets.push(["notifications_muted", `coalesce(excluded.notifications_muted, ${t}.notifications_muted)`]);
    sets.push(["with_creator", `coalesce(excluded.with_creator, ${t}.with_creator)`]);
  }
  if (keepSeen) {
    sets.push(["last_seen_at", `case
             when excluded.last_seen_at is null then ${t}.last_seen_at
             when ${t}.last_seen_at is null or excluded.last_seen_at > ${t}.last_seen_at then excluded.last_seen_at
             else ${t}.last_seen_at
           end`]);
  }
  return upsertSet(t, sets);
}

function newestThreadUpsertSet(): string {
  const t = "of_chat_thread";
  return upsertSet(t, [
    ["fan_key", `coalesce(${t}.fan_key, excluded.fan_key)`],
    ["last_message_at", `case
             when ${t}.last_message_at is null or excluded.last_message_at > ${t}.last_message_at then excluded.last_message_at
             else ${t}.last_message_at
           end`],
    ["excerpt", `case
             when ${t}.last_message_at is null or excluded.last_message_at >= ${t}.last_message_at then excluded.excerpt
             else ${t}.excerpt
           end`],
    ["last_from_fan", `case
             when ${t}.last_message_at is null or excluded.last_message_at >= ${t}.last_message_at then excluded.last_from_fan
             else ${t}.last_from_fan
           end`],
    ["synced_at", "excluded.synced_at", false],
  ]);
}

function messageUpsertSet(keepHidden: boolean, keepUnsent: boolean, keepPinned: boolean, keepBookmarked: boolean): string {
  const m = "of_chat_message";
  const keep = (column: string) => keepUnsent
    ? `case when ${m}.unsended is true then ${m}.${column} else excluded.${column} end`
    : `excluded.${column}`;
  const sets: UpsertSet = [
    ["body", keep("body")],
    ["from_fan", "excluded.from_fan"],
    ["sent_at", "excluded.sent_at"],
    ["price_cents", keep("price_cents")],
    ["purchased", "excluded.purchased"],
    ["synced_at", "excluded.synced_at", false],
    ["author_id", `coalesce(${m}.author_id, excluded.author_id)`, false],
    ["seen", "excluded.seen"],
    ["automatic", "excluded.automatic"],
    ["media_count", keep("media_count")],
    ["media_seconds", keep("media_seconds")],
    ["media_preview", keep("media_preview")],
    ["media_json", keep("media_json")],
    ["liked", "excluded.liked"],
    ["reply_body", "excluded.reply_body"],
    ["event_kind", "excluded.event_kind"],
    ["event_cents", "excluded.event_cents"],
  ];
  if (keepHidden) sets.push(["hidden", `${m}.hidden`, false]);
  if (keepUnsent) {
    sets.push(["unsended", `${m}.unsended`, false]);
    sets.push(["unsended_by_id", `${m}.unsended_by_id`, false]);
    sets.push(["unsended_by_name", `${m}.unsended_by_name`, false]);
    sets.push(["unsended_at", `${m}.unsended_at`, false]);
  }
  if (keepPinned) sets.push(["pinned", `coalesce(excluded.pinned, ${m}.pinned)`]);
  if (keepBookmarked) sets.push(["bookmarked", `coalesce(excluded.bookmarked, ${m}.bookmarked)`]);
  return upsertSet(m, sets);
}

export const upsertSetsForTest = { threadUpsertSet, newestThreadUpsertSet, messageUpsertSet };

export async function saveChatRead(
  sql: ReadSql,
  creatorId: string,
  read: {
    threads: ChatThread[];
    messages: ChatMessage[];
    reason: string | null;
    jsonPaths: string[];
    /** `head` es la primera página. Solo se pisan los hilos que vienen en `threads`. */
    list?: "full" | "head" | "none";
    /** Momento en que empezó la lectura. Una lista anterior a marcar leído no repone el número. */
    startedAt?: string;
    /** `keep`: no toca el estado de sincronización (un refresco de un hilo no borra un error previo de la lista). */
    syncState?: "write" | "keep";
    /** false en historial y en las páginas del hueco: no avisa de mensajes viejos que se acaban de guardar. */
    alerts?: boolean;
    /** Solo avisa de mensajes del fan con sent_at >= este momento (ISO). */
    alertsAfter?: string;
  },
  now = new Date(),
): Promise<FanMessageEvent[]> {
  const syncedAt = now.toISOString();
  const names = new Map(read.threads.map((thread) => [thread.fanKey ?? "", thread.fanName]));
  let events: Awaited<ReturnType<typeof newFanEvents>> = [];
  if (read.alerts !== false) {
    const keys = read.messages.map((message) => message.messageKey).filter(Boolean);
    const known = keys.length === 0 ? [] : await sql.query<{ message_key: string }>(
      "select message_key from of_chat_message where creator_id = $1 and message_key = any($2::text[])",
      [creatorId, keys],
    );
    events = newFanEvents(creatorId, new Set(known.map((row) => row.message_key)), read.messages, names, read.alertsAfter ?? null);
  }
  const failed = Boolean(clean(read.reason));
  const previous = await sql.query<{ chat_failures: number | string | null }>(
    "select chat_failures from of_sync_state where creator_id = $1",
    [creatorId],
  );
  const failures = failed ? Number(previous[0]?.chat_failures ?? 0) + 1 : 0;
  // Fuera de la transacción: la conexión fijada es nueva cada vez y no recordaría la respuesta.
  const keepSeen = await threadHasColumn(sql, "last_seen_at");
  const keepSub = await threadHasColumn(sql, "sub_started_at");
  const keepFlags = await threadHasColumn(sql, "notifications_muted");
  const keepHidden = await messageHasColumn(sql, "hidden");
  const keepPinned = await messageHasColumn(sql, "pinned");
  const keepBookmarked = await messageHasColumn(sql, "bookmarked");
  const keepUnsent = await messageHasColumn(sql, "unsended");
  const sendStateReady = await outboundSendStateReady(sql);
  let wrote = 0;
  await withSqlTransaction(sql, async (sql) => {
    const flagInsert = `${keepPinned ? ", pinned" : ""}${keepBookmarked ? ", bookmarked" : ""}`;
    const flagValues = `${keepPinned ? ", $22" : ""}${keepBookmarked ? (keepPinned ? ", $23" : ", $22") : ""}`;
    for (const thread of read.threads) {
      wrote += (await sql.query(
        `insert into of_chat_thread (
           creator_id, thread_key, fan_key, fan_handle, fan_name, last_message_at, excerpt, unread, synced_at, origin,
           last_from_fan, spent_cents, subscribes_cents, tips_cents, posts_cents, messages_cents,
           avatar_url, is_online, sub_price_cents, sub_expires_at, renew_auto, fan_lists${keepSeen ? ", last_seen_at" : ""}${keepSub ? ", sub_started_at, sub_months" : ""}${keepFlags ? ", notifications_muted, with_creator" : ""}
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22${keepSeen ? ", $23" : ""}${keepSub ? `, $${keepSeen ? 24 : 23}, $${keepSeen ? 25 : 24}` : ""}${keepFlags ? `, $${22 + (keepSeen ? 1 : 0) + (keepSub ? 2 : 0) + 1}, $${22 + (keepSeen ? 1 : 0) + (keepSub ? 2 : 0) + 2}` : ""})
         on conflict (creator_id, thread_key) do update set
           ${threadUpsertSet(keepSeen, keepSub, keepFlags)}`,
        [
          creatorId,
          thread.threadKey,
          thread.fanKey,
          thread.fanHandle,
          thread.fanName,
          thread.lastMessageAt,
          thread.excerpt,
          thread.unread,
          syncedAt,
          ORIGIN,
          thread.lastFromFan,
          thread.spentCents,
          thread.subscribesCents,
          thread.tipsCents,
          thread.postsCents,
          thread.messagesCents,
          thread.avatarUrl,
          thread.online,
          thread.subPriceCents,
          thread.subExpiresAt,
          thread.renewAuto,
          thread.lists?.length ? thread.lists.join("\n") : null,
          ...(keepSeen ? [thread.lastSeenAt ?? null] : []),
          ...(keepSub ? [thread.subStartedAt ?? null, thread.subMonths ?? null] : []),
          ...(keepFlags ? [thread.notificationsMuted ?? null, thread.withCreator ?? null] : []),
        ],
      )).length;
    }
    for (const message of read.messages) {
      wrote += (await sql.query(
        `insert into of_chat_message (
           creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, price_cents, purchased, synced_at, origin, author_id, seen, automatic,
           media_count, media_seconds, media_preview, media_json, liked, reply_body, event_kind, event_cents${flagInsert}
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, null, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21${flagValues})
         on conflict (creator_id, message_key) do update set
           ${messageUpsertSet(keepHidden, keepUnsent, keepPinned, keepBookmarked)}`,
        [
          creatorId,
          message.messageKey,
          message.threadKey,
          message.fanKey,
          message.fromFan,
          message.body || (message.eventKind ? " " : " "),
          message.sentAt,
          message.priceCents,
          message.purchased,
          syncedAt,
          ORIGIN,
          message.seen,
          message.automatic,
          message.mediaCount ?? null,
          message.mediaSeconds ?? null,
          message.mediaPreview ?? null,
          encodeMedia(message.media),
          message.liked ?? null,
          message.replyBody ?? null,
          message.eventKind ?? null,
          message.eventCents ?? null,
          ...(keepPinned ? [message.pinned === true] : []),
          ...(keepBookmarked ? [message.bookmarked === true] : []),
        ],
      )).length;
    }
    await attachOutboundAuthors(sql, creatorId, read.messages, sendStateReady);
    await noteHistoryCursor(sql, creatorId);
    const newest = new Map<string, ChatMessage>();
    for (const message of read.messages) {
      const current = newest.get(message.threadKey);
      if (!current || message.sentAt > current.sentAt) newest.set(message.threadKey, message);
    }
    for (const message of newest.values()) {
      wrote += (await sql.query(
        `insert into of_chat_thread (
           creator_id, thread_key, fan_key, last_message_at, excerpt, unread, synced_at, origin, last_from_fan
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (creator_id, thread_key) do update set
           ${newestThreadUpsertSet()}`,
        [
          creatorId,
          message.threadKey,
          message.fanKey,
          message.sentAt,
          (message.body || "").replace(/\s+/g, " ").trim().slice(0, 180),
          null,
          syncedAt,
          ORIGIN,
          message.fromFan,
        ],
      )).length;
    }
    for (const event of events) {
      await sql.query(
        `insert into of_fan_message_event (id, creator_id, fan_key, fan_name, excerpt, sent_at)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do nothing`,
        [event.id, event.creatorId, event.fanKey, event.fanName, event.excerpt, event.sentAt],
      );
    }
    if (read.syncState !== "keep") await sql.query(
      `insert into of_sync_state (
         creator_id, origin, chat_synced_at, chat_last_attempt_at, chat_failures, chat_status, chat_reason
       ) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (creator_id) do update set
         chat_synced_at = case when $6 = 'ok' then excluded.chat_synced_at else of_sync_state.chat_synced_at end,
         chat_last_attempt_at = excluded.chat_last_attempt_at,
         chat_failures = excluded.chat_failures,
         chat_status = excluded.chat_status,
         chat_reason = excluded.chat_reason`,
      [creatorId, ORIGIN, syncedAt, syncedAt, failures, failed ? "error" : "ok", clean(read.reason)],
    );
  });
  if (wrote > 0) invalidateChatViews();
  if (liveViewDebug()) {
    for (const event of events) {
      const fan = vaultFolderMark(event.fanKey ?? event.fanName ?? "fan");
      console.info(`[fanlink:chat] new_fan_message creator=${vaultFolderMark(event.creatorId)} fan=${fan} at=${event.sentAt}`);
    }
  }
  return events;
}

/** Lo que decide si un mensaje ya guardado cambió: texto, precio, compra y visto. */
export function messageSignature(message: { body: string; priceCents: number | null; purchased: boolean | null; seen: boolean | null }): string {
  const body = (message.body || " ").trim();
  return JSON.stringify([body, message.priceCents ?? null, message.purchased ?? null, message.seen ?? null]);
}

/** Firma de lo guardado para esas claves de un hilo. Una clave que no aparece no está guardada. */
export async function storedMessageSignatures(
  sql: ReadSql,
  creatorId: string,
  threadKey: string,
  keys: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (keys.length === 0) return out;
  const rows = await sql.query<{ message_key: string; body: string | null; price_cents: number | string | null; purchased: boolean | null; seen: boolean | null }>(
    "select message_key, body, price_cents, purchased, seen from of_chat_message where creator_id = $1 and thread_key = $2 and message_key = any($3::text[])",
    [creatorId, threadKey, keys],
  );
  for (const row of rows) {
    out.set(row.message_key, messageSignature({
      body: row.body ?? "",
      priceCents: row.price_cents == null ? null : Number(row.price_cents),
      purchased: row.purchased ?? null,
      seen: row.seen ?? null,
    }));
  }
  return out;
}

/** Hueco abierto del hilo (refresco al abrir), o null si no hay. */
export async function readOpenGap(sql: ReadSql, creatorId: string, threadKey: string): Promise<OpenThreadGap | null> {
  const rows = await sql.query<{ cursor: string; linked_top: string | null; upper_cursor: string | null }>(
    "select cursor, linked_top, upper_cursor from of_chat_open_gap where creator_id = $1 and thread_key = $2",
    [creatorId, threadKey],
  );
  const row = rows[0];
  if (!row) return null;
  return { cursor: row.cursor, linkedTop: row.linked_top ?? null, upperCursor: row.upper_cursor ?? null };
}

/** Guarda el hueco del hilo; `null` lo cierra. */
export async function writeOpenGap(sql: ReadSql, creatorId: string, threadKey: string, gap: OpenThreadGap | null): Promise<void> {
  if (gap == null) {
    await sql.query("delete from of_chat_open_gap where creator_id = $1 and thread_key = $2", [creatorId, threadKey]);
    return;
  }
  await sql.query(
    `insert into of_chat_open_gap (creator_id, thread_key, cursor, linked_top, upper_cursor) values ($1, $2, $3, $4, $5)
     on conflict (creator_id, thread_key) do update set
       cursor = excluded.cursor, linked_top = excluded.linked_top, upper_cursor = excluded.upper_cursor, updated_at = now()`,
    [creatorId, threadKey, gap.cursor, gap.linkedTop, gap.upperCursor ?? null],
  );
}

/** Mensaje guardado más nuevo del hilo que es estrictamente más antiguo que `below`. */
export async function storedTopBelow(sql: ReadSql, creatorId: string, threadKey: string, below: string): Promise<string | null> {
  if (!/^[0-9]+$/.test(below)) return null;
  const rows = await sql.query<{ message_key: string }>(
    `select message_key from of_chat_message
      where creator_id = $1 and thread_key = $2 and message_key ~ '^[0-9]+$'
        and message_key::numeric < $3::numeric
      order by message_key::numeric desc
      limit 1`,
    [creatorId, threadKey, below],
  );
  return rows[0]?.message_key ?? null;
}

/** Hay algún mensaje guardado de ese hilo. */
export async function threadHasStoredMessages(sql: ReadSql, creatorId: string, threadKey: string): Promise<boolean> {
  const rows = await sql.query<{ one: number }>(
    "select 1 as one from of_chat_message where creator_id = $1 and thread_key = $2 limit 1",
    [creatorId, threadKey],
  );
  return rows.length > 0;
}

/** Rellena nombre, foto y gasto cuando la lista de chats venía sin la ficha. No pisa un dato que ya existe. */
function threadHasColumn(sql: ReadSql, column: string): Promise<boolean> {
  return columnExists(sql, "of_chat_thread", column);
}

function messageHasColumn(sql: ReadSql, column: string): Promise<boolean> {
  return columnExists(sql, "of_chat_message", column);
}

async function hiddenMessageFilter(sql: ReadSql): Promise<string> {
  return (await messageHasColumn(sql, "hidden")) ? " and coalesce(m.hidden, false) = false" : "";
}

async function messageMenuFlagSelect(sql: ReadSql): Promise<string> {
  const pinned = await messageHasColumn(sql, "pinned");
  const bookmarked = await messageHasColumn(sql, "bookmarked");
  const unsended = await messageHasColumn(sql, "unsended");
  const pins = `${pinned ? ", m.pinned" : ", null::boolean as pinned"}${bookmarked ? ", m.bookmarked" : ", null::boolean as bookmarked"}`;
  const unsent = unsended
    ? ", coalesce(m.unsended, false) as unsended, m.unsended_by_id, m.unsended_by_name, m.unsended_at"
    : ", false as unsended, null::text as unsended_by_id, null::text as unsended_by_name, null::timestamptz as unsended_at";
  return `${pins}${unsent}`;
}

export async function saveFanCards(sql: ReadSql, creatorId: string, users: ChatUser[]): Promise<void> {
  const keepSeen = await threadHasColumn(sql, "last_seen_at");
  const keepSub = await threadHasColumn(sql, "sub_started_at");
  for (const user of users) {
    if (!user.id) continue;
    await sql.query(
      `update of_chat_thread set
         fan_name = coalesce(fan_name, $3),
         fan_handle = coalesce(fan_handle, $4),
         avatar_url = coalesce(avatar_url, $5),
         spent_cents = coalesce(spent_cents, $6),
         subscribes_cents = coalesce(subscribes_cents, $7),
         tips_cents = coalesce(tips_cents, $8),
         posts_cents = coalesce(posts_cents, $9),
         messages_cents = coalesce(messages_cents, $10),
         is_online = coalesce($11, is_online),
         sub_price_cents = case when $12::integer > 0 then $12::integer else coalesce(sub_price_cents, $12::integer) end,
         sub_expires_at = coalesce(sub_expires_at, $13),
         renew_auto = coalesce(renew_auto, $14)
         ${keepSeen ? `, last_seen_at = case
           when $15::timestamptz is null then last_seen_at
           when last_seen_at is null or $15::timestamptz > last_seen_at then $15::timestamptz
           else last_seen_at
         end` : ""}
         ${keepSub ? `, sub_started_at = coalesce(sub_started_at, $${keepSeen ? 16 : 15}::timestamptz), sub_months = coalesce(sub_months, $${keepSeen ? 17 : 16}::integer)` : ""}
       where creator_id = $1 and (fan_key = $2 or thread_key = $2)`,
      [
        creatorId,
        user.id,
        user.name,
        user.username,
        user.avatarUrl,
        user.spentCents,
        user.subscribesCents,
        user.tipsCents,
        user.postsCents,
        user.messagesCents,
        user.online,
        user.subPriceCents,
        user.subExpiresAt,
        user.renewAuto,
        ...(keepSeen ? [user.lastSeenAt] : []),
        ...(keepSub ? [user.subStartedAt ?? null, user.subMonths ?? null] : []),
      ],
    );
  }
}

/**
 * `full`: hasta 60 mensajes por hilo (uso interno, no para el navegador).
 * `digest`: lo mínimo para la bandeja. Por hilo, el último mensaje, el último propio y hasta 2 de
 *   propina o compra, sin medios y con el texto recortado. El hilo abierto (`open`) va completo (60).
 * `none`: solo hilos.
 */
export type ChatMessageMode = "full" | "digest" | "none";
export const DIGEST_BODY_CHARS = 500;
export const OPEN_THREAD_MESSAGES = 60;

/**
 * Resumen por hilo sin recorrer todos los mensajes: por cada hilo sale el último, el último propio,
 * los dos últimos avisos de compra o propina y, solo en el hilo abierto, los últimos OPEN_THREAD_MESSAGES.
 * Cada parte es una búsqueda por el índice (creator_id, thread_key, sent_at desc) de la 0090.
 * Fuera del hilo abierto no viaja el media_preview (la galería y los PPV solo lo leen del hilo abierto).
 */
export function digestMessagesSql(input: {
  filter: string;
  hiddenFilter: string;
  flagSelect: string;
  openCreatorParam: number;
  openThreadParam: number;
}): string {
  const { filter, hiddenFilter, flagSelect } = input;
  const open = `t.creator_id = $${input.openCreatorParam} and t.thread_key = $${input.openThreadParam}`;
  const pick = (extra: string, limit: number | string) => `(select m.creator_id, m.message_key from of_chat_message m
            where m.creator_id = t.creator_id and m.thread_key = t.thread_key${hiddenFilter}${extra}
            order by m.sent_at desc, m.message_key desc limit ${limit})`;
  return `select creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, price_cents, purchased, synced_at,
              author_id, author_name, seen, automatic, media_count, media_seconds, media_preview,
              media_json, liked, reply_body, event_kind, event_cents, pinned, bookmarked,
              unsended, unsended_by_id, unsended_by_name, unsended_at
       from (
         select m.creator_id, m.message_key, m.thread_key, m.fan_key, m.from_fan,
                case when t.is_open then m.body else left(m.body, ${DIGEST_BODY_CHARS}) end as body,
                m.sent_at, m.price_cents, m.purchased, m.synced_at,
                m.author_id, coalesce(p.display_name, m.author_name) as author_name, m.seen, m.automatic, m.media_count, m.media_seconds,
                case when t.is_open then m.media_preview else null end as media_preview,
                case when t.is_open then m.media_json else null end as media_json,
                m.liked, m.reply_body, m.event_kind, m.event_cents${flagSelect}
         from (
           select t.creator_id, t.thread_key, (${open}) as is_open
           from of_chat_thread t
           where t.creator_id in (${filter})
           union all
           -- Mensajes huérfanos (su hilo no tiene fila en of_chat_thread): antes salían en el resumen y se mantienen.
           -- Este subselect agrupa los mensajes de las creadoras pedidas (seq scan de esas cuentas, no de toda la tabla
           -- de todas) y descarta los que ya tienen fila de hilo. Los que sí tienen hilo se buscan por el índice 0090.
           select g.creator_id, g.thread_key, (${open.replaceAll("t.", "g.")}) as is_open
           from (
             select m.creator_id, m.thread_key from of_chat_message m
             where m.creator_id in (${filter})
             group by m.creator_id, m.thread_key
           ) g
           where not exists (
             select 1 from of_chat_thread t where t.creator_id = g.creator_id and t.thread_key = g.thread_key
           )
         ) t
         cross join lateral (
           select k.creator_id, k.message_key from (
             ${pick("", 1)}
             union
             ${pick(" and m.from_fan is not true", 1)}
             union
             ${pick(" and m.event_kind is not null", 2)}
             union
             (select m.creator_id, m.message_key from of_chat_message m
               where t.is_open and m.creator_id = t.creator_id and m.thread_key = t.thread_key${hiddenFilter}
               order by m.sent_at desc, m.message_key desc limit ${OPEN_THREAD_MESSAGES})
           ) k
         ) keys
         join of_chat_message m on m.creator_id = keys.creator_id and m.message_key = keys.message_key
         left join staff_profile p on p.user_id = m.author_id
       ) recent
       order by sent_at, message_key`;
}

export async function listChats(
  sql: ReadSql,
  creatorIds: string[],
  options: { messages?: ChatMessageMode; open?: { creatorId: string; threadKey: string } | null } = {},
): Promise<{ threads: StoredThread[]; messages: StoredChatMessage[]; meta: ChatMeta[] }> {
  if (!creatorIds.length) return { threads: [], messages: [], meta: [] };
  const filter = creatorIds.map((_, index) => `$${index + 1}`).join(", ");
  const threads = await sql.query<ThreadRow>(
    `select creator_id, thread_key, fan_key, fan_handle, fan_name, last_message_at, excerpt, unread, synced_at,
            last_from_fan, spent_cents, subscribes_cents, tips_cents, posts_cents, messages_cents,
            avatar_url, is_online, sub_price_cents, sub_expires_at, renew_auto, fan_lists${await threadHasColumn(sql, "last_seen_at") ? ", last_seen_at" : ""}${await threadHasColumn(sql, "sub_started_at") ? ", sub_started_at, sub_months" : ""}${await threadHasColumn(sql, "notifications_muted") ? ", notifications_muted, with_creator" : ""}
     from of_chat_thread where creator_id in (${filter})
     order by last_message_at desc nulls last`,
    creatorIds,
  );
  const mode = options.messages ?? "full";
  const hiddenFilter = await hiddenMessageFilter(sql);
  const flagSelect = await messageMenuFlagSelect(sql);
  const messages = mode === "none" ? [] : mode === "digest"
    ? await sql.query<MessageRow>(
      digestMessagesSql({
        filter,
        hiddenFilter,
        flagSelect,
        openCreatorParam: creatorIds.length + 1,
        openThreadParam: creatorIds.length + 2,
      }),
      [...creatorIds, options.open?.creatorId ?? "", options.open?.threadKey ?? ""],
    )
    : await sql.query<MessageRow>(
    `select creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, price_cents, purchased, synced_at,
            author_id, author_name, seen, automatic, media_count, media_seconds, media_preview,
            media_json, liked, reply_body, event_kind, event_cents, pinned, bookmarked,
            unsended, unsended_by_id, unsended_by_name, unsended_at
     from (
       select m.creator_id, m.message_key, m.thread_key, m.fan_key, m.from_fan, m.body, m.sent_at, m.price_cents, m.purchased, m.synced_at,
              m.author_id, coalesce(p.display_name, m.author_name) as author_name, m.seen, m.automatic, m.media_count, m.media_seconds, m.media_preview,
              m.media_json, m.liked, m.reply_body, m.event_kind, m.event_cents${flagSelect},
              row_number() over (partition by m.creator_id, m.thread_key order by m.sent_at desc, m.message_key desc) as recent_rank
       from of_chat_message m
       left join staff_profile p on p.user_id = m.author_id
       where m.creator_id in (${filter})${hiddenFilter}
     ) recent
     where recent_rank <= ${RECENT_MESSAGES}
     order by sent_at, message_key`,
    creatorIds,
  );
  const meta = await sql.query<MetaRow>(
    `select creator_id, chat_failures, chat_last_attempt_at, chat_synced_at, chat_status, chat_reason
     from of_sync_state where creator_id in (${filter})`,
    creatorIds,
  );
  return {
    threads: collapseFans(threads.map((row) => ({
      creatorId: row.creator_id,
      threadKey: row.thread_key,
      fanKey: row.fan_key,
      fanHandle: row.fan_handle,
      fanName: row.fan_name,
      lastMessageAt: iso(row.last_message_at),
      excerpt: row.excerpt,
      unread: row.unread == null || row.unread === "" ? null : Number(row.unread),
      lastFromUserId: null,
      lastFromFan: flagOrNull(row.last_from_fan),
      spentCents: centsOrNull(row.spent_cents),
      subscribesCents: centsOrNull(row.subscribes_cents),
      tipsCents: centsOrNull(row.tips_cents),
      postsCents: centsOrNull(row.posts_cents),
      messagesCents: centsOrNull(row.messages_cents),
      avatarUrl: row.avatar_url,
      online: flagOrNull(row.is_online),
      lastSeenAt: iso(row.last_seen_at),
      subPriceCents: centsOrNull(row.sub_price_cents),
      subExpiresAt: iso(row.sub_expires_at),
      subStartedAt: iso(row.sub_started_at),
      subMonths: row.sub_months == null ? null : Number(row.sub_months),
      renewAuto: flagOrNull(row.renew_auto),
      lists: row.fan_lists ? row.fan_lists.split("\n").filter(Boolean) : null,
      notificationsMuted: flagOrNull(row.notifications_muted ?? null),
      withCreator: flagOrNull(row.with_creator ?? null),
      syncedAt: iso(row.synced_at) ?? "",
    }))),
    messages: messages.map((row) => ({
      creatorId: row.creator_id,
      messageKey: row.message_key,
      threadKey: row.thread_key,
      fanKey: row.fan_key,
      fromFan: row.from_fan === true || row.from_fan === "t" || row.from_fan === "true",
      body: row.body,
      sentAt: iso(row.sent_at) ?? "",
      priceCents: row.price_cents == null ? null : Number(row.price_cents),
      purchased: row.purchased == null ? null : row.purchased === true || row.purchased === "t" || row.purchased === "true",
      fromUserId: null,
      authorId: row.author_id,
      authorName: row.author_name,
      seen: flagOrNull(row.seen),
      automatic: flagOrNull(row.automatic),
      mediaCount: row.media_count == null ? null : Number(row.media_count),
      mediaSeconds: row.media_seconds == null ? null : Number(row.media_seconds),
      mediaPreview: row.media_preview,
      media: decodeMedia(row.media_json),
      liked: flagOrNull(row.liked),
      pinned: flagOrNull(row.pinned ?? null),
      bookmarked: flagOrNull(row.bookmarked ?? null),
      unsended: row.unsended === true || row.unsended === "t" || row.unsended === "true",
      unsendedById: row.unsended_by_id ?? null,
      unsendedByName: row.unsended_by_name ?? null,
      unsendedAt: iso(row.unsended_at ?? null),
      replyBody: row.reply_body,
      eventKind: row.event_kind === "compra" || row.event_kind === "propina" ? row.event_kind : null,
      eventCents: row.event_cents == null ? null : Number(row.event_cents),
      syncedAt: iso(row.synced_at) ?? "",
    })),
    meta: meta.map((row) => ({
      creatorId: row.creator_id,
      consecutiveFailures: Number(row.chat_failures ?? 0),
      lastAttemptAt: iso(row.chat_last_attempt_at),
      syncedAt: iso(row.chat_synced_at),
      status: row.chat_status === "ok" || row.chat_status === "error" ? row.chat_status : "idle",
      reason: row.chat_reason,
    })),
  };
}

/**
 * Contadores de la columna de creadoras y del menú: solo los hilos con no leídos, sin mensajes ni fichas.
 * Mismo recuento que `listChats`: los hilos de un mismo fan se juntan igual (collapseFans).
 */
export async function listChatCounters(
  sql: ReadSql,
  creatorIds: string[],
): Promise<Array<{ creatorId: string; unread: number }>> {
  if (!creatorIds.length) return [];
  const filter = creatorIds.map((_, index) => `$${index + 1}`).join(", ");
  const rows = await sql.query<{
    creator_id: string;
    thread_key: string;
    fan_key: string | null;
    fan_handle: string | null;
    fan_name: string | null;
    last_message_at: Date | string | null;
    excerpt: string | null;
    unread: number | string | null;
  }>(
    `select creator_id, thread_key, fan_key, fan_handle, fan_name, last_message_at, excerpt, unread
     from of_chat_thread where creator_id in (${filter})
     order by last_message_at desc nulls last`,
    creatorIds,
  );
  return collapseFans(rows.map((row) => ({
    creatorId: row.creator_id,
    threadKey: row.thread_key,
    fanKey: row.fan_key,
    fanHandle: row.fan_handle,
    fanName: row.fan_name,
    lastMessageAt: iso(row.last_message_at),
    excerpt: row.excerpt,
    unread: row.unread == null || row.unread === "" ? null : Number(row.unread),
  }))).flatMap((thread) => (thread.unread != null && thread.unread > 0 ? [{ creatorId: thread.creatorId, unread: thread.unread }] : []));
}

export async function listChatMeta(sql: ReadSql): Promise<ChatMeta[]> {
  const rows = await sql.query<MetaRow>(
    "select creator_id, chat_failures, chat_last_attempt_at, chat_synced_at, chat_status, chat_reason from of_sync_state",
  );
  return rows.map((row) => ({
    creatorId: row.creator_id,
    consecutiveFailures: Number(row.chat_failures ?? 0),
    lastAttemptAt: iso(row.chat_last_attempt_at),
    syncedAt: iso(row.chat_synced_at),
    status: row.chat_status === "ok" || row.chat_status === "error" ? row.chat_status : "idle",
    reason: row.chat_reason,
  }));
}

type ThreadRow = {
  creator_id: string;
  thread_key: string;
  fan_key: string | null;
  fan_handle: string | null;
  fan_name: string | null;
  last_message_at: Date | string | null;
  excerpt: string | null;
  unread: number | string | null;
  synced_at: Date | string;
  last_from_fan: boolean | string | null;
  spent_cents: number | string | null;
  subscribes_cents: number | string | null;
  tips_cents: number | string | null;
  posts_cents: number | string | null;
  messages_cents: number | string | null;
  avatar_url: string | null;
  is_online: boolean | string | null;
  last_seen_at: Date | string | null;
  sub_started_at?: Date | string | null;
  sub_months?: number | string | null;
  sub_price_cents: number | string | null;
  sub_expires_at: Date | string | null;
  renew_auto: boolean | string | null;
  fan_lists: string | null;
  notifications_muted?: boolean | string | null;
  with_creator?: boolean | string | null;
};

type MessageRow = {
  creator_id: string;
  message_key: string;
  thread_key: string;
  fan_key: string | null;
  from_fan: boolean | string;
  body: string;
  sent_at: Date | string;
  price_cents: number | string | null;
  purchased: boolean | string | null;
  synced_at: Date | string;
  author_id: string | null;
  author_name: string | null;
  seen: boolean | string | null;
  automatic: boolean | string | null;
  media_count: number | string | null;
  media_seconds: number | string | null;
  media_preview: string | null;
  media_json: string | null;
  liked: boolean | string | null;
  pinned?: boolean | string | null;
  bookmarked?: boolean | string | null;
  unsended?: boolean | string | null;
  unsended_by_id?: string | null;
  unsended_by_name?: string | null;
  unsended_at?: Date | string | null;
  reply_body: string | null;
  event_kind: string | null;
  event_cents: number | string | null;
};

type MetaRow = {
  creator_id: string;
  chat_failures: number | string | null;
  chat_last_attempt_at: Date | string | null;
  chat_synced_at: Date | string | null;
  chat_status: string | null;
  chat_reason: string | null;
};

function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toISOString();
}

/** No se declara fallido hasta que pasó este margen y el mismo hilo siguió. */
export const OUTBOUND_MISS_MARGIN_MS = 120_000;

export type OutboundSyncMessage = {
  messageKey: string;
  threadKey: string;
  fromFan: boolean;
  body: string;
  sentAt: string;
  priceCents: number | null;
};

export type OutboundReconcile =
  | { id: string; action: "sent"; messageKey: string }
  | { id: string; action: "missing" | "keep" };

/**
 * Empareja 1 a 1 en todo el lote. El id de OnlyFans gana; el texto desempata
 * por cercanía y, si dos autores quedan a menos de 60 s, no se lo queda ninguno.
 * Un mensaje ya casado en la base no vuelve a usarse.
 */
export function reconcileOutboundBatch(
  drafts: ReadonlyArray<OutboundDraft & { errorReason?: string | null }>,
  messages: readonly OutboundSyncMessage[],
  now = Date.now(),
  claimedMessageKeys: ReadonlySet<string> = new Set(),
): OutboundReconcile[] {
  const assignments = new Map<string, string>();
  const used = new Set<string>();
  const usedMessages = new Set<string>();
  const own = messages.filter((message) => !message.fromFan && !claimedMessageKeys.has(message.messageKey));
  for (const message of own) {
    const exact = drafts.find((draft) => (
      !used.has(draft.id)
      && !confirmedOutboundFailure(draft.errorReason)
      && draft.ofMessageKey != null
      && draft.ofMessageKey === message.messageKey
      && draft.threadKey === message.threadKey
    ));
    if (!exact) continue;
    used.add(exact.id);
    usedMessages.add(message.messageKey);
    assignments.set(exact.id, message.messageKey);
  }
  const pairs: Array<{ draftId: string; messageKey: string; delta: number; authorId: string }> = [];
  for (const message of own) {
    if (usedMessages.has(message.messageKey)) continue;
    for (const draft of drafts) {
      if (used.has(draft.id) || confirmedOutboundFailure(draft.errorReason) || draft.threadKey !== message.threadKey) continue;
      const delta = outboundTextDelta({
        messageKey: message.messageKey,
        threadKey: message.threadKey,
        fanKey: null,
        body: message.body,
        sentAt: message.sentAt,
        priceCents: message.priceCents,
      }, draft);
      if (delta == null) continue;
      pairs.push({ draftId: draft.id, messageKey: message.messageKey, delta, authorId: draft.authorId });
    }
  }
  const blocked = new Set<string>();
  for (const messageKey of new Set(pairs.map((pair) => pair.messageKey))) {
    const ranked = pairs.filter((pair) => pair.messageKey === messageKey).sort((left, right) => left.delta - right.delta);
    const best = ranked[0];
    const next = ranked[1];
    if (best && next && next.authorId !== best.authorId && next.delta - best.delta < OUTBOUND_TIE_MS) blocked.add(messageKey);
  }
  const ordered = pairs
    .filter((pair) => !blocked.has(pair.messageKey))
    .sort((left, right) => left.delta - right.delta || left.messageKey.localeCompare(right.messageKey));
  for (const pair of ordered) {
    if (used.has(pair.draftId) || usedMessages.has(pair.messageKey)) continue;
    used.add(pair.draftId);
    usedMessages.add(pair.messageKey);
    assignments.set(pair.draftId, pair.messageKey);
  }
  return drafts.map((draft) => {
    const messageKey = assignments.get(draft.id);
    if (messageKey) return { id: draft.id, action: "sent", messageKey };
    return { id: draft.id, action: outboundMiss(draft, messages, now) };
  });
}

/**
 * Primero casa por texto y fecha en el mismo hilo y solo con mensajes propios.
 * Un hilo distinto o un mensaje del fan no lo marcan. Si no casa y el hilo
 * ya avanzó pasado el margen, no se envió.
 */
export function reconcilePendingOutbound(
  draft: OutboundDraft & { errorReason?: string | null },
  messages: readonly OutboundSyncMessage[],
  now = Date.now(),
): { action: "sent"; messageKey: string } | { action: "missing" } | { action: "keep" } {
  const [decision] = reconcileOutboundBatch([draft], messages, now);
  if (!decision || decision.action !== "sent") return { action: decision?.action ?? "keep" };
  return { action: "sent", messageKey: decision.messageKey };
}

/** Un 4xx o un «no enviado» ya confirmado no vuelve a competir por el texto. */
export function confirmedOutboundFailure(reason: string | null | undefined): boolean {
  if (!reason) return false;
  if (reason === "no enviado") return true;
  return /\b4\d\d\b/.test(reason);
}

function outboundMiss(
  draft: OutboundDraft & { errorReason?: string | null },
  messages: readonly OutboundSyncMessage[],
  now: number,
): "missing" | "keep" {
  if (draft.errorReason !== "Pendiente de confirmar" || draft.scheduledAt) return "keep";
  const created = Date.parse(draft.createdAt);
  if (!Number.isFinite(created) || now < created + OUTBOUND_MISS_MARGIN_MS) return "keep";
  const sawLater = messages.some((message) => {
    if (message.fromFan || message.threadKey !== draft.threadKey) return false;
    const sent = Date.parse(message.sentAt);
    return Number.isFinite(sent) && sent >= created + OUTBOUND_MISS_MARGIN_MS;
  });
  return sawLater ? "missing" : "keep";
}

/** Si la sincronización ya pasó por ese hilo y el mensaje propio no está, no se envió. */
export function outboundStillMissing(
  draft: OutboundDraft & { errorReason?: string | null },
  messages: readonly OutboundSyncMessage[],
  now = Date.now(),
): boolean {
  return reconcilePendingOutbound(draft, messages, now).action === "missing";
}

async function attachOutboundAuthors(sql: ReadSql, creatorId: string, messages: ChatMessage[], hasSendState: boolean): Promise<void> {
  const drafts = await sql.query<{
    id: string;
    author_id: string | null;
    body: string;
    price_cents: number | string | null;
    created_at: Date | string;
    thread_key: string | null;
    fan_key: string | null;
    of_message_key: string | null;
  }>(
    `select id, author_id, body, price_cents, created_at, thread_key, fan_key, of_message_key
     from of_chat_outbound where creator_id = $1 and matched_message_key is null`,
    [creatorId],
  );
  const pending: OutboundDraft[] = drafts.map((row) => ({
    id: row.id,
    // Sin autor (la persona se borró): el mensaje conserva el nombre guardado en author_name.
    authorId: row.author_id ?? "",
    body: row.body,
    priceCents: row.price_cents == null ? null : Number(row.price_cents),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    threadKey: row.thread_key,
    fanKey: row.fan_key,
    ofMessageKey: row.of_message_key,
  }));
  const flags = hasSendState
    ? await sql.query<{ id: string; error_reason: string | null; scheduled_at: Date | string | null }>(
      `select id, error_reason, scheduled_at from of_chat_outbound where creator_id = $1 and matched_message_key is null`,
      [creatorId],
    )
    : [];
  const flagOf = new Map(flags.map((row) => [row.id, row]));
  const synced: OutboundSyncMessage[] = messages.map((message) => ({
    messageKey: message.messageKey,
    threadKey: message.threadKey,
    fromFan: message.fromFan,
    body: message.body,
    sentAt: message.sentAt,
    priceCents: message.priceCents,
  }));
  const claimed = await claimedOutboundMessages(sql, creatorId, synced.map((message) => message.messageKey));
  const ready = pending.map((draft) => {
    const flag = flagOf.get(draft.id);
    const scheduledAt = flag?.scheduled_at == null
      ? null
      : flag.scheduled_at instanceof Date ? flag.scheduled_at.toISOString() : String(flag.scheduled_at);
    return { ...draft, scheduledAt, errorReason: flag?.error_reason ?? null };
  });
  for (const decision of reconcileOutboundBatch(ready, synced, Date.now(), claimed)) {
    const draft = pending.find((item) => item.id === decision.id);
    if (!draft) continue;
    if (decision.action === "sent") {
      const claimedOk = await claimOutboundMatch(sql, creatorId, draft.id, decision.messageKey);
      if (!claimedOk) continue;
      await sql.query(
        `update of_chat_message
         set author_id = nullif($1, ''), synced_at = now(),
             author_name = coalesce(author_name, (select author_name from of_chat_outbound where id = $4))
         where creator_id = $2 and message_key = $3 and author_id is null`,
        [draft.authorId, creatorId, decision.messageKey, draft.id],
      );
      if (hasSendState) {
        await sql.query("update of_chat_outbound set status = 'sent', error_reason = null where id = $1", [draft.id]);
      }
      continue;
    }
    if (decision.action === "missing" && hasSendState) await markOutboundError(sql, draft.id, "no enviado");
  }
}

/**
 * Un solo borrador se queda el mensaje. Si otro proceso ya lo casó, esta fila
 * se descarta y la transacción de la lectura sigue.
 */
export async function claimOutboundMatch(
  sql: ReadSql,
  creatorId: string,
  draftId: string,
  messageKey: string,
): Promise<boolean> {
  await sql.query("savepoint claim_outbound");
  try {
    const claimed = await sql.query<{ id: string }>(
      `update of_chat_outbound set matched_message_key = $2
       where id = $1 and matched_message_key is null
         and not exists (
           select 1 from of_chat_outbound other
           where other.creator_id = $3 and other.matched_message_key = $2
         )
       returning id`,
      [draftId, messageKey, creatorId],
    );
    await sql.query("release savepoint claim_outbound");
    if (claimed.length === 0) {
      console.info(`[fanlink:chat] emparejamiento descartado creator=${creatorId} borrador=${draftId} mensaje=${messageKey}`);
      return false;
    }
    return true;
  } catch (error) {
    await sql.query("rollback to savepoint claim_outbound").catch(() => undefined);
    if (!uniqueViolation(error)) throw error;
    console.info(`[fanlink:chat] emparejamiento descartado creator=${creatorId} borrador=${draftId} mensaje=${messageKey} codigo=23505`);
    return false;
  }
}

function uniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "23505") return true;
  const message = "message" in error ? String(error.message) : "";
  return message.includes("23505") || message.toLowerCase().includes("duplicate key");
}

async function claimedOutboundMessages(sql: ReadSql, creatorId: string, messageKeys: string[]): Promise<Set<string>> {
  if (messageKeys.length === 0) return new Set();
  const slots = messageKeys.map((_, index) => `$${index + 2}`).join(", ");
  const rows = await sql.query<{ message_key: string | null }>(
    `select matched_message_key as message_key from of_chat_outbound
     where creator_id = $1 and matched_message_key in (${slots})
     union
     select message_key from of_chat_message
     where creator_id = $1 and author_id is not null and message_key in (${slots})`,
    [creatorId, ...messageKeys],
  );
  return new Set(rows.flatMap((row) => row.message_key ? [row.message_key] : []));
}

/** Si la columna existe se recuerda. Si la migración aún no llegó, se vuelve a mirar. */
export async function outboundSendStateReady(sql: ReadSql): Promise<boolean> {
  return columnExists(sql, "of_chat_outbound", "error_reason");
}

export const SEND_LEASE_MS = 20_000;

/** La 0043 añade claimed_at. Sin esa columna no hay lease y no se caduca por reloj. */
async function leaseColumnsReady(sql: ReadSql): Promise<boolean> {
  return columnExists(sql, "of_chat_outbound", "claimed_at");
}

/**
 * El proceso que envía renueva claimed_at y la clave de 30 s mientras sigue vivo,
 * también si está esperando el cupo de 4 por minuto. Otro proceso no pisa el owner.
 */
export async function pulseOutboundLease(
  sql: ReadSql,
  id: string,
  owner: string,
  claimKey: string | null,
  now = new Date(),
): Promise<void> {
  if (!(await leaseColumnsReady(sql))) return;
  await sql.query(
    `update of_chat_outbound
     set claimed_at = $3, claim_owner = $2
     where id = $1
       and coalesce(status, 'pending') = 'pending'
       and coalesce(error_reason, '') <> 'Pendiente de confirmar'
       and (claim_owner is null or claim_owner = $2)`,
    [id, owner, now.toISOString()],
  );
  if (!claimKey) return;
  await sql.query(
    `update of_chat_send_claim set created_at = $3
     where claim_key = $1 and outbound_id = $2`,
    [claimKey, id, now.toISOString()],
  );
}

/**
 * Si nadie late, el pending pasa a «Pendiente de confirmar». Nunca a un error
 * reintentable: el mensaje puede haber salido. Un envío con claimed_at fresco
 * no caduca aunque created_at tenga más de 3 minutos.
 */
export async function expireStuckPending(sql: ReadSql, now = new Date()): Promise<void> {
  const table = await sql.query<{ name: string | null }>("select to_regclass('public.of_chat_outbound')::text as name");
  if (!table[0]?.name) return;
  if (!(await leaseColumnsReady(sql))) return;
  const cutoff = new Date(now.getTime() - SEND_LEASE_MS).toISOString();
  const expired = await sql.query<{ id: string }>(
    `update of_chat_outbound
     set status = 'pending', error_reason = 'Pendiente de confirmar', claimed_at = null
     where coalesce(status, 'pending') = 'pending'
       and scheduled_at is null
       and of_message_key is null
       and matched_message_key is null
       and coalesce(error_reason, '') <> 'Pendiente de confirmar'
       and created_at < $1
       and (claimed_at is null or claimed_at < $1)
     returning id`,
    [cutoff],
  );
  if (expired.length === 0) return;
  const claimTable = await sql.query<{ name: string | null }>("select to_regclass('public.of_chat_send_claim')::text as name");
  if (!claimTable[0]?.name) return;
  const slots = expired.map((_, index) => `$${index + 2}`).join(", ");
  await sql.query(
    `update of_chat_send_claim set created_at = $1 where outbound_id in (${slots})`,
    [now.toISOString(), ...expired.map((row) => row.id)],
  );
}

export async function listPendingOutbounds(
  sql: ReadSql,
  creatorIds: string[],
): Promise<Array<{
  id: string;
  creatorId: string;
  threadKey: string | null;
  body: string;
  scheduledAt: string | null;
  authorName: string | null;
  authorId: string | null;
  priceCents: number | null;
  vault: Array<{ id: string; name: string }>;
  status: "pending" | "error" | "sending";
  stale: boolean;
  errorReason: string | null;
  dedupeKey: string | null;
  createdAt: string | null;
  claimedAt: string | null;
}>> {
  if (!creatorIds.length) return [];
  await expireStuckPending(sql);
  const filter = creatorIds.map((_, index) => `$${index + 1}`).join(", ");
  const reasonSlot = `$${creatorIds.length + 1}`;
  const hasLease = await leaseColumnsReady(sql);
  const claimedSelect = hasLease ? "o.claimed_at" : "null::timestamptz as claimed_at";
  const rows = await sql.query<{
    id: string;
    creator_id: string;
    thread_key: string | null;
    body: string;
    scheduled_at: Date | string | null;
    author_name: string | null;
    author_id: string | null;
    price_cents: number | string | null;
    status: string | null;
    error_reason: string | null;
    dedupe_key: string | null;
    stale: boolean | string | null;
    created_at: Date | string | null;
    claimed_at: Date | string | null;
  }>(
    `select o.id, o.creator_id, o.thread_key, o.body, o.scheduled_at, coalesce(p.display_name, o.author_name) as author_name,
            o.author_id, o.price_cents, o.status, o.error_reason, o.dedupe_key, o.created_at, ${claimedSelect},
            (o.status = 'sending' and o.dedupe_key is not null and (
              o.error_reason = ${reasonSlot}
              or (o.sending_at is not null and o.sending_at < now() - interval '10 minutes')
            )) as stale
     from of_chat_outbound o
     left join staff_profile p on p.user_id = o.author_id
     where o.creator_id in (${filter}) and o.matched_message_key is null
       and coalesce(o.status, 'pending') not in ('sent', 'discarded')
     order by o.created_at`,
    [...creatorIds, ONLINE_STALE_REASON],
  );
  const vault = await pendingVaultPieces(sql, rows);
  return rows.map((row) => ({
    id: row.id,
    creatorId: row.creator_id,
    threadKey: row.thread_key,
    body: row.body,
    scheduledAt: row.scheduled_at == null ? null : row.scheduled_at instanceof Date ? row.scheduled_at.toISOString() : String(row.scheduled_at),
    authorName: row.author_name,
    authorId: row.author_id,
    priceCents: centsOrNull(row.price_cents),
    vault: vault.get(row.id) ?? [],
    status: row.status === "error" ? "error" : row.status === "sending" ? "sending" : "pending",
    stale: row.stale === true || row.stale === "t",
    errorReason: row.error_reason,
    dedupeKey: row.dedupe_key,
    createdAt: row.created_at == null ? null : row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    claimedAt: row.claimed_at == null ? null : row.claimed_at instanceof Date ? row.claimed_at.toISOString() : String(row.claimed_at),
  }));
}

/** Emparejes recientes: el cliente quita la copia «Pendiente de confirmar» con este id. */
export async function listRecentMatches(
  sql: ReadSql,
  creatorIds: string[],
): Promise<Array<{ id: string; creatorId: string; threadKey: string | null; matchedMessageKey: string }>> {
  if (!creatorIds.length) return [];
  const filter = creatorIds.map((_, index) => `$${index + 1}`).join(", ");
  const rows = await sql.query<{
    id: string;
    creator_id: string;
    thread_key: string | null;
    matched_message_key: string | null;
  }>(
    `select id, creator_id, thread_key, matched_message_key
     from of_chat_outbound
     where creator_id in (${filter})
       and matched_message_key is not null
       and created_at > now() - interval '6 hours'
     order by created_at desc
     limit 40`,
    creatorIds,
  );
  return rows.flatMap((row) => (
    row.matched_message_key
      ? [{ id: row.id, creatorId: row.creator_id, threadKey: row.thread_key, matchedMessageKey: row.matched_message_key }]
      : []
  ));
}

export async function markOutboundSent(sql: ReadSql, id: string, messageId: string): Promise<void> {
  await sql.query(
    `update of_chat_outbound
     set status = 'sent', of_message_key = $2, sent_at = now(), error_reason = null
     where id = $1 and coalesce(status, 'pending') <> 'sent'`,
    [id, messageId],
  );
}

export async function markOutboundAwaiting(sql: ReadSql, id: string): Promise<void> {
  await sql.query(
    `update of_chat_outbound
     set status = 'pending', of_message_key = null, error_reason = 'Pendiente de confirmar'
     where id = $1 and coalesce(status, 'pending') <> 'sent'`,
    [id],
  );
}

/** Seco: no queda pendiente y la clave de dedupe no bloquea el siguiente envío. */
export async function markOutboundDryRun(sql: ReadSql, id: string): Promise<void> {
  const hasDedupe = await columnExists(sql, "of_chat_outbound", "dedupe_key");
  if (hasDedupe) {
    await sql.query(
      `update of_chat_outbound
       set status = 'error', error_reason = 'Envío en seco', dedupe_key = null
       where id = $1 and coalesce(status, 'pending') <> 'sent'`,
      [id],
    );
    return;
  }
  await sql.query(
    `update of_chat_outbound
     set status = 'error', error_reason = 'Envío en seco'
     where id = $1 and coalesce(status, 'pending') <> 'sent'`,
    [id],
  );
}

export async function markOutboundError(sql: ReadSql, id: string, reason: string): Promise<void> {
  await sql.query(
    `update of_chat_outbound
     set status = 'error', error_reason = $2
     where id = $1 and coalesce(status, 'pending') = 'pending'`,
    [id, reason.slice(0, 180)],
  );
}

export async function noteHistoryCursor(sql: ReadSql, creatorId: string): Promise<void> {
  // Solo los hilos sin cursor, y el primer mensaje de cada uno por el índice (creator_id, thread_key, sent_at):
  // ya no se ordena toda la tabla de mensajes de la creadora en cada ciclo.
  await sql.query(
    `with pending as (
       select t.thread_key, first.message_key
       from of_chat_thread t
       cross join lateral (
         select m.message_key from of_chat_message m
         where m.creator_id = t.creator_id and m.thread_key = t.thread_key
         order by m.sent_at asc, m.message_key asc limit 1
       ) first
       where t.creator_id = $1 and t.history_cursor is null
     )
     update of_chat_thread t set history_cursor = pending.message_key
     from pending
     where t.creator_id = $1 and t.thread_key = pending.thread_key and t.history_cursor is null`,
    [creatorId],
  );
}

export async function listOpenHistory(sql: ReadSql, creatorId: string): Promise<Array<{ threadKey: string; cursor: string | null; done: boolean; stored: number }>> {
  // `exists` por el índice (creator_id, thread_key, sent_at) y una sola vez por hilo. Los huérfanos se agrupan
  // con un seq scan de los mensajes de ESTA creadora (no de toda la tabla de todas) y se descartan los que tienen hilo.
  const rows = await sql.query<{ thread_key: string; history_cursor: string | null; history_done: boolean | string; has_messages: boolean | string }>(
    `select open.thread_key, open.history_cursor, open.history_done, open.has_messages
     from (
       select t.thread_key, t.history_cursor, t.history_done, h.has_messages, t.last_message_at as sort_at
       from of_chat_thread t
       cross join lateral (
         select exists (
           select 1 from of_chat_message m
           where m.creator_id = t.creator_id and m.thread_key = t.thread_key
         ) as has_messages
       ) h
       where t.creator_id = $1
         and (t.history_done = false or not h.has_messages)
       union all
       select g.thread_key, null, false, true, g.last_at
       from (
         select m.thread_key, max(m.sent_at) as last_at
         from of_chat_message m
         where m.creator_id = $1
         group by m.thread_key
       ) g
       where not exists (
         select 1 from of_chat_thread t
         where t.creator_id = $1 and t.thread_key = g.thread_key
       )
     ) open
     order by open.sort_at desc nulls last, open.thread_key`,
    [creatorId],
  );
  return rows.map((row) => ({
    threadKey: row.thread_key,
    cursor: row.history_cursor,
    done: row.history_done === true || row.history_done === "t" || row.history_done === "true",
    stored: row.has_messages === true || row.has_messages === "t" || row.has_messages === "true" ? 1 : 0,
  }));
}

/** Todo lo guardado de un hilo, no solo las 60 últimas. Sirve al volver a abrirlo. */
export async function listThreadHistory(sql: ReadSql, creatorId: string, threadKey: string): Promise<{ done: boolean; messages: Awaited<ReturnType<typeof listChats>>["messages"] }> {
  const flag = await sql.query<{ history_done: boolean | string | null }>(
    "select history_done from of_chat_thread where creator_id = $1 and thread_key = $2",
    [creatorId, threadKey],
  );
  const done = flag[0]?.history_done === true || flag[0]?.history_done === "t" || flag[0]?.history_done === "true";
  const hiddenFilter = await hiddenMessageFilter(sql);
  const flagSelect = await messageMenuFlagSelect(sql);
  const rows = await sql.query<MessageRow>(
    `select m.creator_id, m.message_key, m.thread_key, m.fan_key, m.from_fan, m.body, m.sent_at, m.price_cents, m.purchased, m.synced_at,
            m.author_id, coalesce(p.display_name, m.author_name) as author_name, m.seen, m.automatic, m.media_count, m.media_seconds, m.media_preview,
            m.media_json, m.liked, m.reply_body, m.event_kind, m.event_cents${flagSelect}
     from of_chat_message m
     left join staff_profile p on p.user_id = m.author_id
     where m.creator_id = $1 and m.thread_key = $2${hiddenFilter}
     order by m.sent_at asc, m.message_key asc
     limit 2000`,
    [creatorId, threadKey],
  );
  return { done, messages: rows.map(storedMessage) };
}

function storedMessage(row: MessageRow): Awaited<ReturnType<typeof listChats>>["messages"][number] {
  return {
    creatorId: row.creator_id,
    messageKey: row.message_key,
    threadKey: row.thread_key,
    fanKey: row.fan_key,
    fromFan: row.from_fan === true || row.from_fan === "t" || row.from_fan === "true",
    body: row.body,
    sentAt: iso(row.sent_at) ?? "",
    priceCents: row.price_cents == null ? null : Number(row.price_cents),
    purchased: row.purchased == null ? null : row.purchased === true || row.purchased === "t" || row.purchased === "true",
    fromUserId: null,
    authorId: row.author_id,
    authorName: row.author_name,
    seen: flagOrNull(row.seen),
    automatic: flagOrNull(row.automatic),
    mediaCount: row.media_count == null ? null : Number(row.media_count),
    mediaSeconds: row.media_seconds == null ? null : Number(row.media_seconds),
    mediaPreview: row.media_preview,
    media: decodeMedia(row.media_json),
    liked: flagOrNull(row.liked),
    pinned: flagOrNull(row.pinned ?? null),
    bookmarked: flagOrNull(row.bookmarked ?? null),
    unsended: row.unsended === true || row.unsended === "t" || row.unsended === "true",
    unsendedById: row.unsended_by_id ?? null,
    unsendedByName: row.unsended_by_name ?? null,
    unsendedAt: iso(row.unsended_at ?? null),
    replyBody: row.reply_body,
    eventKind: row.event_kind === "compra" || row.event_kind === "propina" ? row.event_kind : null,
    eventCents: row.event_cents == null ? null : Number(row.event_cents),
    syncedAt: iso(row.synced_at) ?? "",
  };
}

/** Crea la fila del hilo a partir de mensajes guardados si solo existía por compra. */
export async function ensureHistoryThread(sql: ReadSql, creatorId: string, threadKey: string): Promise<void> {
  const syncedAt = new Date().toISOString();
  await sql.query(
    `insert into of_chat_thread (
       creator_id, thread_key, fan_key, last_message_at, excerpt, unread, synced_at, origin, history_done
     )
     select $1, src.thread_key, coalesce(src.fan_key, src.thread_key), src.sent_at,
            left(trim(regexp_replace(coalesce(src.body, ''), '\\s+', ' ', 'g')), 180),
            null, $3, $4, false
     from (
       select m.thread_key, m.fan_key, m.sent_at, m.body,
              row_number() over (order by m.sent_at desc, m.message_key desc) as rn
       from of_chat_message m
       where m.creator_id = $1 and m.thread_key = $2
     ) src
     where src.rn = 1
     on conflict (creator_id, thread_key) do nothing`,
    [creatorId, threadKey, syncedAt, ORIGIN],
  );
}

export async function markHistory(sql: ReadSql, creatorId: string, threadKey: string, cursor: string | null, done: boolean): Promise<void> {
  await ensureHistoryThread(sql, creatorId, threadKey);
  const syncedAt = new Date().toISOString();
  const rows = await sql.query<{ one: number }>(
    `insert into of_chat_thread (
       creator_id, thread_key, fan_key, synced_at, origin, history_cursor, history_done
     ) values ($1, $2, $2, $5, $6, $3, $4)
     on conflict (creator_id, thread_key) do update set
       history_cursor = coalesce($3, of_chat_thread.history_cursor),
       history_done = $4
     returning 1 as one`,
    [creatorId, threadKey, cursor, done, syncedAt, ORIGIN],
  );
  if (rows.length === 0) throw new Error(`markHistory sin fila ${creatorId}/${threadKey}`);
}

export async function markChatList(sql: ReadSql, creatorId: string, cursor: string | null, done: boolean): Promise<void> {
  await sql.query(
    `insert into of_sync_state (creator_id, origin, chat_list_cursor, chat_list_done)
     values ($1, $2, $3, $4)
     on conflict (creator_id) do update set chat_list_cursor = excluded.chat_list_cursor, chat_list_done = excluded.chat_list_done`,
    [creatorId, ORIGIN, cursor, done],
  );
}

const LIVE_ATTRIBUTION_SKEW_MS = 2_000;

/** Solo un mensaje enviado durante el control de ese chatter, y nunca uno que ya tiene autor. */
export function liveSendAttributable(input: {
  messageId: string;
  sentAt: string | null;
  controlSince: string;
  existingAuthorId: string | null;
}): boolean {
  if (!input.messageId || input.existingAuthorId) return false;
  if (!input.sentAt) return false;
  const sent = Date.parse(input.sentAt);
  const since = Date.parse(input.controlSince);
  if (!Number.isFinite(sent) || !Number.isFinite(since)) return false;
  return sent + LIVE_ATTRIBUTION_SKEW_MS >= since;
}

export const LIVE_GESTURE_WINDOW_MS = 20_000;

/** El mensaje solo se atribuye si el texto coincide y el controlador pulsó Enter o hizo clic en esa ventana. */
export function liveSendMatchesGesture(input: {
  messageId: string;
  sentAt: string | null;
  controlSince: string;
  existingAuthorId: string | null;
  gestureAt: string | null;
  now: string;
  body: string;
  draftBody: string;
  windowMs?: number;
}): boolean {
  if (!liveSendAttributable(input)) return false;
  if (!input.gestureAt) return false;
  const text = normalizeOutboundText(input.body);
  if (!text || text !== normalizeOutboundText(input.draftBody)) return false;
  const gesture = Date.parse(input.gestureAt);
  const sent = Date.parse(input.sentAt ?? "");
  const now = Date.parse(input.now);
  const windowMs = input.windowMs ?? LIVE_GESTURE_WINDOW_MS;
  if (![gesture, sent, now].every(Number.isFinite)) return false;
  if (gesture + LIVE_ATTRIBUTION_SKEW_MS < Date.parse(input.controlSince)) return false;
  if (now < gesture || now - gesture > windowMs) return false;
  return Math.abs(sent - gesture) <= windowMs;
}

/** Atribuye un envío visto en la pestaña en directo al chatter que tenía el control. */
export async function attributeLiveSend(sql: ReadSql, input: {
  id: string;
  creatorId: string;
  threadKey: string;
  fanKey: string | null;
  authorId: string;
  body: string;
  priceCents: number | null;
  messageId: string;
  createdAt: string;
  sentAt: string | null;
  controlSince: string;
  gestureAt: string | null;
  observedAt?: string;
  draftBody: string;
}): Promise<boolean> {
  const stored = await sql.query<{ author_id: string | null; sent_at: Date | string | null }>(
    "select author_id, sent_at from of_chat_message where creator_id = $1 and message_key = $2",
    [input.creatorId, input.messageId],
  );
  const row = stored[0];
  const sentAt = row?.sent_at == null
    ? input.sentAt
    : row.sent_at instanceof Date ? row.sent_at.toISOString() : String(row.sent_at);
  if (!liveSendMatchesGesture({
    messageId: input.messageId,
    sentAt,
    controlSince: input.controlSince,
    existingAuthorId: row?.author_id ?? null,
    gestureAt: input.gestureAt,
    now: input.observedAt ?? input.createdAt,
    body: input.body,
    draftBody: input.draftBody,
  })) return false;
  const existing = await sql.query<{ id: string }>(
    "select id from of_chat_outbound where creator_id = $1 and of_message_key = $2",
    [input.creatorId, input.messageId],
  );
  if (existing.length > 0) return false;
  await recordOutbound(sql, {
    id: input.id,
    creatorId: input.creatorId,
    threadKey: input.threadKey,
    fanKey: input.fanKey,
    authorId: input.authorId,
    body: input.body,
    priceCents: input.priceCents,
    createdAt: input.createdAt,
    ofMessageKey: input.messageId,
  });
  await sql.query(
    `update of_chat_outbound set status = 'sent', sent_at = now(), matched_message_key = $2 where id = $1`,
    [input.id, input.messageId],
  );
  const threshold = new Date(Date.parse(input.controlSince) - LIVE_ATTRIBUTION_SKEW_MS).toISOString();
  await sql.query(
    `update of_chat_message set author_id = $1, synced_at = now()
     where creator_id = $2 and message_key = $3 and author_id is null and sent_at >= $4`,
    [input.authorId, input.creatorId, input.messageId, threshold],
  );
  return true;
}

export async function recordOutbound(sql: ReadSql, draft: OutboundDraft & { creatorId: string }): Promise<void> {
  await sql.query(
    `insert into of_chat_outbound (id, creator_id, thread_key, fan_key, author_id, body, price_cents, created_at, of_message_key, scheduled_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [draft.id, draft.creatorId, draft.threadKey, draft.fanKey, draft.authorId, draft.body, draft.priceCents, draft.createdAt, draft.ofMessageKey, draft.scheduledAt ?? null],
  );
}

export type OutboundClaimRow = {
  id: string;
  creatorId: string;
  threadKey: string | null;
  fanKey: string | null;
  authorId: string;
  body: string;
  priceCents: number | null;
  status: string;
  errorReason: string | null;
  ofMessageKey: string | null;
  matchedMessageKey: string | null;
};

/** La fila del clientId, si existe. No inventa un autor. */
export async function readOutboundClaim(sql: ReadSql, id: string): Promise<OutboundClaimRow | null> {
  const rows = await sql.query<{
    id: string;
    creator_id: string;
    thread_key: string | null;
    fan_key: string | null;
    author_id: string;
    body: string;
    price_cents: number | string | null;
    status: string | null;
    error_reason: string | null;
    of_message_key: string | null;
    matched_message_key: string | null;
  }>(
    `select id, creator_id, thread_key, fan_key, author_id, body, price_cents, status, error_reason, of_message_key, matched_message_key
     from of_chat_outbound where id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    creatorId: row.creator_id,
    threadKey: row.thread_key,
    fanKey: row.fan_key,
    authorId: row.author_id,
    body: row.body,
    priceCents: centsOrNull(row.price_cents),
    status: row.status ?? "pending",
    errorReason: row.error_reason,
    ofMessageKey: row.of_message_key,
    matchedMessageKey: row.matched_message_key,
  };
}

/** Unos minutos. Pasado ese rato, el mismo texto o PPV puede salir otra vez. */
export const DEDUPE_WINDOW_MS = 5 * 60 * 1000;

/** Si ese dedupe_key ya salió dentro de la ventana, reintentar no abre otro envío. */
export async function sentMessageForDedupe(sql: ReadSql, creatorId: string, dedupeKey: string, windowMs = DEDUPE_WINDOW_MS): Promise<string | null> {
  const hasDedupe = await columnExists(sql, "of_chat_outbound", "dedupe_key");
  if (!hasDedupe) return null;
  const since = new Date(Date.now() - Math.max(0, windowMs)).toISOString();
  const rows = await sql.query<{ of_message_key: string | null; matched_message_key: string | null }>(
    `select of_message_key, matched_message_key from of_chat_outbound
     where creator_id = $1 and dedupe_key = $2
       and created_at >= $3::timestamptz
       and (of_message_key is not null or matched_message_key is not null or coalesce(status, '') = 'sent')
     order by created_at desc
     limit 1`,
    [creatorId, dedupeKey, since],
  );
  return rows[0]?.of_message_key ?? rows[0]?.matched_message_key ?? null;
}

export async function rememberDedupeKey(sql: ReadSql, id: string, dedupeKey: string): Promise<void> {
  const hasDedupe = await columnExists(sql, "of_chat_outbound", "dedupe_key");
  if (!hasDedupe) return;
  await sql.query("update of_chat_outbound set dedupe_key = $2 where id = $1", [id, dedupeKey]);
}

/** Inserta una sola vez. Si el id ya existe, no pisa la fila. */
export async function insertOutboundOnce(sql: ReadSql, draft: OutboundDraft & { creatorId: string }): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `insert into of_chat_outbound (id, creator_id, thread_key, fan_key, author_id, body, price_cents, created_at, of_message_key, scheduled_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (id) do nothing
     returning id`,
    [draft.id, draft.creatorId, draft.threadKey, draft.fanKey, draft.authorId, draft.body, draft.priceCents, draft.createdAt, draft.ofMessageKey, draft.scheduledAt ?? null],
  );
  return rows.length > 0;
}

/** Solo un error propio vuelve a pending. Enviado o pendiente de confirmar no. */
export async function reopenOutboundError(
  sql: ReadSql,
  id: string,
  authorId: string,
  creatorId: string,
  threadKey: string,
): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `update of_chat_outbound
     set status = 'pending', error_reason = null
     where id = $1 and author_id = $2 and creator_id = $3 and thread_key = $4
       and status = 'error'
       and coalesce(error_reason, '') <> 'Pendiente de confirmar'
       and of_message_key is null
       and matched_message_key is null
     returning id`,
    [id, authorId, creatorId, threadKey],
  );
  return rows.length > 0;
}

/** Solo un error propio se descarta. No borra la fila. */
export async function discardOutboundError(sql: ReadSql, id: string, authorId: string): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `update of_chat_outbound
     set status = 'discarded'
     where id = $1 and author_id = $2 and status = 'error'
       and coalesce(error_reason, '') <> 'Pendiente de confirmar'
       and of_message_key is null
       and matched_message_key is null
     returning id`,
    [id, authorId],
  );
  return rows.length > 0;
}

/** La dueña cierra un pendiente de confirmar. No lo reenvía y no borra la fila. */
export async function reviewAwaitingOutbound(sql: ReadSql, id: string): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `update of_chat_outbound
     set status = 'discarded', error_reason = 'Revisado'
     where id = $1
       and error_reason = 'Pendiente de confirmar'
       and coalesce(status, 'pending') not in ('sent', 'discarded')
       and of_message_key is null
       and matched_message_key is null
     returning id`,
    [id],
  );
  return rows.length > 0;
}

/** Piezas del borrador. Si la tabla aún no existe (bases viejas de test), no hay piezas. */
async function pendingVaultPieces(
  sql: ReadSql,
  rows: ReadonlyArray<{ id: string; creator_id: string }>,
): Promise<Map<string, Array<{ id: string; name: string }>>> {
  const map = new Map<string, Array<{ id: string; name: string }>>();
  if (rows.length === 0) return map;
  const mediaTable = await sql.query<{ name: string | null }>("select to_regclass('public.of_outbound_media')::text as name");
  if (!mediaTable[0]?.name) return map;
  const ids = rows.map((row) => row.id);
  const slots = ids.map((_, index) => `$${index + 1}`).join(", ");
  const media = await sql.query<{ outbound_id: string; media_id: string | null }>(
    `select outbound_id, media_id, position from of_outbound_media
     where outbound_id in (${slots})
     order by position nulls last, media_id`,
    ids,
  );
  const titles = new Map<string, string>();
  const vaultTable = await sql.query<{ name: string | null }>("select to_regclass('public.of_vault_item')::text as name");
  if (vaultTable[0]?.name) {
    const creatorIds = [...new Set(rows.map((row) => row.creator_id))];
    const creatorSlots = creatorIds.map((_, index) => `$${index + 1}`).join(", ");
    const named = await sql.query<{ creator_id: string; item_key: string | null; title: string | null }>(
      `select creator_id, item_key, title from of_vault_item
       where creator_id in (${creatorSlots}) and item_key is not null`,
      creatorIds,
    );
    for (const row of named) {
      if (!row.item_key) continue;
      const title = row.title?.replace(/\s+/g, " ").trim();
      titles.set(`${row.creator_id}\0${row.item_key}`, title || row.item_key);
    }
  }
  const creatorOf = new Map(rows.map((row) => [row.id, row.creator_id]));
  for (const piece of media) {
    if (!piece.media_id) continue;
    const creatorId = creatorOf.get(piece.outbound_id) ?? "";
    const name = titles.get(`${creatorId}\0${piece.media_id}`) ?? piece.media_id;
    const list = map.get(piece.outbound_id) ?? [];
    list.push({ id: piece.media_id, name });
    map.set(piece.outbound_id, list);
  }
  return map;
}

function flagOrNull(value: boolean | string | null): boolean | null {
  if (value == null) return null;
  if (value === true || value === "t" || value === "true") return true;
  if (value === false || value === "f" || value === "false") return false;
  return null;
}

function centsOrNull(value: number | string | null): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clean(value: string | null): string | null {
  if (!value) return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || /cookie|set-cookie|authorization|password/i.test(text)) return "no se pudo leer";
  return text.slice(0, 400);
}
