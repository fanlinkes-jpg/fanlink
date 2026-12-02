/**
 * Plantillas de mensajes automáticos (of_auto_message, migración 0082). Solo base de datos.
 * Guardar no activa nada: no hay motor de automáticos en esta fase.
 */
import type { ReadSql } from "../sync/store.ts";
import { normalizeAuto, type AutoMessage } from "../../../src/lib/mass/auto.ts";

export type AutoRow = AutoMessage & { id: string; createdByName: string | null; updatedAt: string };

type Row = {
  id: string;
  creator_id: string;
  trigger: string;
  name: string;
  frequency: string;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  config_json: string;
  created_by_name: string | null;
  updated_at: Date | string;
};

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** Crea o actualiza. Un id de otra creadora no se pisa: la condición del update exige la misma creadora. */
export async function saveAutoMessage(sql: ReadSql, auto: AutoMessage & { id: string }, createdBy: { id: string; name: string | null }): Promise<void> {
  const config = JSON.stringify({ daysBefore: auto.daysBefore, messages: auto.messages, unsend: auto.unsend, stopOnReply: auto.stopOnReply });
  await sql.query(
    `insert into of_auto_message (id, creator_id, trigger, name, frequency, starts_at, ends_at, config_json, created_by_id, created_by_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (id) do update set
       trigger = excluded.trigger, name = excluded.name, frequency = excluded.frequency,
       starts_at = excluded.starts_at, ends_at = excluded.ends_at, config_json = excluded.config_json, updated_at = now()
     where of_auto_message.creator_id = excluded.creator_id`,
    [auto.id, auto.creatorId, auto.trigger, auto.name.trim().slice(0, 80), auto.frequency, auto.startsAt, auto.endsAt, config, createdBy.id, createdBy.name],
  );
}

export async function listAutoMessages(sql: ReadSql, creatorIds: readonly string[] | null): Promise<AutoRow[]> {
  const rows = await sql.query<Row>(
    `select id, creator_id, trigger, name, frequency, starts_at, ends_at, config_json, created_by_name, updated_at
     from of_auto_message
     where ($1::text[] is null or creator_id = any($1::text[]))
     order by updated_at desc
     limit 500`,
    [creatorIds ? [...creatorIds] : null],
  );
  return rows.map((row) => {
    let config: Record<string, unknown> = {};
    try {
      config = JSON.parse(row.config_json) as Record<string, unknown>;
    } catch {
      config = {};
    }
    const auto = normalizeAuto({ ...config, id: row.id, creatorId: row.creator_id, trigger: row.trigger, name: row.name, frequency: row.frequency, startsAt: iso(row.starts_at), endsAt: iso(row.ends_at) });
    return { ...auto, id: row.id, createdByName: row.created_by_name, updatedAt: iso(row.updated_at) ?? new Date(0).toISOString() };
  });
}

export async function readAutoCreator(sql: ReadSql, id: string): Promise<string | null> {
  const rows = await sql.query<{ creator_id: string }>("select creator_id from of_auto_message where id = $1", [id]);
  return rows[0]?.creator_id ?? null;
}

export async function deleteAutoMessage(sql: ReadSql, id: string): Promise<void> {
  await sql.query("delete from of_auto_message where id = $1", [id]);
}
