import { WorkspaceAccessError } from "../../../src/lib/access-policy.ts";
import {
  canReadCreatorNotifications,
  chatterVisibleKinds,
  isFanSpendKind,
  isOwnerOnlyKind,
  kindsForTab,
  notificationLabels,
  notificationOfRead,
  noticeTab,
  ofListType,
  tabOf,
  PANEL_NOTICE_PAGE_SIZE,
  noticePanelCanShowMore,
  NOTIFICATION_TABS,
  NOTIFICATION_RETENTION_DAYS,
  type ParsedNotification,
  type NotificationCounts,
  type NotificationKind,
  type NotificationRecord,
  type NotificationTab,
} from "../../../src/lib/notifications.ts";

import { applyNoticeFanTargets, resolveNoticeFansFromLocal } from "./notice-fan-resolve.ts";

export type NotificationSql = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

export type NotificationSyncMeta = {
  creatorId: string;
  consecutiveFailures: number;
  lastAttemptAt: string | null;
};

const ORIGIN = "onlyfans";

export async function saveNotificationRead(
  sql: NotificationSql,
  creatorId: string,
  read: {
    items: ParsedNotification[];
    reason: string | null;
    captured: boolean;
    counts?: NotificationCounts | null;
    /** `chatMessagesCount` de /users/me: chats con no leídos, la cifra de Mensajes de OnlyFans. */
    chatUnread?: number | null;
    status?: number | null;
    motivo?: string | null;
    /** «Top X %» de users/me (performerTop). Se guarda como cifra del dashboard, como mucho una vez por hora. */
    ofRanking?: number | null;
  },
  now = new Date(),
): Promise<void> {
  const syncedAt = now.toISOString();
  if (read.ofRanking != null && Number.isFinite(read.ofRanking)) {
    await sql.query(
      `insert into of_dashboard_snapshot (creator_id, metric, taken_at, value)
       select $1, 'of_ranking', $2, $3
        where not exists (
          select 1 from of_dashboard_snapshot
           where creator_id = $1 and metric = 'of_ranking' and taken_at > $2::timestamptz - interval '1 hour' and value = $3)
       on conflict (creator_id, metric, taken_at) do update set value = excluded.value`,
      [creatorId, syncedAt, Math.round(read.ofRanking * 100)],
    ).catch(() => undefined);
  }
  const failed = !read.captured && Boolean(read.reason || read.motivo);
  const motivo = read.motivo ?? read.reason;
  await sql.query(
    `insert into of_notification_sync (
       creator_id, last_attempt_at, consecutive_failures, last_status, last_reason, unread_counts, last_http_status
     ) values ($1, $2, $3, $4, $5, $6::jsonb, $7)
     on conflict (creator_id) do update set
       last_attempt_at = excluded.last_attempt_at,
       consecutive_failures = case when $4 = 'ok' then 0 else of_notification_sync.consecutive_failures + 1 end,
       last_status = excluded.last_status,
       last_reason = excluded.last_reason,
       unread_counts = case
         when excluded.unread_counts is null then of_notification_sync.unread_counts
         else coalesce(of_notification_sync.unread_counts, '{}'::jsonb) || jsonb_strip_nulls(excluded.unread_counts)
       end,
       last_http_status = coalesce(excluded.last_http_status, of_notification_sync.last_http_status)`,
    [creatorId, syncedAt, failed ? 1 : 0, failed ? "error" : "ok", motivo, storedCounts(read.counts ?? null, read.chatUnread ?? null), read.status ?? null],
  );
  const keepRef = await hasNotificationColumn(sql, "message_ref");
  for (const item of read.items) {
    await sql.query(
      `insert into of_notification (
         creator_id, notification_key, kind, body, fan_key, fan_name, thread_key,
         amount_cents, occurred_at, pending, first_seen_at, synced_at, origin, of_unread,
         fan_handle, avatar_url, fan_lists, renew_auto, fan_seen_at, post_ref, post_link, post_text, of_type
         ${keepRef ? ", message_ref" : ""}
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23
         ${keepRef ? ", $24" : ""})
       on conflict (creator_id, notification_key) do update set
         kind = case
           when of_notification.kind in ('agency', 'other')
            and excluded.kind not in ('agency', 'other')
           then of_notification.kind
           when of_notification.kind in ('tip', 'ppv', 'subscription', 'renewal')
            and excluded.kind not in ('tip', 'ppv', 'subscription', 'renewal')
           then of_notification.kind
           else excluded.kind
         end,
         body = coalesce(excluded.body, of_notification.body),
         fan_key = coalesce(excluded.fan_key, of_notification.fan_key),
         fan_name = coalesce(excluded.fan_name, of_notification.fan_name),
         thread_key = coalesce(excluded.thread_key, of_notification.thread_key),
         amount_cents = coalesce(excluded.amount_cents, of_notification.amount_cents),
         occurred_at = coalesce(excluded.occurred_at, of_notification.occurred_at),
         pending = of_notification.pending or excluded.pending,
         synced_at = excluded.synced_at,
         of_unread = case when excluded.of_unread is not null then excluded.of_unread else of_notification.of_unread end,
         fan_handle = coalesce(excluded.fan_handle, of_notification.fan_handle),
         avatar_url = coalesce(excluded.avatar_url, of_notification.avatar_url),
         fan_lists = coalesce(excluded.fan_lists, of_notification.fan_lists),
         renew_auto = coalesce(excluded.renew_auto, of_notification.renew_auto),
         fan_seen_at = coalesce(excluded.fan_seen_at, of_notification.fan_seen_at),
         post_ref = coalesce(excluded.post_ref, of_notification.post_ref),
         post_link = coalesce(excluded.post_link, of_notification.post_link),
         post_text = coalesce(excluded.post_text, of_notification.post_text),
         of_type = coalesce(excluded.of_type, of_notification.of_type)
         ${keepRef ? ", message_ref = coalesce(excluded.message_ref, of_notification.message_ref)" : ""}`,
      [
        creatorId,
        item.key,
        item.kind,
        item.body,
        item.fanKey,
        item.fanName,
        item.threadKey,
        item.amountCents,
        item.occurredAt,
        item.pending,
        syncedAt,
        syncedAt,
        ORIGIN,
        item.ofUnread ?? null,
        item.fanHandle ?? null,
        item.avatarUrl ?? null,
        listsText(item.lists),
        item.renewAuto ?? null,
        item.fanSeenAt ?? null,
        item.postRef ?? null,
        item.postLink ?? null,
        item.postText ?? null,
        item.ofType ?? null,
        ...(keepRef ? [item.messageRef ?? null] : []),
      ],
    );
  }
  if (read.counts?.all === 0) {
    await sql.query("update of_notification set of_unread = false where creator_id = $1", [creatorId]);
  }
  const cutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * 86_400_000).toISOString();
  await sql.query(
    `delete from of_notification_seen
     where creator_id = $1
       and notification_key in (
         select notification_key from of_notification
         where creator_id = $1
           and (
             (occurred_at is not null and occurred_at < $2::timestamptz)
             or (occurred_at is null and first_seen_at < $2::timestamptz)
           )
       )`,
    [creatorId, cutoff],
  );
  await sql.query(
    `delete from of_notification
     where creator_id = $1
       and (
         (occurred_at is not null and occurred_at < $2::timestamptz)
         or (occurred_at is null and first_seen_at < $2::timestamptz)
       )`,
    [creatorId, cutoff],
  );
}

export type NotificationPage = {
  rows: NotificationRecord[];
};

const EXPANDED_UNSEEN_CAP = 1000;

export async function listNotificationRows(
  sql: NotificationSql,
  creatorId: string,
  _userId: string, // El visto es compartido: no filtra por usuario.
  options: {
    limit?: number;
    role?: "owner" | "member";
    tab?: NotificationTab | null;
    unseenOnly?: boolean;
    expandUnseen?: boolean;
    uncapped?: boolean;
  } = {},
): Promise<NotificationPage> {
  // Por defecto, como máximo 10, sin cursor. Se ignora un limit mayor.
  // Con expandUnseen: las últimas 10 más todas las no vistas de la pestaña
  // (ventana de 90 días, tope 1000) para que el recuento pueda llegar a 0.
  if (options.expandUnseen) {
    const [latest, unseen] = await Promise.all([
      listNotificationRows(sql, creatorId, _userId, { role: options.role, tab: options.tab, limit: PANEL_NOTICE_PAGE_SIZE }),
      listNotificationRows(sql, creatorId, _userId, {
        role: options.role,
        tab: options.tab,
        unseenOnly: true,
        uncapped: true,
        limit: EXPANDED_UNSEEN_CAP,
      }),
    ]);
    const keys = new Set(latest.rows.map((row) => row.key));
    const rows = [...latest.rows];
    for (const row of unseen.rows) {
      if (keys.has(row.key)) continue;
      keys.add(row.key);
      rows.push(row);
    }
    rows.sort((left, right) => {
      const byDate = (right.occurredAt ?? "").localeCompare(left.occurredAt ?? "");
      return byDate !== 0 ? byDate : right.key.localeCompare(left.key);
    });
    return { rows };
  }
  // Un limit 0 o negativo (o no numérico) es el tamaño del panel, no 1.
  const asked = options.limit;
  const limit = options.uncapped && typeof asked === "number" && Number.isFinite(asked) && asked > 0
    ? Math.floor(asked)
    : typeof asked === "number" && Number.isFinite(asked) && asked > 0
      ? Math.min(PANEL_NOTICE_PAGE_SIZE, Math.floor(asked))
      : PANEL_NOTICE_PAGE_SIZE;
  // Mismos kinds que el panel (también para la dueña): agency/other no ocupan el cupo de las últimas 10.
  const kinds = chatterVisibleKinds();
  const cutoff = notificationCutoff();
  const params: unknown[] = [creatorId, kinds, cutoff];
  let tabSql = "";
  const tab = options.tab && options.tab !== "all" ? options.tab : null;
  if (tab) {
    const type = ofListType(tab);
    params.push(kindsForTab(tab));
    const kindsParam = params.length;
    if (type) {
      params.push(type);
      tabSql = `and (n.of_type = $${params.length} or (n.of_type is null and n.kind = any($${kindsParam}::text[])))`;
    } else {
      tabSql = `and n.of_type is null and n.kind = any($${kindsParam}::text[])`;
    }
  }
  params.push(limit + 1);
  const rows = await sql.query<{
    notification_key: string;
    kind: string;
    body: string | null;
    fan_key: string | null;
    fan_name: string | null;
    thread_key: string | null;
    amount_cents: number | string | null;
    occurred_at: Date | string | null;
    pending: boolean | string;
    seen_at: Date | string | null;
    of_unread: boolean | string | null;
    fan_handle: string | null;
    avatar_url: string | null;
    fan_lists: string | null;
    renew_auto: boolean | string | null;
    fan_seen_at: Date | string | null;
    post_ref: string | null;
    post_link: string | null;
    post_text: string | null;
    of_type: string | null;
    message_ref: string | null;
  }>(
    `select n.notification_key, n.kind, n.body, n.fan_key, n.fan_name, n.thread_key,
            n.amount_cents, n.occurred_at, n.pending, s.seen_at, n.of_unread,
            n.fan_handle, n.avatar_url, n.fan_lists, n.renew_auto, n.fan_seen_at, n.post_ref,
            n.post_link, n.post_text, n.of_type${await hasNotificationColumn(sql, "message_ref") ? ", n.message_ref" : ""}
     from of_notification n
     left join lateral (
       select x.seen_at, x.user_id as seen_by
       from of_notification_seen x
       where x.creator_id = n.creator_id and x.notification_key = n.notification_key
       order by x.seen_at asc
       limit 1
     ) s on true
     where n.creator_id = $1
       and n.kind = any($2::text[])
       ${retainedSql(3)}
     ${options.unseenOnly ? UNSEEN_SQL : ""}
     ${tabSql}
     order by n.occurred_at desc nulls last, n.notification_key desc
     limit $${params.length}`,
    params,
  );
  const mapped = rows.flatMap((row) => {
    const kind = asKind(row.kind);
    if (!kind) return [];
    return [
      {
        creatorId,
        key: row.notification_key,
        kind,
        body: row.body,
        fanKey: row.fan_key,
        fanName: row.fan_name,
        threadKey: row.thread_key,
        amountCents: row.amount_cents == null ? null : Number(row.amount_cents),
        occurredAt: asIso(row.occurred_at),
        pending: row.pending === true || row.pending === "t" || row.pending === "true",
        seenAt: asIso(row.seen_at),
        ofUnread: row.of_unread == null ? null : row.of_unread === true || row.of_unread === "t" || row.of_unread === "true",
        fanHandle: row.fan_handle,
        avatarUrl: row.avatar_url,
        lists: listsOf(row.fan_lists),
        renewAuto: boolOrNull(row.renew_auto),
        fanSeenAt: asIso(row.fan_seen_at),
        postRef: row.post_ref,
        postLink: row.post_link,
        postText: row.post_text,
        ofType: row.of_type,
        messageRef: row.message_ref ?? null,
      },
    ];
  });
  const page = mapped.slice(0, limit);
  return { rows: page };
}

/** Los contadores de pestañas y, aparte, `chats`. Null si no hay nada que guardar. */
function storedCounts(counts: NotificationCounts | null, chatUnread: number | null): string | null {
  if (!counts && chatUnread == null) return null;
  return JSON.stringify({ ...(counts ?? {}), ...(chatUnread != null ? { chats: chatUnread } : {}) });
}

export type NotificationSyncState = {
  syncedAt: string | null;
  motivo: string | null;
  status: number | null;
  counts: NotificationCounts | null;
  /** Chats con no leídos según OnlyFans (`chatMessagesCount`). Null si nunca vino. */
  chatUnread: number | null;
  ok: boolean;
};

export async function notificationSyncState(sql: NotificationSql, creatorId: string): Promise<NotificationSyncState> {
  const rows = await sql.query<{
    last_attempt_at: Date | string | null;
    last_status: string;
    last_reason: string | null;
    last_http_status: number | string | null;
    unread_counts: NotificationCounts | string | null;
  }>(
    "select last_attempt_at, last_status, last_reason, last_http_status, unread_counts from of_notification_sync where creator_id = $1",
    [creatorId],
  );
  const row = rows[0];
  if (!row) return { syncedAt: null, motivo: null, status: null, counts: null, chatUnread: null, ok: false };
  const ok = row.last_status === "ok";
  return {
    syncedAt: asIso(row.last_attempt_at),
    motivo: row.last_reason,
    status: row.last_http_status == null ? null : Number(row.last_http_status),
    counts: ok ? asCounts(row.unread_counts) : null,
    chatUnread: chatUnreadOf(row.unread_counts),
    ok,
  };
}

export async function notificationSyncedAt(sql: NotificationSql, creatorId: string): Promise<string | null> {
  const state = await notificationSyncState(sql, creatorId);
  if (!state.ok) return null;
  return state.syncedAt;
}

export async function listNotificationMeta(sql: NotificationSql): Promise<NotificationSyncMeta[]> {
  const rows = await sql.query<{ creator_id: string; consecutive_failures: number | string; last_attempt_at: Date | string | null }>(
    "select creator_id, consecutive_failures, last_attempt_at from of_notification_sync",
  );
  return rows.map((row) => ({
    creatorId: row.creator_id,
    consecutiveFailures: Number(row.consecutive_failures) || 0,
    lastAttemptAt: asIso(row.last_attempt_at),
  }));
}

export async function notificationPageFor(
  sql: NotificationSql,
  access: { userId: string; role: "owner" | "member"; creatorIds: string[] },
  creatorId: string,
  tab?: NotificationTab | null,
  unseenOnly = false,
  limit?: number,
  expandUnseen = false,
) {
  if (!canReadCreatorNotifications(access, creatorId)) {
    return {
      role: access.role,
      syncedAt: null as string | null,
      items: [] as NotificationListRow[],
      counts: null as NotificationCounts | null,
      motivo: null as string | null,
      status: null as number | null,
      fanlinkUnread: null as number | null,
      unseenCounts: null as NotificationCounts | null,
      hasMoreUnseen: false,
    };
  }
  // La ruta del panel ignora un limit del cliente: por defecto las últimas 10, sin cursor.
  // expandUnseen une esas 10 con las no vistas que quedaban fuera, para poder llegar a 0.
  void limit;
  const [page, sync] = await Promise.all([
    listNotificationRows(sql, creatorId, access.userId, { role: access.role, tab, unseenOnly, limit: PANEL_NOTICE_PAGE_SIZE, expandUnseen }),
    notificationSyncState(sql, creatorId),
  ]);
  const unseenCounts = await countUnseenByTab(sql, creatorId, access.userId, access.role, sync);
  const handles = page.rows.flatMap((row) => (!row.fanKey && !row.threadKey && row.fanHandle ? [row.fanHandle] : []));
  const resolved = await resolveNoticeFansFromLocal(sql, creatorId, handles);
  const rows = applyNoticeFanTargets(page.rows, resolved);
  const items = rows.flatMap((row) => {
      const labels = notificationLabels(row, access.role);
      if (!labels) return [];
      return [
        {
          key: row.key,
          kind: row.kind,
          tab: tabOf(row.kind),
          body: row.body,
          fanKey: row.fanKey,
          fanName: row.fanName,
          threadKey: row.threadKey,
          amountCents: access.role === "owner" || isFanSpendKind(row.kind) ? row.amountCents : null,
          occurredAt: row.occurredAt,
          pending: row.pending,
          seen: notificationOfRead({ ofUnread: row.ofUnread ?? null, seenAt: row.seenAt }),
          ofUnread: row.ofUnread ?? null,
          fanHandle: row.fanHandle ?? null,
          avatarUrl: row.avatarUrl ?? null,
          lists: row.lists ?? null,
          renewAuto: row.renewAuto ?? null,
          fanSeenAt: row.fanSeenAt ?? null,
          postRef: row.postRef ?? null,
          postLink: row.postLink ?? null,
          postText: row.postText ?? null,
          ofType: row.ofType ?? null,
          messageRef: row.messageRef ?? null,
          labels,
        },
      ];
    });
  const tabKey = tab && tab !== "all" ? tab : "all";
  return {
    role: access.role,
    unseenCounts,
    syncedAt: sync.ok ? sync.syncedAt : null,
    counts: sync.counts,
    motivo: sync.motivo,
    status: sync.status,
    fanlinkUnread: unreadFromUnseen(unseenCounts, sync),
    items,
    hasMoreUnseen: noticePanelCanShowMore(unseenCounts?.[tabKey], items.filter((item) => !item.seen).length),
  };
}

export type NotificationListRow = {
  key: string;
  kind: NotificationRecord["kind"];
  tab: ReturnType<typeof tabOf>;
  body: string | null;
  fanKey: string | null;
  fanName: string | null;
  threadKey: string | null;
  amountCents: number | null;
  occurredAt: string | null;
  pending: boolean;
  seen: boolean;
  ofUnread: boolean | null;
  fanHandle: string | null;
  avatarUrl: string | null;
  lists: string[] | null;
  renewAuto: boolean | null;
  fanSeenAt: string | null;
  postRef: string | null;
  postLink: string | null;
  postText: string | null;
  ofType: string | null;
  messageRef: string | null;
  labels: NonNullable<ReturnType<typeof notificationLabels>>;
};

/**
 * Si la cuenta sincronizó bien, las pestañas sin avisos son 0.
 * «Sin datos» (null) solo si nunca se sincronizó o la lectura falló (un 429 conserva la cifra del CRM).
 */
export function applySyncToUnseenCounts(counts: NotificationCounts, sync: NotificationSyncState): NotificationCounts {
  if (sync.ok && sync.syncedAt) {
    const out = { ...counts };
    for (const tab of NOTIFICATION_TABS) if (out[tab] == null) out[tab] = 0;
    return out;
  }
  if (sync.status === 429) return counts;
  return Object.fromEntries(NOTIFICATION_TABS.map((tab) => [tab, null])) as NotificationCounts;
}

/** Misma cifra que la pastilla Todo y que el badge de la columna: no vistas del CRM. */
export function unreadFromUnseen(counts: NotificationCounts, sync: NotificationSyncState): number | null {
  if (sync.ok && sync.syncedAt) return counts.all ?? 0;
  if (sync.status === 429) return counts.all;
  return null;
}

/** Sin visto del CRM y sin isRead de OnlyFans. */
const UNSEEN_SQL = "and s.seen_at is null and n.of_unread is distinct from false";

/** Misma ventana de 90 días que el borrado al guardar: no cuenta lo que ya debería haberse ido. */
function retainedSql(param: number): string {
  return `and (
    (n.occurred_at is not null and n.occurred_at >= $${param}::timestamptz)
    or (n.occurred_at is null and n.first_seen_at >= $${param}::timestamptz)
  )`;
}

function notificationCutoff(now = new Date()): string {
  return new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * 86_400_000).toISOString();
}

const SEEN_JOIN = `left join lateral (
       select x.seen_at, x.user_id as seen_by
       from of_notification_seen x
       where x.creator_id = n.creator_id and x.notification_key = n.notification_key
       order by x.seen_at asc
       limit 1
     ) s on true`;

/**
 * No vistas por pestaña según el visto compartido del CRM. Mismos kinds que el panel
 * (chatterVisibleKinds, también para la dueña): agency/other no cuentan, porque panelNoticeRows
 * las oculta. Si la cuenta sincronizó, una pestaña sin avisos es 0; «Sin datos» (null) solo si
 * nunca se sincronizó o la lectura falló. Un 429 conserva la cifra del CRM. Todo es la suma
 * de esas no vistas. Pasa `sync` si ya lo tienes: no se vuelve a consultar.
 */
export async function countUnseenByTab(
  sql: NotificationSql,
  creatorId: string,
  _userId: string,
  _role: "owner" | "member",
  sync?: NotificationSyncState,
): Promise<NotificationCounts> {
  const kinds = chatterVisibleKinds();
  const cutoff = notificationCutoff();
  const rows = await sql.query<{ kind: string; of_type: string | null; total: string | number; unseen: string | number }>(
    `select n.kind, n.of_type, count(*)::int as total,
            count(*) filter (where s.seen_at is null and n.of_unread is distinct from false)::int as unseen
     from of_notification n
     ${SEEN_JOIN}
     where n.creator_id = $1
       and n.kind = any($2::text[])
       ${retainedSql(3)}
     group by n.kind, n.of_type`,
    [creatorId, kinds, cutoff],
  );
  const counts = Object.fromEntries(NOTIFICATION_TABS.map((tab) => [tab, null])) as NotificationCounts;
  for (const row of rows) {
    const total = Number(row.total) || 0;
    if (total <= 0) continue;
    const unseen = Number(row.unseen) || 0;
    counts.all = (counts.all ?? 0) + unseen;
    const tab = noticeTab({ ofType: row.of_type, kind: row.kind as NotificationKind });
    if (tab && tab !== "all") counts[tab] = (counts[tab] ?? 0) + unseen;
  }
  return applySyncToUnseenCounts(counts, sync ?? await notificationSyncState(sql, creatorId));
}

/** Badges de la columna: una pasada de sync y otra de no vistas, sin listar filas. */
export async function listUnseenNoticeBadges(
  sql: NotificationSql,
  creatorIds: readonly string[],
): Promise<Array<{ creatorId: string; unread: number | null }>> {
  const ids = [...new Set(creatorIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const kinds = chatterVisibleKinds();
  const cutoff = notificationCutoff();
  const [syncRows, countRows] = await Promise.all([
    sql.query<{ creator_id: string; last_attempt_at: Date | string | null; last_status: string; last_http_status: number | string | null }>(
      "select creator_id, last_attempt_at, last_status, last_http_status from of_notification_sync where creator_id = any($1::text[])",
      [ids],
    ),
    sql.query<{ creator_id: string; unseen: string | number }>(
      `select n.creator_id, count(*) filter (where s.seen_at is null and n.of_unread is distinct from false)::int as unseen
       from of_notification n
       ${SEEN_JOIN}
       where n.creator_id = any($1::text[])
         and n.kind = any($2::text[])
         ${retainedSql(3)}
       group by n.creator_id`,
      [ids, kinds, cutoff],
    ),
  ]);
  const syncBy = new Map(syncRows.map((row) => [row.creator_id, row]));
  const unseenBy = new Map(countRows.map((row) => [row.creator_id, Number(row.unseen) || 0]));
  return ids.map((creatorId) => {
    const row = syncBy.get(creatorId);
    const sync: NotificationSyncState = row
      ? {
          syncedAt: row.last_attempt_at ? (row.last_attempt_at instanceof Date ? row.last_attempt_at.toISOString() : String(row.last_attempt_at)) : null,
          motivo: null,
          status: row.last_http_status == null ? null : Number(row.last_http_status),
          counts: null,
          chatUnread: null,
          ok: row.last_status === "ok",
        }
      : { syncedAt: null, motivo: null, status: null, counts: null, chatUnread: null, ok: false };
    const raw = Object.fromEntries(NOTIFICATION_TABS.map((tab) => [tab, tab === "all" ? (unseenBy.get(creatorId) ?? null) : null])) as NotificationCounts;
    if (unseenBy.has(creatorId)) raw.all = unseenBy.get(creatorId) ?? 0;
    return { creatorId, unread: unreadFromUnseen(applySyncToUnseenCounts(raw, sync), sync) };
  });
}

/** Misma cifra que la pastilla Todo: no vistas del CRM en 90 días, visibles en el panel. */
export async function countFanlinkUnread(
  sql: NotificationSql,
  creatorId: string,
  userId: string,
  role: "owner" | "member",
): Promise<number | null> {
  const sync = await notificationSyncState(sql, creatorId);
  return unreadFromUnseen(await countUnseenByTab(sql, creatorId, userId, role, sync), sync);
}

function boolOrNull(value: boolean | string | null): boolean | null {
  if (value == null) return null;
  if (value === true || value === "t" || value === "true") return true;
  if (value === false || value === "f" || value === "false") return false;
  return null;
}

function listsText(lists: string[] | null | undefined): string | null {
  if (lists == null) return null;
  return lists.join("\n");
}

function listsOf(value: string | null): string[] | null {
  if (value == null) return null;
  if (value === "") return [];
  return value.split("\n").filter((item) => item.length > 0);
}

function chatUnreadOf(value: NotificationCounts | string | null): number | null {
  const parsed = typeof value === "string" ? safeJson(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return countOrNull((parsed as Record<string, unknown>).chats);
}

function asCounts(value: NotificationCounts | string | null): NotificationCounts | null {
  if (!value) return null;
  const parsed = typeof value === "string" ? safeJson(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const raw = parsed as Partial<Record<keyof NotificationCounts, unknown>>;
  const counts: NotificationCounts = {
    all: countOrNull(raw.all),
    subscriptions: countOrNull(raw.subscriptions),
    purchases: countOrNull(raw.purchases),
    tips: countOrNull(raw.tips),
    tags: countOrNull(raw.tags),
    comments: countOrNull(raw.comments),
    mentions: countOrNull(raw.mentions),
    likes: countOrNull(raw.likes),
    promotions: countOrNull(raw.promotions),
    onlyfans: countOrNull(raw.onlyfans),
  };
  return Object.values(counts).some((item) => item != null) ? counts : null;
}

function countOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export async function markableNotifications(
  sql: NotificationSql,
  access: { userId: string; role: "owner" | "member"; creatorIds: string[] },
  creatorId: string,
  keys: string[] | null,
): Promise<Array<{ key: string; kind: NotificationRecord["kind"] }>> {
  if (!canReadCreatorNotifications(access, creatorId)) {
    throw new WorkspaceAccessError("No tienes esa cuenta.");
  }
  const rows = keys == null
    ? await sql.query<{ notification_key: string; kind: string }>(
      "select notification_key, kind from of_notification where creator_id = $1 limit 500",
      [creatorId],
    ).then((found) => found.flatMap((row) => {
      const kind = asKind(row.kind);
      return kind ? [{ key: row.notification_key, kind }] : [];
    }))
    : await notificationKinds(sql, creatorId, keys);
  return rows.filter((row) => access.role === "owner" || !isOwnerOnlyKind(row.kind));
}

export async function markNotificationPage(
  sql: NotificationSql,
  access: { userId: string; role: "owner" | "member"; creatorIds: string[] },
  creatorId: string,
  keys: string[] | null,
): Promise<number> {
  if (!canReadCreatorNotifications(access, creatorId)) {
    throw new WorkspaceAccessError("No tienes esa cuenta.");
  }
  const visible = new Set(
    (await notificationKinds(sql, creatorId, keys ?? []))
      .filter((row) => access.role === "owner" || !isOwnerOnlyKind(row.kind))
      .map((row) => row.key),
  );
  return markNotificationsSeen(sql, creatorId, access.userId, (keys ?? []).filter((key) => visible.has(key)));
}

export async function notificationKinds(
  sql: NotificationSql,
  creatorId: string,
  keys: string[],
): Promise<Array<{ key: string; kind: NotificationRecord["kind"] }>> {
  const clean = [...new Set(keys.map((key) => key.trim()).filter(Boolean))].slice(0, 200);
  if (clean.length === 0) return [];
  const rows = await sql.query<{ notification_key: string; kind: string }>(
    "select notification_key, kind from of_notification where creator_id = $1 and notification_key = any($2::text[])",
    [creatorId, clean],
  );
  return rows.flatMap((row) => {
    const kind = asKind(row.kind);
    return kind ? [{ key: row.notification_key, kind }] : [];
  });
}

export async function markNotificationsSeen(
  sql: NotificationSql,
  creatorId: string,
  userId: string,
  keys: string[],
  now = new Date(),
): Promise<number> {
  const clean = [...new Set(keys.map((key) => key.trim()).filter(Boolean))].slice(0, 200);
  if (!userId || clean.length === 0) return 0;
  const rows = await sql.query<{ notification_key: string }>(
    `insert into of_notification_seen (creator_id, notification_key, user_id, seen_at)
     select n.creator_id, n.notification_key, $3, $4
     from of_notification n
     where n.creator_id = $1 and n.notification_key = any($2::text[])
     on conflict (creator_id, notification_key, user_id) do nothing
     returning notification_key`,
    [creatorId, clean, userId, now.toISOString()],
  );
  return rows.length;
}

async function hasNotificationColumn(sql: NotificationSql, column: string): Promise<boolean> {
  const rows = await sql.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_name = 'of_notification' and column_name = $1",
    [column],
  );
  return rows.length > 0;
}

function asIso(value: Date | string | null): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function asKind(value: string): NotificationRecord["kind"] | null {
  switch (value) {
    case "like":
    case "comment":
    case "tag":
    case "subscription":
    case "renewal":
    case "tip":
    case "ppv":
    case "message":
    case "mention":
    case "promotion":
    case "system":
    case "agency":
    case "other":
      return value;
    default:
      return null;
  }
}
