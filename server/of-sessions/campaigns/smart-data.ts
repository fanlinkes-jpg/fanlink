import type { PaidPpv } from "../../../src/lib/ppv-suggest.ts";
import type { SmartFan } from "../../../src/lib/smart-lists.ts";
import { shownSpendCents } from "../../../src/lib/row-spend.ts";
import type { ReadSql } from "../sync/store.ts";

type FanRow = {
  fan_key: string;
  display_name: string | null;
  handle: string | null;
  nickname: string | null;
  status: string;
  spent_cents: number | string | null;
  subscribed_at: Date | string | null;
  renew_auto: boolean | string | null;
  expires_at: Date | string | null;
  last_msg: Date | string | null;
  last_purchase: Date | string | null;
  last_renewal: Date | string | null;
  tips_cents: number | string | null;
  ppv_cents: number | string | null;
  f_tips: number | string | null;
  f_messages: number | string | null;
  f_posts: number | string | null;
  f_subscribes: number | string | null;
  of_lists: string[] | string | null;
};

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Los fans de UNA creadora con su último mensaje, su última compra y su última renovación.
 * Compras: mensaje de pago, propina, post y stream (movimientos, PPV marcados como pagados en el chat y avisos de compra).
 * La suscripción y la renovación van aparte.
 * Gasto: el que enseña el CRM (bruto = neto de OnlyFans / 0,8), la misma regla que la ficha del fan.
 * Propinas y PPV de toda la vida salen del desglose de OnlyFans en la ficha del fan, si el fan tiene ficha leída.
 */
export async function loadSmartFans(sql: ReadSql, creatorId: string): Promise<SmartFan[]> {
  const rows = await sql.query<FanRow>(
    `select f.fan_key, f.display_name, f.handle, p.nickname, f.status, f.spent_cents, f.subscribed_at, f.renew_auto, f.expires_at,
            m.last_msg,
            greatest(t.last_purchase, c.last_chat_purchase, n.last_notice) as last_purchase,
            t.last_renewal,
            -- Desglose de OnlyFans primero; si falta, una propina o un PPV pagado visto en chats o movimientos ya dice que es > 0.
            coalesce(f.tips_cents, th.tips_cents, nullif(greatest(coalesce(c.chat_tips, 0), coalesce(tx.tx_tips, 0)), 0)) as tips_cents,
            coalesce(f.messages_cents, th.ppv_cents, nullif(greatest(coalesce(c.chat_ppv, 0), coalesce(tx.tx_ppv, 0) - coalesce(tx.tx_tips, 0)), 0)) as ppv_cents,
            f.tips_cents as f_tips, f.messages_cents as f_messages, f.posts_cents as f_posts, f.subscribes_cents as f_subscribes,
            ol.of_lists
     from of_fan_read f
     left join of_fan_profile p on p.creator_id = f.creator_id and p.fan_key = f.fan_key
     left join (
       select fan_key, max(sent_at) as last_msg
       from of_chat_message where creator_id = $1 and from_fan = true and fan_key is not null group by fan_key
     ) m on m.fan_key = f.fan_key
     left join (
       select fan_key,
              max(occurred_at) filter (where kind in ('message', 'tip', 'post', 'stream') and gross_cents > 0) as last_purchase,
              max(occurred_at) filter (where kind in ('subscription', 'renewal') and gross_cents > 0) as last_renewal
       from of_transaction where creator_id = $1 and fan_key is not null group by fan_key
     ) t on t.fan_key = f.fan_key
     left join (
       -- PPV propio marcado como pagado y avisos de compra/propina dentro del chat (event_kind), con su fecha.
       select fan_key,
              max(sent_at) as last_chat_purchase,
              sum(event_cents) filter (where event_kind = 'propina' and event_cents > 0) as chat_tips,
              sum(price_cents) filter (where from_fan = false and purchased = true and price_cents > 0) as chat_ppv
       from of_chat_message
       where creator_id = $1 and fan_key is not null
         and ((from_fan = false and purchased = true and price_cents > 0) or (event_kind in ('compra', 'propina') and event_cents > 0))
       group by fan_key
     ) c on c.fan_key = f.fan_key
     left join (
       select fan_key, sum(gross_cents) as tx_ppv, sum(gross_cents) filter (where kind = 'tip') as tx_tips
       from of_transaction where creator_id = $1 and fan_key is not null and kind in ('message', 'tip') and gross_cents > 0 group by fan_key
     ) tx on tx.fan_key = f.fan_key
     left join (
       select fan_key, max(coalesce(occurred_at, first_seen_at)) as last_notice
       from of_notification where creator_id = $1 and kind in ('ppv', 'tip') and amount_cents > 0 and fan_key is not null group by fan_key
     ) n on n.fan_key = f.fan_key
     left join (
       select fan_key, max(tips_cents) as tips_cents, max(messages_cents) as ppv_cents
       from of_chat_thread where creator_id = $1 and fan_key is not null group by fan_key
     ) th on th.fan_key = f.fan_key
     left join (
       select fan_key, array_agg(list_key) as of_lists from of_list_member where creator_id = $1 group by fan_key
     ) ol on ol.fan_key = f.fan_key
     where f.creator_id = $1`,
    [creatorId],
  );
  const synced = await loadSyncedLists(sql, creatorId);
  return rows.map((row) => {
    const lists = new Set(Array.isArray(row.of_lists) ? row.of_lists : typeof row.of_lists === "string" ? row.of_lists.replace(/[{}]/g, "").split(",").filter(Boolean) : []);
    // La renovación sale de las listas Renew On / Renew Off de OnlyFans, no de un campo suelto de la ficha.
    const renewFromLists = synced.has("rebill_on") && synced.has("rebill_off") ? (lists.has("rebill_on") ? true : lists.has("rebill_off") ? false : null) : null;
    return fanOf(row, lists, renewFromLists);
  });
}

/** Listas de OnlyFans leídas hasta el final en la última lectura. */
export async function loadSyncedLists(sql: ReadSql, creatorId: string): Promise<Set<string>> {
  const rows = await sql.query<{ list_key: string }>("select list_key from of_list_sync where creator_id = $1 and complete = true", [creatorId]);
  return new Set(rows.map((row) => row.list_key));
}

function fanOf(row: FanRow, ofLists: Set<string>, renewFromLists: boolean | null): SmartFan {
  return ({
    fanKey: row.fan_key,
    name: row.display_name,
    handle: row.handle,
    nickname: row.nickname,
    status: row.status === "expired" ? "expired" : "active",
    spentCents: row.spent_cents == null ? null : shownSpendCents(Number(row.spent_cents)),
    subscribedAt: iso(row.subscribed_at),
    renewAuto: renewFromLists,
    ofLists,
    expiresAt: iso(row.expires_at),
    lastFanMessageAt: iso(row.last_msg),
    lastPurchaseAt: iso(row.last_purchase),
    lastRenewalAt: iso(row.last_renewal),
    tipsCents: row.tips_cents == null ? null : Number(row.tips_cents),
    ppvCents: row.ppv_cents == null ? null : Number(row.ppv_cents),
    purchasesCents: row.f_tips == null || row.f_messages == null || row.f_posts == null ? null : Number(row.f_tips) + Number(row.f_messages) + Number(row.f_posts),
    subscribesCents: row.f_subscribes == null ? null : Number(row.f_subscribes),
  });
}

/** Primer movimiento sincronizado de la creadora (ms). Null si no hay ninguno: entonces no se sabe cuándo pagó nadie. */
export async function loadPaymentsSince(sql: ReadSql, creatorId: string): Promise<number | null> {
  const rows = await sql.query<{ first: Date | string | null }>("select min(occurred_at) as first from of_transaction where creator_id = $1", [creatorId]);
  const first = rows[0]?.first;
  if (first == null) return null;
  const ms = (first instanceof Date ? first : new Date(first)).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * PPV que los fans pagaron de verdad en los chats de esta creadora.
 * Fuente principal: movimientos «message» de OnlyFans (lo que el fan pagó). Un PPV propio solo queda marcado
 * como pagado en el chat si OnlyFans lo da como abierto, así que esa marca es la fuente de apoyo y solo se usa
 * para los fans sin movimientos (para no contar dos veces la misma compra).
 */
export async function loadPaidPpv(sql: ReadSql, creatorId: string): Promise<PaidPpv[]> {
  const [moves, chats] = await Promise.all([
    sql.query<{ fan_key: string; price_cents: number | string }>(
      `select fan_key, gross_cents as price_cents from of_transaction
       where creator_id = $1 and kind = 'message' and gross_cents > 0 and fan_key is not null`,
      [creatorId],
    ),
    sql.query<{ fan_key: string; price_cents: number | string }>(
      `select fan_key, price_cents from of_chat_message
       where creator_id = $1 and from_fan = false and purchased = true and price_cents > 0 and fan_key is not null`,
      [creatorId],
    ),
  ]);
  const withMoves = new Set(moves.map((row) => row.fan_key));
  return [...moves, ...chats.filter((row) => !withMoves.has(row.fan_key))].map((row) => ({ fanKey: row.fan_key, priceCents: Number(row.price_cents) }));
}

/** Gasto total (céntimos, el que enseña el CRM) de cada fan de la creadora. Null si OnlyFans no lo dio. */
export async function loadFanSpend(sql: ReadSql, creatorId: string): Promise<Map<string, number | null>> {
  const rows = await sql.query<{ fan_key: string; spent_cents: number | string | null }>(
    "select fan_key, spent_cents from of_fan_read where creator_id = $1",
    [creatorId],
  );
  return new Map(rows.map((row) => [row.fan_key, row.spent_cents == null ? null : shownSpendCents(Number(row.spent_cents))]));
}
