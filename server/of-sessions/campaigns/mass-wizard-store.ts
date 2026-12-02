/**
 * Guardado, seguimiento y resultados del masivo (of_campaign_draft + of_mass_recipient, migración 0082).
 * Es el único modelo de datos de masivos: el asistente guarda aquí y la pantalla lee de aquí.
 * Solo base de datos: no abre red ni toca OnlyFans. Las filas «enviado» solo las escribe el motor
 * (runMassBatch), que hoy no sale porque la compuerta y el transporte están cerrados.
 */
import { withSqlTransaction, type ReadSql } from "../sync/store.ts";
import { normalizeWizard, type MassKind, type MassRow, type MassRowStatus, type MassWizard, type RecipientState, type RunState } from "../../../src/lib/mass/wizard.ts";
import { sentToLabel, triggerLabel, type MassReportRow, type ReportMessage } from "../../../src/lib/mass/report.ts";
import { listAutoMessages } from "./auto-message-store.ts";

export type WizardDraftInsert = {
  id: string;
  creatorId: string;
  wizard: MassWizard;
  recipients: ReadonlyArray<{ fanKey: string; priceCents: number | null }>;
  createdBy: { id: string; name: string | null };
  scheduledAt: string | null;
};

export async function saveWizardDraft(sql: ReadSql, input: WizardDraftInsert): Promise<void> {
  const w = input.wizard;
  const first = w.messages[0];
  const groups = w.audience.all ? "todos" : w.audience.include.join(",");
  const media = [...new Set(w.messages.flatMap((piece) => piece.vaultIds))].slice(0, 60);
  await withSqlTransaction(sql, async (tx) => {
    await tx.query(
      `insert into of_campaign_draft (
         id, creator_id, name, segment, body, price_cents, vault_ids, scheduled_at, recipient_count, status,
         audience_mode, groups, only_active, prices_json, wizard_json, priority, run_state, created_by_id, created_by_name
       ) values ($1, $2, $3, 'grupos', $4, null, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'listo', $15, $16)`,
      [
        input.id, input.creatorId, w.name.trim().slice(0, 80), (first?.body ?? "").trim().slice(0, 2000), media.join(","),
        input.scheduledAt, input.recipients.length, input.scheduledAt ? "scheduled" : "draft",
        w.kind === "prioritario" && w.audience.online === "solo-online" ? "online" : "general", groups, w.kind === "prioritario" && w.audience.onlyActive,
        JSON.stringify(first?.prices ?? {}), JSON.stringify(w), w.kind === "prioritario", input.createdBy.id, input.createdBy.name,
      ],
    );
    if (input.recipients.length) {
      await tx.query(
        `insert into of_mass_recipient (draft_id, creator_id, fan_key, price_cents)
         select $1, $2, r.fan_key, r.price_cents from jsonb_to_recordset($3::jsonb) as r(fan_key text, price_cents integer)
         on conflict (draft_id, fan_key) do nothing`,
        [input.id, input.creatorId, JSON.stringify(input.recipients.map((item) => ({ fan_key: item.fanKey, price_cents: item.priceCents })))],
      );
    }
  });
}

type DraftRow = {
  id: string;
  creator_id: string;
  name: string;
  body: string;
  vault_ids: string;
  scheduled_at: Date | string | null;
  created_at: Date | string;
  status: string;
  prices_json: string | null;
  priority: boolean | null;
  wizard_json: string | null;
  run_state: string | null;
  created_by_name: string | null;
  canceled_at: Date | string | null;
  canceled_by_name: string | null;
  recipient_count: number | string;
  pendientes: number | string | null;
  enviados: number | string | null;
  last_sent: Date | string | null;
};

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function priceBounds(raw: string | null): { min: number | null; max: number | null } {
  if (!raw) return { min: null, max: null };
  try {
    const values = Object.values(JSON.parse(raw) as Record<string, unknown>).filter((value): value is number => typeof value === "number");
    return values.length ? { min: Math.min(...values), max: Math.max(...values) } : { min: null, max: null };
  } catch {
    return { min: null, max: null };
  }
}

/** Tipo y número de mensajes guardados en wizard_json. Una fila antigua sin asistente cuenta como general de un mensaje. */
function wizardMeta(raw: string | null, priority: boolean): { kind: MassKind; messages: number } {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { kind?: unknown; messages?: unknown };
      const kind: MassKind = parsed.kind === "prioritario" ? "prioritario" : "general";
      return { kind, messages: Array.isArray(parsed.messages) ? parsed.messages.length : 1 };
    } catch {
      // Se trata como fila antigua.
    }
  }
  return { kind: priority ? "prioritario" : "general", messages: 1 };
}

/** Estado de la fila: cancelado y pausado mandan; luego lo que dicen los destinatarios; si no, borrador o programado. */
export function rowStatus(input: { status: string; runState: string | null; pendientes: number; enviados: number }): MassRowStatus {
  if (input.runState === "cancelado") return "cancelado";
  if (input.runState === "pausado") return "pausado";
  if (input.enviados > 0 && input.pendientes > 0) return "enviando";
  if (input.enviados > 0 && input.pendientes === 0) return "enviado";
  return input.status === "scheduled" ? "programado" : "borrador";
}

/** Masivos de la lista. creatorIds null: todas las creadoras (dueña). */
export async function listMassRows(sql: ReadSql, creatorIds: readonly string[] | null): Promise<MassRow[]> {
  const rows = await sql.query<DraftRow>(
    `select d.id, d.creator_id, d.name, d.body, d.vault_ids, d.scheduled_at, d.created_at, d.status, d.prices_json,
            d.priority, d.wizard_json, d.run_state, d.created_by_name, d.canceled_at, d.canceled_by_name, d.recipient_count,
            r.pendientes, r.enviados, r.last_sent
     from of_campaign_draft d
     left join (
       select draft_id,
              count(*) filter (where state = 'pendiente') as pendientes,
              count(*) filter (where state = 'enviado') as enviados,
              max(sent_at) as last_sent
       from of_mass_recipient group by draft_id
     ) r on r.draft_id = d.id
     where ($1::text[] is null or d.creator_id = any($1::text[]))
     order by d.created_at desc
     limit 500`,
    [creatorIds ? [...creatorIds] : null],
  );
  return rows.map((row) => {
    const prices = priceBounds(row.prices_json);
    const pendientes = Number(row.pendientes ?? 0);
    const enviados = Number(row.enviados ?? 0);
    const meta = wizardMeta(row.wizard_json, row.priority === true);
    return {
      id: row.id,
      creatorId: row.creator_id,
      name: row.name,
      body: row.body,
      sendAt: iso(row.last_sent) ?? iso(row.scheduled_at),
      createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
      senderName: row.created_by_name,
      attachments: row.vault_ids ? row.vault_ids.split(",").filter(Boolean).length : 0,
      minPriceCents: prices.min,
      maxPriceCents: prices.max,
      status: rowStatus({ status: row.status, runState: row.run_state, pendientes, enviados }),
      kind: meta.kind,
      priority: meta.kind === "prioritario",
      recipients: Number(row.recipient_count),
      messages: meta.messages,
    };
  });
}

export type TrackingRow = { fanKey: string; state: RecipientState; sentAt: string | null; lastError: string | null; priceCents: number | null };

export async function readDraftMeta(sql: ReadSql, id: string): Promise<{ creatorId: string; runState: RunState } | null> {
  const rows = await sql.query<{ creator_id: string; run_state: string | null }>("select creator_id, run_state from of_campaign_draft where id = $1", [id]);
  const row = rows[0];
  if (!row) return null;
  const runState: RunState = row.run_state === "pausado" ? "pausado" : row.run_state === "cancelado" ? "cancelado" : "listo";
  return { creatorId: row.creator_id, runState };
}

export async function loadRecipients(sql: ReadSql, id: string): Promise<TrackingRow[]> {
  const rows = await sql.query<{ fan_key: string; state: string; sent_at: Date | string | null; last_error: string | null; price_cents: number | string | null }>(
    "select fan_key, state, sent_at, last_error, price_cents from of_mass_recipient where draft_id = $1 order by fan_key",
    [id],
  );
  return rows.map((row) => ({
    fanKey: row.fan_key,
    state: (["pendiente", "enviado", "fallido", "omitido"] as const).find((state) => state === row.state) ?? "pendiente",
    sentAt: iso(row.sent_at),
    lastError: row.last_error,
    priceCents: row.price_cents == null ? null : Number(row.price_cents),
  }));
}

export async function setRunState(sql: ReadSql, id: string, state: RunState): Promise<void> {
  await sql.query("update of_campaign_draft set run_state = $2 where id = $1", [id, state]);
}

/** Lo escribe el motor tras cada intento. «enviado» guarda la hora; «fallido» suma un intento. */
export async function recordRecipient(sql: ReadSql, id: string, fanKey: string, state: RecipientState, error: string | null): Promise<void> {
  await sql.query(
    `update of_mass_recipient
     set state = $3, attempt = attempt + 1, sent_at = case when $3 = 'enviado' then now() else sent_at end, last_error = $4
     where draft_id = $1 and fan_key = $2`,
    [id, fanKey, state, error],
  );
}

/** Masivos que ya recibió cada fan según el CRM (filas «enviado»). Lo enviado desde OnlyFans no está aquí. */
export async function loadMassHistory(sql: ReadSql, creatorId: string, sinceHours: number): Promise<Map<string, number[]>> {
  const rows = await sql.query<{ fan_key: string; sent_at: Date | string }>(
    `select fan_key, sent_at from of_mass_recipient
     where creator_id = $1 and state = 'enviado' and sent_at is not null and sent_at > now() - ($2::int * interval '1 hour')`,
    [creatorId, Math.max(1, Math.min(168, Math.floor(sinceHours)))],
  );
  const out = new Map<string, number[]>();
  for (const row of rows) {
    const at = Date.parse(iso(row.sent_at) ?? "");
    if (Number.isFinite(at)) out.set(row.fan_key, [...(out.get(row.fan_key) ?? []), at]);
  }
  return out;
}

/** Automáticos que recibió cada fan (of_auto_send). Hoy no hay motor de automáticos: nadie escribe esa tabla y sale vacío. */
export async function loadAutoHistory(sql: ReadSql, creatorId: string, sinceHours: number): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  if (sinceHours <= 0) return out;
  const rows = await sql.query<{ fan_key: string; sent_at: Date | string }>(
    `select fan_key, sent_at from of_auto_send
     where creator_id = $1 and sent_at > now() - ($2::int * interval '1 hour')`,
    [creatorId, Math.max(1, Math.min(168, Math.floor(sinceHours)))],
  );
  for (const row of rows) {
    const at = Date.parse(iso(row.sent_at) ?? "");
    if (Number.isFinite(at)) out.set(row.fan_key, [...(out.get(row.fan_key) ?? []), at]);
  }
  return out;
}

/**
 * Quién compró ya alguno de esos medios según el CRM (of_vault_fan_send.purchased = true).
 * `purchased` null no cuenta como compra. Lo comprado fuera de lo que registra el CRM no aparece.
 */
export async function loadBoughtItems(sql: ReadSql, creatorId: string, itemKeys: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!itemKeys.length) return out;
  const rows = await sql.query<{ fan_key: string; item_key: string }>(
    `select distinct fan_key, item_key from of_vault_fan_send
     where creator_id = $1 and purchased = true and item_key = any($2::text[])`,
    [creatorId, [...itemKeys]],
  );
  for (const row of rows) {
    const set = out.get(row.fan_key) ?? new Set<string>();
    set.add(row.item_key);
    out.set(row.fan_key, set);
  }
  return out;
}


/** Resultados de un masivo. Vistos, comprados e ingresos: OnlyFans no los ata hoy a un masivo del CRM, así que van null («Sin datos»). */
export type MassResults = {
  enviados: number;
  pendientes: number;
  fallidos: number;
  omitidos: number;
  vistos: number | null;
  comprados: number | null;
  ingresosCents: number | null;
};

export async function loadMassResults(sql: ReadSql, id: string): Promise<MassResults> {
  const rows = await sql.query<{ state: string; n: number | string }>(
    "select state, count(*) as n from of_mass_recipient where draft_id = $1 group by state",
    [id],
  );
  const count = (state: string) => Number(rows.find((row) => row.state === state)?.n ?? 0);
  return {
    enviados: count("enviado"),
    pendientes: count("pendiente"),
    fallidos: count("fallido"),
    omitidos: count("omitido"),
    vistos: null,
    comprados: null,
    ingresosCents: null,
  };
}

export async function loadWizardDraft(sql: ReadSql, id: string): Promise<{ creatorId: string; wizard: MassWizard } | null> {
  const rows = await sql.query<{ creator_id: string; wizard_json: string | null; priority: boolean | null }>(
    "select creator_id, wizard_json, priority from of_campaign_draft where id = $1",
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return { creatorId: row.creator_id, wizard: normalizeWizard(row.wizard_json ? safeJson(row.wizard_json) : { kind: row.priority ? "prioritario" : "general" }) };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function reportMessages(wizard: MassWizard): ReportMessage[] {
  return wizard.messages.map((piece) => ({
    body: piece.body,
    attachments: piece.vaultIds.length,
    delayMinutes: piece.delayMinutes,
  }));
}

/** Cancela la cola del CRM: run_state cancelado y los pendientes pasan a omitido. No toca las filas ya enviadas. */
export async function cancelMassDraft(
  sql: ReadSql,
  id: string,
  by: { id: string; name: string | null },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const meta = await readDraftMeta(sql, id);
  if (!meta) return { ok: false, reason: "Ese masivo no existe." };
  if (meta.runState === "cancelado") return { ok: false, reason: "Ya está cancelado." };
  const rows = await loadRecipients(sql, id);
  const draft = await sql.query<{ status: string }>("select status from of_campaign_draft where id = $1", [id]);
  const status = rowStatus({
    status: draft[0]?.status ?? "draft",
    runState: meta.runState,
    pendientes: rows.filter((row) => row.state === "pendiente").length,
    enviados: rows.filter((row) => row.state === "enviado").length,
  });
  if (status === "enviado") return { ok: false, reason: "Ya está enviado. No se deshace en OnlyFans." };
  if (status !== "borrador" && status !== "programado" && status !== "enviando" && status !== "pausado") {
    return { ok: false, reason: "Este masivo no se puede cancelar." };
  }
  await withSqlTransaction(sql, async (tx) => {
    await tx.query(
      "update of_campaign_draft set run_state = 'cancelado', canceled_at = now(), canceled_by_id = $2, canceled_by_name = $3 where id = $1",
      [id, by.id, by.name],
    );
    await tx.query(
      "update of_mass_recipient set state = 'omitido', last_error = 'Cancelado' where draft_id = $1 and state = 'pendiente'",
      [id],
    );
  });
  return { ok: true };
}

type ReportDraft = DraftRow;

export async function listMassReportRows(sql: ReadSql, creatorIds: readonly string[] | null): Promise<MassReportRow[]> {
  const drafts = await sql.query<ReportDraft>(
    `select d.id, d.creator_id, d.name, d.body, d.vault_ids, d.scheduled_at, d.created_at, d.status, d.prices_json,
            d.priority, d.wizard_json, d.run_state, d.created_by_name, d.canceled_at, d.canceled_by_name, d.recipient_count,
            r.pendientes, r.enviados, r.last_sent
     from of_campaign_draft d
     left join (
       select draft_id,
              count(*) filter (where state = 'pendiente') as pendientes,
              count(*) filter (where state = 'enviado') as enviados,
              max(sent_at) as last_sent
       from of_mass_recipient group by draft_id
     ) r on r.draft_id = d.id
     where ($1::text[] is null or d.creator_id = any($1::text[]))
     order by d.created_at desc
     limit 500`,
    [creatorIds ? [...creatorIds] : null],
  );
  const masses: MassReportRow[] = drafts.map((row) => {
    const prices = priceBounds(row.prices_json);
    const pendientes = Number(row.pendientes ?? 0);
    const enviados = Number(row.enviados ?? 0);
    const meta = wizardMeta(row.wizard_json, row.priority === true);
    const wizard = normalizeWizard(row.wizard_json ? safeJson(row.wizard_json) : { kind: meta.kind });
    const messages = reportMessages(wizard);
    return {
      id: row.id,
      source: "masivo",
      kind: meta.kind,
      creatorId: row.creator_id,
      name: row.name,
      body: row.body,
      messages,
      sendAt: iso(row.last_sent) ?? iso(row.scheduled_at),
      createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
      startsAt: wizard.schedule.mode === "fecha" ? wizard.schedule.at : iso(row.scheduled_at),
      endsAt: null,
      senderName: row.created_by_name,
      attachments: messages.reduce((sum, item) => sum + item.attachments, 0) || (row.vault_ids ? row.vault_ids.split(",").filter(Boolean).length : 0),
      status: rowStatus({ status: row.status, runState: row.run_state, pendientes, enviados }),
      trigger: null,
      triggerId: null,
      minPriceCents: prices.min,
      maxPriceCents: prices.max,
      enviados,
      vistos: null,
      comprados: null,
      ingresosCents: null,
      sentTo: sentToLabel(wizard.audience),
      recipients: Number(row.recipient_count),
      canceledBy: row.canceled_by_name,
      canceledAt: iso(row.canceled_at),
    };
  });
  const autos = await listAutoMessages(sql, creatorIds);
  const autoRows: MassReportRow[] = autos.map((row) => {
    const messages = row.messages.map((piece) => ({ body: piece.body, attachments: piece.vaultIds.length, delayMinutes: piece.delayMinutes }));
    const prices = row.messages.flatMap((piece) => Object.values(piece.prices).filter((value): value is number => typeof value === "number"));
    return {
      id: row.id,
      source: "automatico",
      kind: "automatico",
      creatorId: row.creatorId,
      name: row.name,
      body: row.messages[0]?.body ?? "",
      messages,
      sendAt: null,
      createdAt: row.updatedAt,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      senderName: row.createdByName,
      attachments: messages.reduce((sum, item) => sum + item.attachments, 0),
      status: "guardado",
      trigger: triggerLabel(row.trigger),
      triggerId: row.trigger,
      minPriceCents: prices.length ? Math.min(...prices) : null,
      maxPriceCents: prices.length ? Math.max(...prices) : null,
      enviados: 0,
      vistos: null,
      comprados: null,
      ingresosCents: null,
      sentTo: triggerLabel(row.trigger) ?? "Automático",
      recipients: 0,
      canceledBy: null,
      canceledAt: null,
    };
  });
  return [...masses, ...autoRows];
}

