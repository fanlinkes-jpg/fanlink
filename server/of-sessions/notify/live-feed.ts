import { alertKindOfNotification, type AlertEvent, type AlertFeed } from "../../../src/lib/live-alerts.ts";
import type { ReadSql } from "../sync/store.ts";

/** Lo más atrás que mira una consulta: una pestaña que estuvo cerrada no recibe un alud de avisos viejos. */
export const FEED_MAX_AGE_MS = 10 * 60_000;
export const FEED_LIMIT = 50;

type Row = { id: string; kind: string; creator_id: string; fan_key: string | null; fan_name: string | null; thread_key: string | null; amount_cents: number | string | null; excerpt: string | null; at: Date | string };

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

/**
 * Avisos nuevos desde `since` para las creadoras indicadas (null: todas, para la dueña).
 * Sin `since` solo devuelve la hora del servidor: la primera lectura es la línea base y no avisa de lo viejo.
 * Fuentes: filas nuevas de notificaciones de OnlyFans (compra, suscripción, propina), mensajes nuevos de fans
 * y whales que aparecen en la lectura de «En línea» (el importe de un whale es su gasto total en esa creadora).
 */
export async function loadAlertFeed(
  sql: ReadSql,
  input: { creatorIds: readonly string[] | null; since: string | null; allowMessages: boolean },
): Promise<AlertFeed> {
  const nowRow = await sql.query<{ now: Date | string }>("select now() as now");
  const now = iso(nowRow[0]!.now);
  const sinceMs = input.since ? Date.parse(input.since) : NaN;
  if (!Number.isFinite(sinceMs) || (input.creatorIds && input.creatorIds.length === 0)) return { now, events: [] };
  const since = new Date(Math.max(sinceMs, Date.parse(now) - FEED_MAX_AGE_MS)).toISOString();
  const scope = input.creatorIds ? "and creator_id = any($2::text[])" : "";
  const params: unknown[] = input.creatorIds ? [since, [...input.creatorIds]] : [since];

  const notifications = await sql.query<Row>(
    `select 'n:' || creator_id || ':' || notification_key as id, kind, creator_id, fan_key, fan_name, thread_key, amount_cents, null as excerpt, first_seen_at as at
     from of_notification
     where first_seen_at > $1 and kind in ('ppv', 'subscription', 'tip') ${scope}
     order by first_seen_at desc limit ${FEED_LIMIT}`,
    params,
  );
  const messages = input.allowMessages
    ? await sql.query<Row>(
        `select 'm:' || e.id as id, 'mensaje' as kind, e.creator_id, e.fan_key,
                coalesce(e.fan_name, t.fan_name) as fan_name,
                coalesce(t.thread_key, e.fan_key) as thread_key,
                null as amount_cents, e.excerpt, e.sent_at as at
         from of_fan_message_event e
         left join lateral (
           select thread_key, fan_name
           from of_chat_thread
           where creator_id = e.creator_id and (fan_key = e.fan_key or thread_key = e.fan_key)
           order by case when fan_name is not null then 0 else 1 end
           limit 1
         ) t on true
         where e.sent_at > $1 ${scope.replace('creator_id', 'e.creator_id')}
         order by e.sent_at desc limit ${FEED_LIMIT}`,
        params,
      )
    : [];

  const whales = input.allowMessages
    ? await sql.query<Row>(
        `select 'w:' || id as id, 'whale' as kind, creator_id, fan_key, fan_name, fan_key as thread_key, spent_cents as amount_cents, null as excerpt, created_at as at
         from of_whale_alert
         where created_at > $1 ${scope}
         order by created_at desc limit ${FEED_LIMIT}`,
        params,
      )
    : [];

  const events: AlertEvent[] = [];
  for (const row of [...notifications, ...messages, ...whales]) {
    const kind = row.kind === "mensaje" || row.kind === "whale" ? row.kind : alertKindOfNotification(row.kind);
    if (!kind) continue;
    events.push({
      id: row.id,
      kind,
      creatorId: row.creator_id,
      fanKey: row.fan_key,
      fanName: row.fan_name,
      threadKey: row.thread_key,
      amountCents: kind === "mensaje" || row.amount_cents == null ? null : Number(row.amount_cents),
      excerpt: row.excerpt ? row.excerpt.slice(0, 80) : null,
      at: iso(row.at),
    });
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  return { now, events: events.slice(-FEED_LIMIT) };
}
