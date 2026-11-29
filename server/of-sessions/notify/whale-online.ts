import { shownSpendCents } from "../../../src/lib/row-spend.ts";
import type { ReadSql } from "../sync/store.ts";

/** Whale: más de 200 $ gastados (mismo corte que los segmentos: 20001 céntimos o más). */
export const WHALE_MIN_CENTS = 20_001;
/** Un mismo fan no vuelve a avisar antes de esto, aunque entre y salga. */
export const WHALE_REALERT_MS = 4 * 60 * 60_000;
const KEEP_DAYS = 30;

export type OnlineSeenFan = { fanKey: string; fanName: string | null; spentCents: number | null };
export type SeenRow = { fanKey: string; lastSeenAt: number | null; lastAlertAt: number | null };

/**
 * Fans a avisar en esta lectura de «En línea».
 * - Primera lectura de la creadora (`prevReadAt` null): línea base, no avisa de nadie.
 * - Solo whales con gasto conocido (el de la lectura o, si falta, el guardado). Sin gasto no se avisa.
 * - Solo si no estaba en línea en la lectura anterior y no se le avisó hace menos de 4 horas.
 */
export function pickWhaleAlerts(input: {
  prevReadAt: number | null;
  now: number;
  fans: readonly OnlineSeenFan[];
  seen: readonly SeenRow[];
  storedSpend: ReadonlyMap<string, number | null>;
}): Array<{ fanKey: string; fanName: string | null; spentCents: number }> {
  if (input.prevReadAt == null) return [];
  const seen = new Map(input.seen.map((row) => [row.fanKey, row]));
  const out: Array<{ fanKey: string; fanName: string | null; spentCents: number }> = [];
  for (const fan of input.fans) {
    const spent = fan.spentCents ?? input.storedSpend.get(fan.fanKey) ?? null;
    if (spent == null || !Number.isFinite(spent) || spent < WHALE_MIN_CENTS) continue;
    const row = seen.get(fan.fanKey);
    const wasOnline = row?.lastSeenAt != null && row.lastSeenAt >= input.prevReadAt - 1000;
    if (wasOnline) continue;
    if (row?.lastAlertAt != null && input.now - row.lastAlertAt < WHALE_REALERT_MS) continue;
    out.push({ fanKey: fan.fanKey, fanName: fan.fanName, spentCents: Math.round(spent) });
  }
  return out;
}

const time = (value: Date | string | null): number | null => {
  if (value == null) return null;
  const ms = (value instanceof Date ? value : new Date(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
};

/**
 * El gasto de OnlyFans viene en neto: se pasa al bruto que enseña el CRM (neto / 0,8) antes de compararlo con 201 $.
 * Se llama con cada lectura buena de «En línea» de una creadora (corte, entre cortes o panel de fans en línea).
 * No pide nada a OnlyFans: solo compara con la lectura anterior y guarda avisos para la campana.
 */
export async function noteOnlineRead(sql: ReadSql, creatorId: string, netFans: readonly OnlineSeenFan[], at: Date = new Date()): Promise<{ alerted: number }> {
  const fans = netFans.map((fan) => ({ ...fan, spentCents: fan.spentCents == null ? null : shownSpendCents(fan.spentCents) }));
  const keys = [...new Set(fans.map((fan) => fan.fanKey))];
  const prev = await sql.query<{ read_at: Date | string }>("select read_at from of_online_read where creator_id = $1", [creatorId]);
  const seenRows = keys.length
    ? await sql.query<{ fan_key: string; last_seen_at: Date | string | null; last_alert_at: Date | string | null }>(
        "select fan_key, last_seen_at, last_alert_at from of_online_seen where creator_id = $1 and fan_key = any($2::text[])",
        [creatorId, keys],
      )
    : [];
  const missingSpend = fans.filter((fan) => fan.spentCents == null).map((fan) => fan.fanKey);
  const stored = missingSpend.length
    ? await sql.query<{ fan_key: string; spent_cents: number | string | null }>(
        "select fan_key, spent_cents from of_fan_read where creator_id = $1 and fan_key = any($2::text[])",
        [creatorId, missingSpend],
      )
    : [];
  const picks = pickWhaleAlerts({
    prevReadAt: prev[0] ? time(prev[0].read_at) : null,
    now: at.getTime(),
    fans,
    seen: seenRows.map((row) => ({ fanKey: row.fan_key, lastSeenAt: time(row.last_seen_at), lastAlertAt: time(row.last_alert_at) })),
    storedSpend: new Map(stored.map((row) => [row.fan_key, row.spent_cents == null ? null : shownSpendCents(Number(row.spent_cents))])),
  });

  const stamp = at.toISOString();
  await sql.query(
    `insert into of_online_read (creator_id, read_at) values ($1, $2)
     on conflict (creator_id) do update set read_at = excluded.read_at`,
    [creatorId, stamp],
  );
  if (keys.length) {
    await sql.query(
      `insert into of_online_seen (creator_id, fan_key, last_seen_at)
       select $1, key, $2::timestamptz from unnest($3::text[]) as key
       on conflict (creator_id, fan_key) do update set last_seen_at = excluded.last_seen_at`,
      [creatorId, stamp, keys],
    );
  }
  let alerted = 0;
  const limit = new Date(at.getTime() - WHALE_REALERT_MS).toISOString();
  for (const pick of picks) {
    // Condicional y atómico: dos lecturas a la vez no avisan dos veces.
    const claimed = await sql.query<{ fan_key: string }>(
      `update of_online_seen set last_alert_at = $3
       where creator_id = $1 and fan_key = $2 and (last_alert_at is null or last_alert_at < $4)
       returning fan_key`,
      [creatorId, pick.fanKey, stamp, limit],
    );
    if (!claimed.length) continue;
    await sql.query(
      "insert into of_whale_alert (creator_id, fan_key, fan_name, spent_cents, created_at) values ($1, $2, $3, $4, $5)",
      [creatorId, pick.fanKey, pick.fanName, pick.spentCents, stamp],
    );
    alerted += 1;
  }
  const cutoff = new Date(at.getTime() - KEEP_DAYS * 86_400_000).toISOString();
  await sql.query("delete from of_online_seen where last_seen_at < $1", [cutoff]);
  await sql.query("delete from of_whale_alert where created_at < $1", [cutoff]);
  return { alerted };
}
