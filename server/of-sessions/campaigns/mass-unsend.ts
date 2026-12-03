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
 * - Si quedan pendientes, primero para la cola del CRM igual que «Cancelar» (stopMassQueue).
 * - Sin id de mensaje o con un fan no numérico no se llama a OnlyFans: cuenta como no anulado, con motivo.
 * - Solo se marca anulado (unsent_at) cuando OnlyFans confirma. Si falla, se guarda el motivo en unsend_error.
 * - Tope por pulsación (UNSEND_BATCH_MAX): el resto queda para otra pulsación.
 * El gate de escritura (FANLINK_ENABLE_SEND) lo aplica quien da el `unsend` (writeMessageAction).
 */
import type { ReadSql } from "../sync/store.ts";
import { numericId, UNSEND_ACTION, type MessageActionRequest, type MessageActionResult } from "../sync/message-actions.ts";
import { readDraftMeta, recipientHasColumn, stopMassQueue } from "./mass-wizard-store.ts";

/** Fans por pulsación: con 1,5 s entre peticiones son unos 75 s como mucho. */
export const UNSEND_BATCH_MAX = 50;

export const UNSEND_NO_MESSAGE_ID = "Falta el id del mensaje de OnlyFans.";
export const UNSEND_BAD_FAN = "El fan no tiene un id numérico de OnlyFans.";

export type UnsendTarget = { fanKey: string; messageId: string | null };

export type UnsendFailure = { fanKey: string; reason: string };

export type MassUnsendResult = {
  ok: boolean;
  /** Fans con el mensaje retirado en OnlyFans en esta pulsación. */
  anulados: number;
  /** Fans que no se pudieron anular en esta pulsación. */
  fallidos: number;
  /** Fans enviados que quedan por intentar (por el tope de la pulsación). */
  pendientes: number;
  /** Si se paró la cola del CRM porque quedaban pendientes. */
  colaParada: boolean;
  failures: UnsendFailure[];
  reason: string | null;
};

export type UnsendWriter = (request: MessageActionRequest) => Promise<MessageActionResult>;

/** Petición de anular para un fan, o el motivo por el que no se llama a OnlyFans. */
export function unsendRequestFor(target: UnsendTarget): { ok: true; request: MessageActionRequest } | { ok: false; reason: string } {
  const messageId = numericId(target.messageId);
  if (!messageId) return { ok: false, reason: UNSEND_NO_MESSAGE_ID };
  const fanId = numericId(target.fanKey);
  if (!fanId) return { ok: false, reason: UNSEND_BAD_FAN };
  return { ok: true, request: { action: UNSEND_ACTION, messageId, fanId } };
}

/** Fans en «enviado» de ese masivo aún sin anular (con o sin id de mensaje). */
export async function loadUnsendTargets(sql: ReadSql, draftId: string): Promise<UnsendTarget[]> {
  const rows = await sql.query<{ fan_key: string; message_id: string | null }>(
    `select fan_key, message_id from of_mass_recipient
     where draft_id = $1 and state = 'enviado' and unsent_at is null
     order by (message_id is null), fan_key`,
    [draftId],
  );
  return rows.map((row) => ({ fanKey: row.fan_key, messageId: row.message_id }));
}

async function markUnsent(sql: ReadSql, draftId: string, fanKey: string, by: { id: string; name: string | null }): Promise<void> {
  await sql.query(
    `update of_mass_recipient set unsent_at = now(), unsent_by_id = $3, unsent_by_name = $4, unsend_error = null
     where draft_id = $1 and fan_key = $2 and state = 'enviado' and unsent_at is null`,
    [draftId, fanKey, by.id, by.name],
  );
}

async function markUnsendError(sql: ReadSql, draftId: string, fanKey: string, reason: string): Promise<void> {
  await sql.query(
    "update of_mass_recipient set unsend_error = $3 where draft_id = $1 and fan_key = $2 and unsent_at is null",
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
  const empty = (reason: string): MassUnsendResult => ({ ok: false, anulados: 0, fallidos: 0, pendientes: 0, colaParada: false, failures: [], reason });
  if (!(await recipientHasColumn(sql, "unsent_at"))) return empty("Falta aplicar la migración 0085 en la base.");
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
  if (!targets.length) {
    return { ok: false, anulados: 0, fallidos: 0, pendientes: 0, colaParada, failures: [], reason: "No hay mensajes enviados por anular." };
  }
  const max = Math.max(1, Math.min(UNSEND_BATCH_MAX, input.max ?? UNSEND_BATCH_MAX));
  const now = targets.slice(0, max);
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
    let result: MessageActionResult;
    try {
      result = await input.unsend(plan.request);
    } catch {
      result = { ok: false, reason: "No se ha podido hablar con OnlyFans.", wrote: false, action: UNSEND_ACTION };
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
    pendientes: targets.length - now.length,
    colaParada,
    failures,
    reason: failures[0]?.reason ?? null,
  };
}
