import { randomUUID } from "node:crypto";
import {
  BASE_LISTS, baseDef, baseListId, CriteriaError, LEGACY_BASE_CRITERIA, editableFields, fansInCriteria, hasAnyCriterion, parseCriteria,
  type BaseKey, type ListCriteria,
} from "../../../src/lib/fan-lists.ts";
import type { ReadSql } from "../sync/store.ts";
import { loadPaymentsSince, loadSmartFans, loadSyncedLists } from "./smart-data.ts";
import { declaredTotalOf } from "../sync/of-user-lists.ts";

export type FanListRow = {
  id: string;
  creatorId: string;
  kind: "base" | "custom";
  baseKey: BaseKey | null;
  name: string;
  criteria: ListCriteria;
  count: number | null;
  noData: number | null;
  refreshedAt: string | null;
};

type DbRow = {
  id: string;
  creator_id: string;
  kind: string;
  base_key: string | null;
  name: string;
  criteria: unknown;
  fan_count: number | string | null;
  no_data_count: number | string | null;
  refreshed_at: Date | string | null;
};

const MAX_CUSTOM_LISTS = 40;

function rowOf(row: DbRow): FanListRow {
  const raw = typeof row.criteria === "string" ? (JSON.parse(row.criteria) as unknown) : row.criteria;
  let criteria: ListCriteria = {};
  try {
    criteria = parseCriteria(raw);
  } catch {
    criteria = {};
  }
  return {
    id: row.id,
    creatorId: row.creator_id,
    kind: row.kind === "base" ? "base" : "custom",
    baseKey: baseDef(row.base_key) ? (row.base_key as BaseKey) : null,
    name: row.name,
    criteria,
    count: row.fan_count == null ? null : Number(row.fan_count),
    noData: row.no_data_count == null ? null : Number(row.no_data_count),
    refreshedAt: row.refreshed_at == null ? null : (row.refreshed_at instanceof Date ? row.refreshed_at : new Date(row.refreshed_at)).toISOString(),
  };
}

const SELECT = "select id, creator_id, kind, base_key, name, criteria, fan_count, no_data_count, refreshed_at from fan_list";

/** Crea las listas base que falten de la creadora. No toca las que ya existen ni sus criterios editados. */
export async function ensureBaseLists(sql: ReadSql, creatorId: string): Promise<void> {
  for (const [index, def] of BASE_LISTS.entries()) {
    await sql.query(
      `insert into fan_list (id, creator_id, kind, base_key, name, criteria, sort)
       values ($1, $2, 'base', $3, $4, $5::jsonb, $6)
       on conflict do nothing`,
      [baseListId(creatorId, def.key), creatorId, def.key, def.name, JSON.stringify(def.criteria), index * 10],
    );
    // Una base que sigue con un valor por defecto antiguo (nadie la editó) pasa al nuevo. Ej.: Freeloader ya no pide 30 días suscrito.
    for (const legacy of LEGACY_BASE_CRITERIA[def.key] ?? []) {
      await sql.query(
        "update fan_list set criteria = $2::jsonb, name = $3, fan_count = null, no_data_count = null, refreshed_at = null where id = $1 and kind = 'base' and criteria = $4::jsonb",
        [baseListId(creatorId, def.key), JSON.stringify(def.criteria), def.name, JSON.stringify(legacy)],
      );
    }
    // Una base sin cifras editables se queda siempre como la define el código (por ejemplo, pasó de un filtro propio a una lista de OnlyFans).
    if (editableFields(def.key).length === 0) {
      await sql.query(
        "update fan_list set criteria = $2::jsonb, name = $3, sort = $4, fan_count = null, no_data_count = null, refreshed_at = null where id = $1 and kind = 'base' and criteria is distinct from $2::jsonb",
        [baseListId(creatorId, def.key), JSON.stringify(def.criteria), def.name, index * 10],
      );
    } else {
      await sql.query("update fan_list set sort = $2 where id = $1 and sort <> $2", [baseListId(creatorId, def.key), index * 10]);
    }
  }
}

export async function listFanLists(sql: ReadSql, creatorId: string): Promise<FanListRow[]> {
  await ensureBaseLists(sql, creatorId);
  const rows = await sql.query<DbRow>(`${SELECT} where creator_id = $1 order by sort, created_at, name`, [creatorId]);
  return rows.map(rowOf);
}

export async function getFanList(sql: ReadSql, creatorId: string, listId: string): Promise<FanListRow | null> {
  const rows = await sql.query<DbRow>(`${SELECT} where id = $1 and creator_id = $2`, [listId, creatorId]);
  return rows[0] ? rowOf(rows[0]) : null;
}

function cleanName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  if (!name) throw new CriteriaError("Ponle un nombre a la lista.");
  return name;
}

/** Crea o edita una lista propia. Hace falta al menos un criterio. */
export async function saveCustomList(
  sql: ReadSql,
  creatorId: string,
  input: { id?: string | null; name: unknown; criteria: unknown },
  userId: string,
): Promise<FanListRow> {
  const name = cleanName(input.name);
  const criteria = parseCriteria(input.criteria);
  if (!hasAnyCriterion(criteria)) throw new CriteriaError("Pon al menos un criterio.");
  if (input.id) {
    const done = await sql.query<DbRow>(
      `update fan_list set name = $3, criteria = $4::jsonb, updated_by = $5, updated_at = now(), fan_count = null, no_data_count = null, refreshed_at = null
       where id = $1 and creator_id = $2 and kind = 'custom'
       returning id, creator_id, kind, base_key, name, criteria, fan_count, no_data_count, refreshed_at`,
      [input.id, creatorId, name, JSON.stringify(criteria), userId],
    );
    if (!done[0]) throw new CriteriaError("Esa lista ya no existe o es una lista base.");
    return rowOf(done[0]);
  }
  const count = await sql.query<{ n: number | string }>("select count(*) as n from fan_list where creator_id = $1 and kind = 'custom'", [creatorId]);
  if (Number(count[0]?.n ?? 0) >= MAX_CUSTOM_LISTS) throw new CriteriaError(`Como mucho ${MAX_CUSTOM_LISTS} listas propias por creadora.`);
  const id = `fl-${randomUUID()}`;
  const rows = await sql.query<DbRow>(
    `insert into fan_list (id, creator_id, kind, name, criteria, sort, created_by, updated_by)
     values ($1, $2, 'custom', $3, $4::jsonb, 1000, $5, $5)
     returning id, creator_id, kind, base_key, name, criteria, fan_count, no_data_count, refreshed_at`,
    [id, creatorId, name, JSON.stringify(criteria), userId],
  );
  return rowOf(rows[0]!);
}

/** Edita los umbrales (cifras y días) de una lista base. Lo demás de su regla no se toca. */
export async function saveBaseCriteria(sql: ReadSql, creatorId: string, listId: string, raw: unknown, userId: string): Promise<FanListRow> {
  const current = await getFanList(sql, creatorId, listId);
  if (!current || current.kind !== "base" || !current.baseKey) throw new CriteriaError("Esa lista base no existe.");
  const def = baseDef(current.baseKey)!;
  const fields = editableFields(current.baseKey);
  if (fields.length === 0) throw new CriteriaError("Esta lista base no tiene cifras que editar.");
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const merged: Record<string, unknown> = { ...def.criteria };
  for (const field of fields) {
    if (source[field] !== undefined && source[field] !== null && source[field] !== "") merged[field] = source[field];
  }
  const criteria = parseCriteria(merged);
  return writeBase(sql, creatorId, listId, criteria, userId);
}

export async function resetBaseCriteria(sql: ReadSql, creatorId: string, listId: string, userId: string): Promise<FanListRow> {
  const current = await getFanList(sql, creatorId, listId);
  if (!current || current.kind !== "base" || !current.baseKey) throw new CriteriaError("Esa lista base no existe.");
  return writeBase(sql, creatorId, listId, baseDef(current.baseKey)!.criteria, userId);
}

async function writeBase(sql: ReadSql, creatorId: string, listId: string, criteria: ListCriteria, userId: string): Promise<FanListRow> {
  const rows = await sql.query<DbRow>(
    `update fan_list set criteria = $3::jsonb, updated_by = $4, updated_at = now(), fan_count = null, no_data_count = null, refreshed_at = null
     where id = $1 and creator_id = $2 and kind = 'base'
     returning id, creator_id, kind, base_key, name, criteria, fan_count, no_data_count, refreshed_at`,
    [listId, creatorId, JSON.stringify(criteria), userId],
  );
  return rowOf(rows[0]!);
}

/** Solo se borran las listas propias; las base no se pueden borrar. */
export async function deleteCustomList(sql: ReadSql, creatorId: string, listId: string): Promise<boolean> {
  const rows = await sql.query<{ id: string }>("delete from fan_list where id = $1 and creator_id = $2 and kind = 'custom' returning id", [listId, creatorId]);
  return rows.length > 0;
}

/**
 * Recalcula las listas de una creadora (o solo `only`) con los fans que el CRM ya tiene y guarda quién está en cada una.
 * Un fan puede estar en varias listas. Se llama a diario desde el corte, al pulsar «Actualizar» y al editar una lista.
 */
export async function refreshFanLists(sql: ReadSql, creatorId: string, now: Date = new Date(), only?: string): Promise<FanListRow[]> {
  const lists = await listFanLists(sql, creatorId);
  const targets = only ? lists.filter((list) => list.id === only) : lists;
  if (targets.length === 0) return lists;
  const [fans, paymentsSinceMs, syncedLists] = await Promise.all([loadSmartFans(sql, creatorId), loadPaymentsSince(sql, creatorId), loadSyncedLists(sql, creatorId)]);
  const stamp = now.toISOString();
  for (const list of targets) {
    const result = fansInCriteria(fans, list.criteria, { now, paymentsSinceMs, syncedLists });
    const keys = result.fans.map((fan) => fan.fanKey);
    if (keys.length) {
      await sql.query(
        "insert into fan_list_member (list_id, fan_key) select $1, key from unnest($2::text[]) as key on conflict do nothing",
        [list.id, keys],
      );
    }
    await sql.query("delete from fan_list_member where list_id = $1 and not (fan_key = any($2::text[]))", [list.id, keys]);
    await sql.query("update fan_list set fan_count = $2, no_data_count = $3, refreshed_at = $4 where id = $1", [list.id, keys.length, result.sinDatos, stamp]);
  }
  return listFanLists(sql, creatorId);
}

/** Las listas se consideran viejas pasadas 8 horas (el hueco entre cortes): por si una creadora no se leyó en el corte. */
export const LIST_MAX_AGE_MS = 8 * 3_600_000;

/** Refresca solo si hace falta: listas sin cálculo todavía o calculadas hace más de 8 horas. */
export async function refreshIfStale(sql: ReadSql, creatorId: string, now: Date = new Date()): Promise<FanListRow[]> {
  const lists = await listFanLists(sql, creatorId);
  const stale = lists.some((list) => list.refreshedAt == null || now.getTime() - Date.parse(list.refreshedAt) > LIST_MAX_AGE_MS);
  return stale ? refreshFanLists(sql, creatorId, now) : lists;
}

export async function memberKeys(sql: ReadSql, listId: string): Promise<string[]> {
  const rows = await sql.query<{ fan_key: string }>("select fan_key from fan_list_member where list_id = $1", [listId]);
  return rows.map((row) => row.fan_key);
}

/** Criterios de las listas de la creadora por id, para usarlas como segmento en Masivos. */
export async function criteriaById(sql: ReadSql, creatorId: string): Promise<Map<string, ListCriteria>> {
  return new Map((await listFanLists(sql, creatorId)).map((list) => [list.id, list.criteria]));
}

export type OfListSync = { key: string; fans: number; complete: boolean; syncedAt: string | null; reason: string | null; declared: number | null };
export type DataGaps = {
  fans: number; noSpend: number; noSubscribed: number; noRenewal: number; noBreakdown: number; hasMovements: boolean;
  /** Lo que OnlyFans devolvió en cada lista y si la lectura llegó hasta el final. */
  ofLists: OfListSync[];
  active: number;
  expired: number;
};

/** Cuántos fans no tienen cada dato que usan las listas. Se enseña tal cual: no se inventa. */
export async function dataGaps(sql: ReadSql, creatorId: string): Promise<DataGaps> {
  const rows = await sql.query<{ fans: number | string; no_spend: number | string; no_sub: number | string; no_breakdown: number | string; active: number | string; expired: number | string }>(
    `select count(*) as fans,
            count(*) filter (where f.spent_cents is null) as no_spend,
            count(*) filter (where f.subscribed_at is null) as no_sub,
            count(*) filter (where coalesce(f.tips_cents, th.tips_cents) is null or coalesce(f.messages_cents, th.messages_cents) is null) as no_breakdown,
            count(*) filter (where f.status = 'active') as active,
            count(*) filter (where f.status = 'expired') as expired
     from of_fan_read f
     left join (
       select fan_key, max(tips_cents) as tips_cents, max(messages_cents) as messages_cents from of_chat_thread where creator_id = $1 and fan_key is not null group by fan_key
     ) th on th.fan_key = f.fan_key
     where f.creator_id = $1`,
    [creatorId],
  );
  const syncs = await sql.query<{ list_key: string; fans_count: number | string; complete: boolean | string; synced_at: Date | string | null; reason: string | null }>(
    "select list_key, fans_count, complete, synced_at, reason from of_list_sync where creator_id = $1 order by list_key",
    [creatorId],
  );
  const since = await loadPaymentsSince(sql, creatorId);
  const synced = await loadSyncedLists(sql, creatorId);
  const noRenew = synced.has("rebill_on") && synced.has("rebill_off")
    ? Number((await sql.query<{ n: number | string }>(
      `select count(*) as n from of_fan_read f where f.creator_id = $1 and f.status = 'active'
         and not exists (select 1 from of_list_member m where m.creator_id = f.creator_id and m.fan_key = f.fan_key and m.list_key in ('rebill_on','rebill_off'))`,
      [creatorId],
    ))[0]?.n ?? 0)
    : Number(rows[0]?.fans ?? 0);
  const r = rows[0];
  return {
    fans: Number(r?.fans ?? 0),
    noSpend: Number(r?.no_spend ?? 0),
    noSubscribed: Number(r?.no_sub ?? 0),
    noRenewal: noRenew,
    noBreakdown: Number(r?.no_breakdown ?? 0),
    hasMovements: since != null,
    active: Number(r?.active ?? 0),
    expired: Number(r?.expired ?? 0),
    ofLists: syncs.map((row) => ({
      key: row.list_key,
      fans: Number(row.fans_count),
      complete: row.complete === true || row.complete === "t" || row.complete === "true",
      syncedAt: row.synced_at == null ? null : (row.synced_at instanceof Date ? row.synced_at : new Date(row.synced_at)).toISOString(),
      reason: row.reason,
      declared: declaredTotalOf(row.reason),
    })),
  };
}
