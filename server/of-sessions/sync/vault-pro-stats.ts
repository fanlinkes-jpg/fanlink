/**
 * Estadísticas de Vault Pro por medio y por categoría.
 * Fuente: contadores que da OnlyFans en la bóveda (sentCount/salesCount)
 * y los envíos y compras que el CRM ya tiene de los chats sincronizados.
 * Si no hay nada, el valor es `null` («Sin datos»), nunca un cero inventado.
 */
import type { ReadSql } from "./store.ts";
import { historyFromMedia, historyFromSends, mergeFanUses, type FanVaultUse } from "./vault-model.ts";
import { loadVaultMirror } from "./vault-store.ts";
import type { VaultStat } from "../../../src/lib/vault-pro.ts";

export type VaultProItemStat = VaultStat & { itemId: string };
export type VaultProListStat = VaultStat & { listId: string; items: number };

export type VaultProStats = {
  items: VaultProItemStat[];
  lists: VaultProListStat[];
  total: VaultStat;
  /** Al chatter no le llegan importes. */
  moneyHidden: boolean;
  /** Fecha del último envío conocido. */
  lastSentAt: string | null;
};

type StatItem = { id: string; sentCount: number | null; salesCount: number | null; listId: string | null; listIds?: string[] };

function maxOrNull(left: number | null, right: number | null): number | null {
  if (left == null) return right;
  if (right == null) return left;
  return Math.max(left, right);
}

function addOrNull(left: number | null, right: number | null): number | null {
  if (left == null) return right;
  if (right == null) return left;
  return left + right;
}

/** Junta lo de OnlyFans y lo de los chats. OnlyFans manda si da más. */
export function aggregateVaultStats(items: readonly StatItem[], uses: readonly FanVaultUse[]): Map<string, VaultStat> {
  const byItem = new Map<string, FanVaultUse[]>();
  for (const use of uses) {
    const list = byItem.get(use.itemKey) ?? [];
    list.push(use);
    byItem.set(use.itemKey, list);
  }
  const out = new Map<string, VaultStat>();
  for (const item of items) {
    const own = byItem.get(item.id) ?? [];
    const ownSent = own.length > 0 ? own.length : null;
    const paid = own.filter((use) => use.priceCents != null && use.priceCents > 0);
    const ownPpv = paid.length > 0 ? paid.length : null;
    const ownBought = paid.length > 0 ? paid.filter((use) => use.purchased === true).length : null;
    const earned = paid.length > 0
      ? paid.filter((use) => use.purchased === true).reduce((sum, use) => sum + (use.priceCents ?? 0), 0)
      : null;
    const ofSent = item.sentCount != null && item.sentCount >= 0 ? item.sentCount : null;
    const ofSales = item.salesCount != null && item.salesCount >= 0 ? item.salesCount : null;
    const sent = maxOrNull(ofSent, ownSent);
    // Sin desglose de OnlyFans, sus envíos cuentan como envíos de pago solo si hay ventas.
    const ppvSent = maxOrNull(ofSales != null && ofSent != null ? ofSent : null, ownPpv);
    const bought = maxOrNull(ofSales, ownBought);
    out.set(item.id, { sent, ppvSent, bought, earnedCents: earned });
  }
  return out;
}

/** Suma de los medios de cada lista. `items` es cuántos medios tiene la lista en el espejo. */
export function aggregateListStats(
  lists: readonly { id: string }[],
  members: ReadonlyMap<string, ReadonlySet<string>>,
  stats: ReadonlyMap<string, VaultStat>,
): VaultProListStat[] {
  return lists.map((list) => {
    const ids = [...(members.get(list.id) ?? new Set<string>())];
    let total: VaultStat = { sent: null, ppvSent: null, bought: null, earnedCents: null };
    for (const id of ids) {
      const stat = stats.get(id);
      if (!stat) continue;
      total = sumStat(total, stat);
    }
    return { listId: list.id, items: ids.length, ...total };
  });
}

export function sumStat(left: VaultStat, right: VaultStat): VaultStat {
  return {
    sent: addOrNull(left.sent, right.sent),
    ppvSent: addOrNull(left.ppvSent, right.ppvSent),
    bought: addOrNull(left.bought, right.bought),
    earnedCents: addOrNull(left.earnedCents, right.earnedCents),
  };
}

export function membersOf(items: readonly StatItem[], extra: readonly { listKey: string; itemKey: string }[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  const add = (listId: string | null | undefined, itemId: string) => {
    if (!listId || listId === "all") return;
    const set = map.get(listId) ?? new Set<string>();
    set.add(itemId);
    map.set(listId, set);
  };
  for (const item of items) {
    add(item.listId, item.id);
    for (const listId of item.listIds ?? []) add(listId, item.id);
  }
  for (const row of extra) add(row.listKey, row.itemKey);
  return map;
}

export function hideMoney(stats: VaultProStats): VaultProStats {
  const strip = <T extends VaultStat>(stat: T): T => ({ ...stat, earnedCents: null });
  return {
    ...stats,
    items: stats.items.map(strip),
    lists: stats.lists.map(strip),
    total: strip(stats.total),
    moneyHidden: true,
  };
}

async function hasColumn(sql: ReadSql, table: string, column: string): Promise<boolean> {
  const rows = await sql.query<{ n: number }>(
    "select count(*)::int as n from information_schema.columns where table_name = $1 and column_name = $2",
    [table, column],
  );
  return (rows[0]?.n ?? 0) > 0;
}

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return String(value);
}

/** Todo lo que el CRM sabe de los envíos de esa creadora. Solo lectura de la base. */
export async function creatorVaultUses(sql: ReadSql, creatorId: string): Promise<FanVaultUse[]> {
  const sends = await sql.query<{
    fan_key: string; item_key: string; sent_at: Date | string | null; price_cents: number | null;
    purchased: boolean | null; author_id: string | null;
  }>(
    `select fan_key, item_key, sent_at, price_cents, purchased, author_id
     from of_vault_fan_send where creator_id = $1`,
    [creatorId],
  );
  let fromThread: FanVaultUse[] = [];
  if (await hasColumn(sql, "of_chat_message", "media_json")) {
    const messages = await sql.query<{
      fan_key: string | null; sent_at: Date | string | null; price_cents: number | null;
      purchased: boolean | null; author_id: string | null; media_json: string | null;
    }>(
      `select fan_key, sent_at, price_cents, purchased, author_id, media_json
       from of_chat_message
       where creator_id = $1 and from_fan = false and media_json is not null`,
      [creatorId],
    );
    fromThread = historyFromMedia(messages.map((row) => ({
      fanKey: row.fan_key,
      fromFan: false,
      sentAt: iso(row.sent_at),
      priceCents: row.price_cents,
      purchased: row.purchased,
      authorId: row.author_id,
      mediaJson: row.media_json,
    })));
  }
  return mergeFanUses([
    ...fromThread,
    ...historyFromSends(sends.map((row) => ({
      fanKey: row.fan_key,
      itemKey: row.item_key,
      sentAt: iso(row.sent_at),
      priceCents: row.price_cents,
      purchased: row.purchased,
      authorId: row.author_id,
    }))),
  ]);
}

export async function loadVaultProStats(sql: ReadSql, creatorId: string, options: { showMoney: boolean }): Promise<VaultProStats> {
  const mirror = await loadVaultMirror(sql, creatorId);
  const uses = await creatorVaultUses(sql, creatorId);
  const extra = await hasColumn(sql, "of_vault_list_item", "item_key")
    ? (await sql.query<{ list_key: string; item_key: string }>(
      "select list_key, item_key from of_vault_list_item where creator_id = $1",
      [creatorId],
    )).map((row) => ({ listKey: row.list_key, itemKey: row.item_key }))
    : [];
  const stats = aggregateVaultStats(mirror.items, uses);
  const members = membersOf(mirror.items, extra);
  let total: VaultStat = { sent: null, ppvSent: null, bought: null, earnedCents: null };
  for (const stat of stats.values()) total = sumStat(total, stat);
  const lastSentAt = uses.reduce<string | null>((latest, use) => (use.sentAt && (!latest || use.sentAt > latest) ? use.sentAt : latest), null);
  const result: VaultProStats = {
    items: [...stats.entries()].map(([itemId, stat]) => ({ itemId, ...stat })),
    lists: aggregateListStats(mirror.lists, members, stats),
    total,
    moneyHidden: false,
    lastSentAt,
  };
  return options.showMoney ? result : hideMoney(result);
}
