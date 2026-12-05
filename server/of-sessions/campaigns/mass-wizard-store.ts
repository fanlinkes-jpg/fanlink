/**
 * Guardado, seguimiento y resultados del masivo (of_campaign_draft + of_mass_recipient, migración 0082).
 * Es el único modelo de datos de masivos: el asistente guarda aquí y la pantalla lee de aquí.
 * Solo base de datos: no abre red ni toca OnlyFans. Las filas «enviado» solo las escribe el motor
 * (runMassBatch) al cerrar una reserva «enviando» (migración 0084), con la compuerta de masivos abierta.
 */
import { withSqlTransaction, type ReadSql } from "../sync/store.ts";
import { normalizeWizard, RECIPIENT_STATES, type MassKind, type MassRow, type MassRowStatus, type MassWizard, type RecipientState, type RunState } from "../../../src/lib/mass/wizard.ts";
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
  en_curso: number | string | null;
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

/**
 * Estado de la fila: cancelado y pausado mandan; luego lo que dicen los destinatarios; si no, borrador o programado.
 * `enCurso` son los fans en «enviando» o «comprobar»: el masivo ya empezó aunque aún no haya enviados confirmados.
 */
export function rowStatus(input: { status: string; runState: string | null; pendientes: number; enviados: number; enCurso?: number }): MassRowStatus {
  if (input.runState === "cancelado") return "cancelado";
  if (input.runState === "pausado") return "pausado";
  const started = input.enviados + (input.enCurso ?? 0);
  if (started > 0 && (input.pendientes > 0 || (input.enCurso ?? 0) > 0)) return "enviando";
  if (started > 0 && input.pendientes === 0) return "enviado";
  return input.status === "scheduled" ? "programado" : "borrador";
}

/** Masivos de la lista. creatorIds null: todas las creadoras (dueña). */
export async function listMassRows(sql: ReadSql, creatorIds: readonly string[] | null): Promise<MassRow[]> {
  const rows = await sql.query<DraftRow>(
    `select d.id, d.creator_id, d.name, d.body, d.vault_ids, d.scheduled_at, d.created_at, d.status, d.prices_json,
            d.priority, d.wizard_json, d.run_state, d.created_by_name, d.canceled_at, d.canceled_by_name, d.recipient_count,
            r.pendientes, r.enviados, r.en_curso, r.last_sent
     from of_campaign_draft d
     left join (
       select draft_id,
              count(*) filter (where state = 'pendiente') as pendientes,
              count(*) filter (where state = 'enviado') as enviados,
              count(*) filter (where state in ('enviando', 'comprobar')) as en_curso,
              max(sent_at) as last_sent
       from of_mass_recipient group by draft_id
     ) r on r.draft_id = d.id
     where ($1::text[] is null or d.creator_id = any($1::text[]))
       -- Solo masivos del asistente. Los borradores viejos de Campañas (sin wizard_json) no se envían
       -- y salían como «programado» con cientos de destinatarios.
       and d.wizard_json is not null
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
      status: rowStatus({ status: row.status, runState: row.run_state, pendientes, enviados, enCurso: Number(row.en_curso ?? 0) }),
      kind: meta.kind,
      priority: meta.kind === "prioritario",
      recipients: Number(row.recipient_count),
      messages: meta.messages,
    };
  });
}

export type TrackingRow = { fanKey: string; state: RecipientState; sentAt: string | null; lastError: string | null; priceCents: number | null };

/**
 * Id de la sesión de OnlyFans (`of_session_account.id`, un UUID). Es el identificador que
 * admite FANLINK_MASS_TEST_ACCOUNTS. No es el creator_id del CRM (por ejemplo ftzpx7r).
 * Sin fila, null: la compuerta queda cerrada.
 */
export async function sessionAccountId(sql: ReadSql, creatorId: string): Promise<string | null> {
  const rows = await sql.query<{ id: string }>("select id from of_session_account where creator_id = $1", [creatorId]);
  const id = rows[0]?.id?.trim() ?? "";
  return id || null;
}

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
    state: RECIPIENT_STATES.find((state) => state === row.state) ?? "comprobar",
    sentAt: iso(row.sent_at),
    lastError: row.last_error,
    priceCents: row.price_cents == null ? null : Number(row.price_cents),
  }));
}

export async function setRunState(sql: ReadSql, id: string, state: RunState): Promise<void> {
  await sql.query("update of_campaign_draft set run_state = $2 where id = $1", [id, state]);
}

/**
 * Cierra la reserva de un fan. Solo toca filas en «enviando»: si otro proceso ya la pasó a «comprobar»
 * (lanzamiento caído y recuperado), no la pisa. «enviado» guarda la hora y el id de OnlyFans.
 * Devuelve false si la fila ya no estaba en «enviando».
 */
export async function recordRecipient(
  sql: ReadSql,
  id: string,
  fanKey: string,
  state: RecipientState,
  error: string | null,
  messageId: string | null = null,
): Promise<boolean> {
  const rows = await sql.query<{ fan_key: string }>(
    `update of_mass_recipient
     set state = $3, sent_at = case when $3 = 'enviado' then now() else sent_at end, last_error = $4,
         message_id = coalesce($5, message_id), claimed_at = case when $3 = 'pendiente' then null else claimed_at end
     where draft_id = $1 and fan_key = $2 and state = 'enviando'
     returning fan_key`,
    [id, fanKey, state, error, messageId],
  );
  return rows.length > 0;
}

/** Fans de la cuenta ya tocados por un masivo (enviados, en curso o por comprobar), de cualquier borrador. */
export async function countMassTestUse(sql: ReadSql, creatorId: string): Promise<number> {
  const rows = await sql.query<{ total: number | string }>(
    "select count(*)::int as total from of_mass_recipient where creator_id = $1 and state in ('enviando', 'enviado', 'comprobar')",
    [creatorId],
  );
  return Number(rows[0]?.total ?? 0);
}

/** Minutos sin latido tras los que un candado se da por muerto (el proceso se cayó). */
export const LAUNCH_LOCK_STALE_MINUTES = 10;

/** Candado por borrador: un solo lanzamiento a la vez, aunque haya dos pestañas o dos procesos. */
export async function acquireLaunchLock(sql: ReadSql, id: string, lockId: string): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `update of_campaign_draft set launch_lock = $2, launch_lock_at = now()
     where id = $1 and (launch_lock is null or launch_lock_at is null or launch_lock_at < now() - ($3::int * interval '1 minute'))
     returning id`,
    [id, lockId, LAUNCH_LOCK_STALE_MINUTES],
  );
  return rows.length > 0;
}

export async function releaseLaunchLock(sql: ReadSql, id: string, lockId: string): Promise<void> {
  await sql.query("update of_campaign_draft set launch_lock = null, launch_lock_at = null where id = $1 and launch_lock = $2", [id, lockId]);
}

/** Minutos sin latido de claimed_at tras los que un envío en curso se da por caído, si el candado no sigue vivo. */
export const CLAIM_STALE_MINUTES = 2;

/**
 * Un fan en «enviando» cuya reserva ya no late (claimed_at de hace más de CLAIM_STALE_MINUTES, o sin hora)
 * pasa a «comprobar» y no se reenvía solo. Solo si este lanzamiento tiene el candado (lockId) o el candado
 * está libre o caducado: si otro lanzamiento lo sigue teniendo, no se toca (un «Probar sin enviar» no puede
 * dejar «Por comprobar» sin id mientras el hijo espera en la cola y luego hace el POST). También se llama
 * cuando no se va a enviar (barrera cerrada, masivo bloqueado o prueba en seco), para que salgan Salió/No salió
 * y deje de gastar el tope. Un fan reservado hace un momento no se toca.
 */
export async function recoverStuckRecipients(sql: ReadSql, id: string, lockId?: string | null): Promise<number> {
  const rows = await sql.query<{ fan_key: string }>(
    `update of_mass_recipient r
     set state = 'comprobar', last_error = 'Hay que comprobar si salió'
     from of_campaign_draft d
     where r.draft_id = d.id and d.id = $1 and r.state = 'enviando'
       and (r.claimed_at is null or r.claimed_at < now() - ($2::int * interval '1 minute'))
       and (
         d.launch_lock is null
         or d.launch_lock_at is null
         or d.launch_lock_at < now() - ($3::int * interval '1 minute')
         or ($4::text is not null and d.launch_lock = $4)
       )
     returning r.fan_key`,
    [id, CLAIM_STALE_MINUTES, LAUNCH_LOCK_STALE_MINUTES, lockId ?? null],
  );
  return rows.length;
}

/** Renueva el candado del borrador y el claimed_at de los «enviando» de este lote (también en las esperas). */
export async function touchLaunchLock(sql: ReadSql, id: string, lockId: string): Promise<boolean> {
  return withSqlTransaction(sql, async (tx) => {
    const rows = await tx.query<{ id: string }>(
      "update of_campaign_draft set launch_lock_at = now() where id = $1 and launch_lock = $2 returning id",
      [id, lockId],
    );
    if (!rows.length) return false;
    await tx.query("update of_mass_recipient set claimed_at = now() where draft_id = $1 and state = 'enviando'", [id]);
    return true;
  });
}

/** Si el candado sigue vivo, hasta cuándo (launch_lock_at + 10 min). Para el aviso de la pantalla. */
export async function readLaunchLock(sql: ReadSql, id: string): Promise<{ locked: boolean; until: string | null }> {
  const rows = await sql.query<{ launch_lock: string | null; launch_lock_at: Date | string | null }>(
    "select launch_lock, launch_lock_at from of_campaign_draft where id = $1",
    [id],
  );
  const row = rows[0];
  if (!row?.launch_lock || !row.launch_lock_at) return { locked: false, until: null };
  const at = row.launch_lock_at instanceof Date ? row.launch_lock_at : new Date(row.launch_lock_at);
  if (!Number.isFinite(at.getTime())) return { locked: false, until: null };
  const until = new Date(at.getTime() + LAUNCH_LOCK_STALE_MINUTES * 60_000);
  if (until.getTime() <= Date.now()) return { locked: false, until: null };
  return { locked: true, until: until.toISOString() };
}

/**
 * «Salió» / «No salió» en un fan «comprobar». Solo cierra esa reserva a mano.
 * «No salió» pasa a fallido y deja de contar en el tope de la prueba.
 */
export async function resolveCheckRecipient(
  sql: ReadSql,
  input: { draftId: string; fanKey: string; action: "salio" | "no-salio" },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (input.action !== "salio" && input.action !== "no-salio") return { ok: false, reason: "Acción no válida." };
  const state = input.action === "salio" ? "enviado" : "fallido";
  const error = input.action === "salio" ? null : "No salió (comprobado a mano)";
  const rows = await sql.query<{ fan_key: string }>(
    `update of_mass_recipient
     set state = $3, sent_at = case when $3 = 'enviado' then coalesce(sent_at, now()) else sent_at end, last_error = $4
     where draft_id = $1 and fan_key = $2 and state = 'comprobar'
     returning fan_key`,
    [input.draftId, input.fanKey, state, error],
  );
  if (!rows.length) return { ok: false, reason: "Ese destinatario no está por comprobar." };
  return { ok: true };
}

/** El código sigue vivo (misma persona, no caducado) pero no se gasta. Para «Probar sin enviar». */
export async function checkLaunchConfirm(sql: ReadSql, id: string, userId: string, tokenHash: string): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `select id from of_campaign_draft
     where id = $1 and launch_confirm_hash = $3 and launch_confirm_user = $2 and launch_confirm_until > now()`,
    [id, userId, tokenHash],
  );
  return rows.length > 0;
}

/**
 * Reserva un fan antes del POST: UPDATE ... SET state = 'enviando' WHERE state = 'pendiente' RETURNING.
 * Dentro de la misma transacción: renueva el candado del borrador (si ya no es nuestro, «ocupado») y, con tope de
 * prueba, cuenta lo ya tocado en la cuenta bajo un candado de cuenta, para que dos masivos a la vez no se lo salten.
 */
export async function claimRecipient(
  sql: ReadSql,
  input: { draftId: string; creatorId: string; fanKey: string; lockId: string; maxFans: number | null },
): Promise<"ok" | "ocupado" | "tope"> {
  return withSqlTransaction(sql, async (tx) => {
    const mine = await tx.query<{ id: string }>(
      "update of_campaign_draft set launch_lock_at = now() where id = $1 and launch_lock = $2 returning id",
      [input.draftId, input.lockId],
    );
    if (!mine.length) return "ocupado";
    if (input.maxFans != null) {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`fanlink-masivo:${input.creatorId}`]);
      if ((await countMassTestUse(tx, input.creatorId)) >= input.maxFans) return "tope";
    }
    const rows = await tx.query<{ fan_key: string }>(
      `update of_mass_recipient set state = 'enviando', claimed_at = now(), attempt = attempt + 1, last_error = null
       where draft_id = $1 and fan_key = $2 and state = 'pendiente'
       returning fan_key`,
      [input.draftId, input.fanKey],
    );
    return rows.length ? "ok" : "ocupado";
  });
}

/** Segundos que vale el código de confirmación del lanzamiento. */
export const LAUNCH_CONFIRM_SECONDS = 120;

/** Paso 1 de la confirmación: guarda el hash del código, quién lo pidió y hasta cuándo vale. */
export async function openLaunchConfirm(sql: ReadSql, id: string, userId: string, tokenHash: string): Promise<string> {
  const rows = await sql.query<{ until: Date | string }>(
    `update of_campaign_draft
     set launch_confirm_hash = $3, launch_confirm_user = $2, launch_confirm_until = now() + ($4::int * interval '1 second')
     where id = $1 returning launch_confirm_until as until`,
    [id, userId, tokenHash, LAUNCH_CONFIRM_SECONDS],
  );
  return iso(rows[0]?.until ?? null) ?? new Date(Date.now() + LAUNCH_CONFIRM_SECONDS * 1000).toISOString();
}

/** Paso 2: el código vale una sola vez, para la misma persona y dentro de los 2 minutos. */
export async function takeLaunchConfirm(sql: ReadSql, id: string, userId: string, tokenHash: string): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `update of_campaign_draft set launch_confirm_hash = null, launch_confirm_user = null, launch_confirm_until = null
     where id = $1 and launch_confirm_hash = $3 and launch_confirm_user = $2 and launch_confirm_until > now()
     returning id`,
    [id, userId, tokenHash],
  );
  return rows.length > 0;
}

/**
 * Masivos que ya tocó cada fan según el CRM: «enviado», «enviando» o «comprobar».
 * Así un «Duplicar» o un masivo nuevo no vuelve a elegir a quien ya está en curso o hay que mirar en OnlyFans.
 * Lo enviado fuera del CRM no está aquí. La hora es sent_at o, si aún no hay, claimed_at.
 */
export async function loadMassHistory(sql: ReadSql, creatorId: string, sinceHours: number): Promise<Map<string, number[]>> {
  const rows = await sql.query<{ fan_key: string; sent_at: Date | string }>(
    `select fan_key, coalesce(sent_at, claimed_at, now()) as sent_at from of_mass_recipient
     where creator_id = $1 and state in ('enviado', 'enviando', 'comprobar')
       and coalesce(sent_at, claimed_at, now()) > now() - ($2::int * interval '1 hour')`,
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
    enCurso: rows.filter((row) => row.state === "enviando" || row.state === "comprobar").length,
  });
  if (status === "enviado") return { ok: false, reason: "Ya está enviado. Para retirarlo en OnlyFans, usa «Anular envío»." };
  if (status !== "borrador" && status !== "programado" && status !== "enviando" && status !== "pausado") {
    return { ok: false, reason: "Este masivo no se puede cancelar." };
  }
  await stopMassQueue(sql, id, by);
  return { ok: true };
}

/**
 * Para la cola del CRM: run_state cancelado y los pendientes pasan a omitido. Lo usan «Cancelar» y «Anular envío».
 * Un lote en marcha lo ve en currentState() y no reserva más fans; los pendientes ya no se pueden reservar.
 */
export async function stopMassQueue(sql: ReadSql, id: string, by: { id: string; name: string | null }): Promise<void> {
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
}

/** Si la base ya tiene una columna de of_mass_recipient (migración 0085 aún sin aplicar en algún entorno). */
export async function recipientHasColumn(sql: ReadSql, column: string): Promise<boolean> {
  const rows = await sql.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_name = 'of_mass_recipient' and column_name = $1",
    [column],
  );
  return rows.length > 0;
}

type ReportDraft = DraftRow;

export async function listMassReportRows(sql: ReadSql, creatorIds: readonly string[] | null): Promise<MassReportRow[]> {
  // «Anular envío» (migración 0085): fans enviados con id de OnlyFans y aún sin anular, y los ya anulados.
  const unsendCols = await recipientHasColumn(sql, "unsent_at");
  const unsendCounts = unsendCols
    ? `count(*) filter (where state = 'enviado' and message_id is not null and unsent_at is null) as anulables,
              count(*) filter (where unsent_at is not null) as anulados,`
    : `count(*) filter (where state = 'enviado' and message_id is not null) as anulables,
              0 as anulados,`;
  const drafts = await sql.query<ReportDraft & { anulables: number | string | null; anulados: number | string | null }>(
    `select d.id, d.creator_id, d.name, d.body, d.vault_ids, d.scheduled_at, d.created_at, d.status, d.prices_json,
            d.priority, d.wizard_json, d.run_state, d.created_by_name, d.canceled_at, d.canceled_by_name, d.recipient_count,
            r.pendientes, r.enviados, r.en_curso, r.last_sent, r.anulables, r.anulados
     from of_campaign_draft d
     left join (
       select draft_id,
              count(*) filter (where state = 'pendiente') as pendientes,
              count(*) filter (where state = 'enviado') as enviados,
              count(*) filter (where state in ('enviando', 'comprobar')) as en_curso,
              ${unsendCounts}
              max(sent_at) as last_sent
       from of_mass_recipient group by draft_id
     ) r on r.draft_id = d.id
     where ($1::text[] is null or d.creator_id = any($1::text[]))
       -- Solo masivos del asistente. Los borradores viejos de Campañas (sin wizard_json) no se envían
       -- y salían como «programado» con cientos de destinatarios.
       and d.wizard_json is not null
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
      status: rowStatus({ status: row.status, runState: row.run_state, pendientes, enviados, enCurso: Number(row.en_curso ?? 0) }),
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
      anulables: Number(row.anulables ?? 0),
      anulados: Number(row.anulados ?? 0),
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
      anulables: 0,
      anulados: 0,
    };
  });
  return [...masses, ...autoRows];
}

