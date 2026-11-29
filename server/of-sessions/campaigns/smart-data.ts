import type { PaidPpv } from "../../../src/lib/ppv-suggest.ts";
import type { SmartFan } from "../../../src/lib/smart-lists.ts";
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
};

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Los fans de UNA creadora con su último mensaje, su última compra y su última renovación.
 * Compras: mensaje de pago, propina, post y stream. La suscripción y la renovación van aparte.
 */
export async function loadSmartFans(sql: ReadSql, creatorId: string): Promise<SmartFan[]> {
  const rows = await sql.query<FanRow>(
    `select f.fan_key, f.display_name, f.handle, p.nickname, f.status, f.spent_cents, f.subscribed_at, f.renew_auto, f.expires_at,
            m.last_msg, t.last_purchase, t.last_renewal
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
     where f.creator_id = $1`,
    [creatorId],
  );
  return rows.map((row) => ({
    fanKey: row.fan_key,
    name: row.display_name,
    handle: row.handle,
    nickname: row.nickname,
    status: row.status === "expired" ? "expired" : "active",
    spentCents: row.spent_cents == null ? null : Number(row.spent_cents),
    subscribedAt: iso(row.subscribed_at),
    renewAuto: row.renew_auto == null ? null : row.renew_auto === true || row.renew_auto === "t" || row.renew_auto === "true",
    expiresAt: iso(row.expires_at),
    lastFanMessageAt: iso(row.last_msg),
    lastPurchaseAt: iso(row.last_purchase),
    lastRenewalAt: iso(row.last_renewal),
  }));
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

/** Gasto total (céntimos) que OnlyFans da para cada fan de la creadora. Null si no lo dio. */
export async function loadFanSpend(sql: ReadSql, creatorId: string): Promise<Map<string, number | null>> {
  const rows = await sql.query<{ fan_key: string; spent_cents: number | string | null }>(
    "select fan_key, spent_cents from of_fan_read where creator_id = $1",
    [creatorId],
  );
  return new Map(rows.map((row) => [row.fan_key, row.spent_cents == null ? null : Number(row.spent_cents)]));
}
