/**
 * «Anular envío» del informe de masivos: retira en OnlyFans los mensajes que el masivo del CRM ya envió.
 *
 * El masivo del CRM no usa la cola de masivos de OnlyFans: manda un mensaje de chat por fan
 * (POST /api2/v2/chats/{fan}/messages) y guarda su id en of_mass_recipient.message_id (migración 0084).
 * Por eso se anula fan a fan con la misma ruta que «Cancelar envío» del chat:
 * DELETE /api2/v2/messages/{id} con cuerpo { withUserId } (messageActionPlan, acción "unsend").
 * El enlace «ANULAR ENVÍO» de Estadísticas › Mensajes de OnlyFans anula una cola de masivo de OnlyFans; su ruta no
 * está leída en este repo y aquí no se usa. SIN PROBAR CONTRA ONLYFANS para mensajes salidos de un masivo.
 *
 * Reglas:
 * - Si quedan pendientes, primero para la cola del CRM igual que «Cancelar» (stopMassQueue), también con la
 *   compuerta cerrada: parar lo que el CRM aún no ha enviado es seguro y no toca OnlyFans.
 * - Sin id de mensaje o con un fan no numérico no se llama a OnlyFans: cuenta como no anulado, con motivo.
 * - Solo se marca anulado (unsent_at) cuando OnlyFans confirma. Si falla, se guarda el motivo en unsend_error.
 * - Tope por pulsación (UNSEND_BATCH_MAX): el resto queda para otra pulsación. Los fans que ya fallaron pasan al
 *   final (los más antiguos primero), así que los que fallan siempre no bloquean a los demás.
 * - Cada fan se reserva (unsend_claimed_at, caduca a los 2 min) justo antes del DELETE: dos pulsaciones a la vez
 *   (dos pestañas o dos admins) no repiten el borrado; la segunda ve cuántos están «en curso».
 * Interruptores: los mismos que el envío real de masivos (massUnsendGate = massSendGate + FANLINK_MASS_DRY_RUN=false
 *   exacto). Con la compuerta cerrada no se llama a OnlyFans (gatedUnsendWriter devuelve unsend null).
 */
import type { ReadSql } from "../sync/store.ts";
import { isUnsendPriorAttemptReason, numericId, UNSEND_ACTION, UNSEND_NETWORK_REASON, type MessageActionRequest, type MessageActionResult } from "../sync/message-actions.ts";
import { massSendGate, type MassEnv, type MassGate } from "../../../src/lib/mass/gates.ts";
import { readDraftMeta, recipientHasColumn, stopMassQueue } from "./mass-wizard-store.ts";

/** Fans por pulsación: con 1,5 s entre peticiones son unos 75 s como mucho. */
export const UNSEND_BATCH_MAX = 50;

export const UNSEND_NO_MESSAGE_ID = "Falta el id del mensaje de OnlyFans.";
/** Cuánto vale la reserva de un fan que alguien está anulando (por si el servidor se cae a mitad). */
export const UNSEND_CLAIM_MINUTES = 2;

export const UNSEND_BAD_FAN = "El fan no tiene un id numérico de OnlyFans.";

export type UnsendTarget = { fanKey: string; messageId: string | null; unsendError?: string | null };

export type UnsendFailure = { fanKey: string; reason: string };

export type MassUnsendResult = {
  ok: boolean;
  /** Fans con el mensaje retirado en OnlyFans en esta pulsación. */
  anulados: number;
  /** Fans que no se pudieron anular en esta pulsación. */
  fallidos: number;
  /** Fans con id que quedan por intentar (por el tope de la pulsación): otra pulsación los coge. */
  pendientes: number;
  /** Fans enviados sin id de mensaje de OnlyFans: no se pueden anular desde aquí, pulsar otra vez no los arregla. */
  sinId: number;
  /** Fans que otra persona está anulando ahora mismo (se saltan, no cuentan como fallo). */
  enCurso: number;
  /** Si se paró la cola del CRM porque quedaban pendientes. */
  colaParada: boolean;
  failures: UnsendFailure[];
  reason: string | null;
};

export type UnsendWriter = (request: MessageActionRequest, opts?: { retried?: boolean }) => Promise<MessageActionResult>;

export type MassUnsendEnv = MassEnv & { FANLINK_MASS_DRY_RUN?: string };

export const UNSEND_DRY_RUN_REASON = "FANLINK_MASS_DRY_RUN no es «false»: «Anular envío» no llama a OnlyFans.";

/**
 * Compuerta de «Anular envío»: la misma que el envío real de masivos (FANLINK_ENABLE_SEND, FANLINK_ENABLE_MASS_SEND=true,
 * cuenta en FANLINK_MASS_TEST_ACCOUNTS) y además FANLINK_MASS_DRY_RUN exactamente "false". FANLINK_ENABLE_SEND solo no basta.
 */
export function massUnsendGate(accountId: string | null | undefined, env: MassUnsendEnv): MassGate {
  const gate = massSendGate(accountId, env);
  if (!gate.open) return gate;
  if (env.FANLINK_MASS_DRY_RUN !== "false") return { open: false, reason: UNSEND_DRY_RUN_REASON };
  return { open: true };
}

/**
 * Envuelve el writer con massUnsendGate. Cerrada: unsend null y el motivo (no se llama a nada).
 * Abierta: se vuelve a mirar la compuerta en cada fan, justo antes del DELETE.
 */
export function gatedUnsendWriter(accountId: string | null | undefined, env: MassUnsendEnv, writer: UnsendWriter): { unsend: UnsendWriter | null; closedReason: string | null } {
  const gate = massUnsendGate(accountId, env);
  if (!gate.open) return { unsend: null, closedReason: gate.reason };
  return {
    unsend: async (request, opts) => {
      const now = massUnsendGate(accountId, env);
      if (!now.open) return { ok: false, reason: now.reason, wrote: false, action: request.action };
      return writer(request, opts);
    },
    closedReason: null,
  };
}

/** Petición de anular para un fan, o el motivo por el que no se llama a OnlyFans. */
export function unsendRequestFor(target: UnsendTarget): { ok: true; request: MessageActionRequest } | { ok: false; reason: string } {
  const messageId = numericId(target.messageId);
  if (!messageId) return { ok: false, reason: UNSEND_NO_MESSAGE_ID };
  const fanId = numericId(target.fanKey);
  if (!fanId) return { ok: false, reason: UNSEND_BAD_FAN };
  return { ok: true, request: { action: UNSEND_ACTION, messageId, fanId } };
}

/**
 * Fans en «enviado» de ese masivo aún sin anular y sin reserva vigente de otra pulsación. Primero los que tienen id de
 * mensaje; dentro de ellos, los que nunca se intentaron y luego los de intento más antiguo (así rotan).
 */
export async function loadUnsendTargets(sql: ReadSql, draftId: string): Promise<UnsendTarget[]> {
  const rows = await sql.query<{ fan_key: string; message_id: string | null; unsend_error: string | null }>(
    `select fan_key, message_id, unsend_error from of_mass_recipient
     where draft_id = $1 and state = 'enviado' and unsent_at is null
       and (unsend_claimed_at is null or unsend_claimed_at < now() - make_interval(mins => $2))
     order by (message_id is null), unsend_tried_at asc nulls first, fan_key`,
    [draftId, UNSEND_CLAIM_MINUTES],
  );
  return rows.map((row) => ({ fanKey: row.fan_key, messageId: row.message_id, unsendError: row.unsend_error }));
}

async function countClaimed(sql: ReadSql, draftId: string): Promise<number> {
  const rows = await sql.query<{ n: number | string }>(
    `select count(*) as n from of_mass_recipient
     where draft_id = $1 and state = 'enviado' and unsent_at is null and unsend_claimed_at >= now() - make_interval(mins => $2)`,
    [draftId, UNSEND_CLAIM_MINUTES],
  );
  return Number(rows[0]?.n ?? 0);
}

/** Reserva atómica del fan: true solo si esta pulsación es la que lo anula. */
async function claimFan(sql: ReadSql, draftId: string, fanKey: string): Promise<boolean> {
  const rows = await sql.query<{ fan_key: string }>(
    `update of_mass_recipient set unsend_claimed_at = now()
     where draft_id = $1 and fan_key = $2 and state = 'enviado' and unsent_at is null
       and (unsend_claimed_at is null or unsend_claimed_at < now() - make_interval(mins => $3))
     returning fan_key`,
    [draftId, fanKey, UNSEND_CLAIM_MINUTES],
  );
  return rows.length > 0;
}

async function markUnsent(sql: ReadSql, draftId: string, fanKey: string, by: { id: string; name: string | null }): Promise<void> {
  await sql.query(
    `update of_mass_recipient set unsent_at = now(), unsent_by_id = $3, unsent_by_name = $4, unsend_error = null,
            unsend_tried_at = now(), unsend_claimed_at = null
     where draft_id = $1 and fan_key = $2 and state = 'enviado' and unsent_at is null`,
    [draftId, fanKey, by.id, by.name],
  );
}

async function markUnsendError(sql: ReadSql, draftId: string, fanKey: string, reason: string): Promise<void> {
  await sql.query(
    "update of_mass_recipient set unsend_error = $3, unsend_tried_at = now(), unsend_claimed_at = null where draft_id = $1 and fan_key = $2 and unsent_at is null",
    [draftId, fanKey, reason.slice(0, 180)],
  );
}

/**
 * Anula el masivo. `unsend` es null cuando no se puede escribir en OnlyFans (gate cerrado, sin sesión...):
 * entonces no se llama a nada y todos cuentan como no anulados con `closedReason`.
 */
export async function unsendMassDraft(
  sql: ReadSql,
  input: {
    draftId: string;
    by: { id: string; name: string | null };
    unsend: UnsendWriter | null;
    closedReason?: string | null;
    max?: number;
    /** Tras anular un fan en OnlyFans (para marcar también el mensaje del chat). Errores ignorados. */
    afterUnsent?: (target: { fanKey: string; messageId: string }) => Promise<void>;
  },
): Promise<MassUnsendResult> {
  const empty = (reason: string): MassUnsendResult => ({ ok: false, anulados: 0, fallidos: 0, pendientes: 0, sinId: 0, enCurso: 0, colaParada: false, failures: [], reason });
  if (!(await recipientHasColumn(sql, "unsent_at")) || !(await recipientHasColumn(sql, "unsend_claimed_at"))) return empty("Falta aplicar las migraciones 0085 y 0087 en la base.");
  const meta = await readDraftMeta(sql, input.draftId);
  if (!meta) return empty("Ese masivo no existe.");

  // Si quedan pendientes, que no sigan saliendo mientras se anula lo enviado.
  const pending = await sql.query<{ n: number | string }>(
    "select count(*) as n from of_mass_recipient where draft_id = $1 and state = 'pendiente'",
    [input.draftId],
  );
  let colaParada = false;
  if (Number(pending[0]?.n ?? 0) > 0) {
    await stopMassQueue(sql, input.draftId, input.by);
    colaParada = true;
  }

  const targets = await loadUnsendTargets(sql, input.draftId);
  let enCurso = await countClaimed(sql, input.draftId);
  if (!targets.length) {
    const reason = enCurso ? "Otra persona está anulando este masivo ahora mismo." : "No hay mensajes enviados por anular.";
    return { ok: false, anulados: 0, fallidos: 0, pendientes: 0, sinId: 0, enCurso, colaParada, failures: [], reason };
  }
  const max = Math.max(1, Math.min(UNSEND_BATCH_MAX, input.max ?? UNSEND_BATCH_MAX));
  const now = targets.slice(0, max);
  // Sin id de mensaje no hay nada que llamar; se cuentan todos, también los que quedan detrás del tope.
  const sinId = targets.filter((target) => !numericId(target.messageId)).length;
  const failures: UnsendFailure[] = [];
  let anulados = 0;
  for (const target of now) {
    const plan = unsendRequestFor(target);
    if (!plan.ok) {
      failures.push({ fanKey: target.fanKey, reason: plan.reason });
      await markUnsendError(sql, input.draftId, target.fanKey, plan.reason);
      continue;
    }
    if (!input.unsend) {
      const reason = input.closedReason || "No se puede escribir en OnlyFans ahora.";
      failures.push({ fanKey: target.fanKey, reason });
      continue;
    }
    // Otra pulsación lo cogió entre la lectura y ahora: no se repite el DELETE.
    if (!(await claimFan(sql, input.draftId, target.fanKey))) {
      enCurso += 1;
      continue;
    }
    let result: MessageActionResult;
    try {
      result = await input.unsend(plan.request, { retried: isUnsendPriorAttemptReason(target.unsendError) });
    } catch {
      result = { ok: false, reason: UNSEND_NETWORK_REASON, wrote: false, action: UNSEND_ACTION };
    }
    if (result.ok && result.wrote) {
      await markUnsent(sql, input.draftId, target.fanKey, input.by);
      anulados += 1;
      if (input.afterUnsent) await input.afterUnsent({ fanKey: target.fanKey, messageId: plan.request.messageId }).catch(() => undefined);
    } else {
      const reason = result.reason || "OnlyFans no ha confirmado la anulación.";
      failures.push({ fanKey: target.fanKey, reason });
      await markUnsendError(sql, input.draftId, target.fanKey, reason);
    }
  }
  return {
    ok: anulados > 0 && failures.length === 0,
    anulados,
    fallidos: failures.length,
    pendientes: targets.slice(max).filter((target) => numericId(target.messageId)).length,
    sinId,
    enCurso,
    colaParada,
    failures,
    reason: failures[0]?.reason ?? null,
  };
}
