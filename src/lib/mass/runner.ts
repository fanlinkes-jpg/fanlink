/**
 * Motor del envío masivo. Lo primero que hace es mirar la compuerta (massSendGate). Cerrada, no llama a `deliver`.
 * El transporte (POST firmado desde Node, no el envío 1:1 del chat) lo inyecta el llamador solo con la compuerta abierta.
 * `unverifiedTransport` se niega siempre y no abre red.
 *
 * Por cada fan:
 *  1. mira si el masivo sigue activo (pausa o cancelación);
 *  2. lo reserva con `claim` (pendiente → enviando, atómico en la base). Si otro lanzamiento ya lo tiene, lo salta;
 *  3. el transporte espera su turno (cupo por minuto y hueco por cuenta) y llama a `beforeSend` justo antes del POST:
 *     si en esa espera lo pausaron o cancelaron, no sale;
 *  4. `record` cierra la reserva: enviado (200 con id), comprobar (pudo salir), fallido, o vuelve a pendiente si no salió.
 * Un fan solo pasa a «enviado» si el transporte confirma la entrega. SIN PROBAR CONTRA ONLYFANS como masivo.
 */
import { massSendGate, type MassEnv } from "./gates.ts";
import type { RecipientState, RunState } from "./wizard.ts";

export type RunnerRecipient = { fanKey: string; state: RecipientState; priceCents: number | null };

/**
 * - ok: HTTP 200 con id de mensaje.
 * - comprobar: pudo salir (200 sin id, corte de red tras mandar). Nunca se reenvía solo.
 * - no-salio: seguro que no salió (cancelado o pausado en la espera, cuenta en pausa, 401, 429). Vuelve a pendiente.
 * - fallido: OnlyFans lo rechazó.
 */
export type DeliverResult =
  | { ok: true; messageId?: string | null }
  | { ok: false; error: string; outcome?: "fallido" | "comprobar" | "no-salio"; stop?: "401" | "429" | "red" | "pausa" | "parado" };

export type DeliverContext = {
  /** El transporte lo llama justo antes del POST, tras esperar su turno. true: no enviar. */
  beforeSend: () => Promise<boolean>;
  /**
   * Hay que llamarlo durante las esperas del ritmo (no solo al terminarlas).
   * false: se perdió el candado; no hacer el POST.
   */
  heartbeat: () => Promise<boolean>;
};

export type ClaimResult = "ok" | "ocupado" | "tope";

export type RunnerInput = {
  accountId: string | null | undefined;
  env: MassEnv;
  runState: RunState;
  recipients: readonly RunnerRecipient[];
  /** Se vuelve a leer antes de reservar cada fan y justo antes de cada POST. */
  currentState: () => Promise<RunState> | RunState;
  /** Renueva el candado. false: se perdió; no reservar ni enviar. */
  holdLock?: () => Promise<boolean> | boolean;
  /** Reserva atómica: pendiente → enviando. «ocupado»: otro lanzamiento lo tiene; «tope»: se llegó al tope de la prueba. */
  claim: (fanKey: string) => Promise<ClaimResult> | ClaimResult;
  deliver: (recipient: RunnerRecipient, ctx: DeliverContext) => Promise<DeliverResult>;
  /** Cierra una reserva (solo filas en «enviando»). */
  record: (fanKey: string, state: RecipientState, error: string | null, messageId: string | null) => Promise<void> | void;
};

export type RunnerResult =
  | { status: "bloqueado"; reason: string; attempted: 0 }
  | {
      status: "pausado" | "cancelado" | "terminado" | "parado";
      attempted: number;
      sent: number;
      failed: number;
      check: number;
      reason?: string;
    };

export const TRANSPORT_PENDIENTE = "SIN PROBAR CONTRA ONLYFANS: el transporte del masivo no está conectado.";
export const CAP_REACHED = "Se llegó al tope de fans de la prueba en esta cuenta.";
export const LOCK_LOST = "Este masivo ya se está enviando (otra pestaña o persona).";

/** Transporte por defecto: se niega. No abre red. */
export async function unverifiedTransport(): Promise<DeliverResult> {
  return { ok: false, error: TRANSPORT_PENDIENTE };
}

export async function runMassBatch(input: RunnerInput): Promise<RunnerResult> {
  const gate = massSendGate(input.accountId, input.env);
  if (!gate.open) return { status: "bloqueado", reason: gate.reason, attempted: 0 };
  if (input.deliver === unverifiedTransport) return { status: "bloqueado", reason: TRANSPORT_PENDIENTE, attempted: 0 };
  if (input.runState === "cancelado") return { status: "bloqueado", reason: "El masivo está cancelado.", attempted: 0 };
  const tally = { attempted: 0, sent: 0, failed: 0, check: 0 };
  if (input.runState === "pausado") return { status: "pausado", ...tally };
  for (const recipient of input.recipients) {
    if (recipient.state !== "pendiente") continue;
    if (!(await stillHolding(input))) return { status: "parado", reason: LOCK_LOST, ...tally };
    const before = await input.currentState();
    if (before === "pausado" || before === "cancelado") return { status: before, ...tally };
    const claimed = await input.claim(recipient.fanKey);
    if (claimed === "ocupado") continue;
    if (claimed === "tope") return { status: "parado", reason: CAP_REACHED, ...tally };
    const halt: { by: "pausado" | "cancelado" | "perdido" | null } = { by: null };
    const result = await safeDeliver(input, recipient, {
      beforeSend: async () => {
        if (!(await stillHolding(input))) {
          halt.by = "perdido";
          return true;
        }
        const now = await input.currentState();
        if (now === "pausado" || now === "cancelado") halt.by = now;
        return halt.by != null;
      },
      heartbeat: async () => {
        if (!(await stillHolding(input))) {
          halt.by = "perdido";
          return false;
        }
        return true;
      },
    });
    const stoppedBy = halt.by;
    if (stoppedBy === "perdido") {
      await input.record(recipient.fanKey, "pendiente", LOCK_LOST, null);
      return { status: "parado", reason: LOCK_LOST, ...tally };
    }
    if (stoppedBy) {
      // Cancelado o pausado durante la espera del turno: no salió. Cancelado queda omitido; pausado, pendiente.
      await input.record(recipient.fanKey, stoppedBy === "cancelado" ? "omitido" : "pendiente", stoppedBy === "cancelado" ? "Cancelado" : null, null);
      return { status: stoppedBy, ...tally };
    }
    if (result.ok) {
      tally.attempted += 1;
      tally.sent += 1;
      await input.record(recipient.fanKey, "enviado", null, result.messageId ?? null);
      continue;
    }
    const outcome = result.outcome ?? "fallido";
    if (outcome === "no-salio") {
      await input.record(recipient.fanKey, "pendiente", result.error.slice(0, 180), null);
    } else {
      tally.attempted += 1;
      if (outcome === "comprobar") tally.check += 1;
      else tally.failed += 1;
      await input.record(recipient.fanKey, outcome, result.error.slice(0, 180), null);
    }
    if (result.stop) return { status: "parado", reason: result.error, ...tally };
  }
  return { status: "terminado", ...tally };
}

/** Si el transporte lanza, no sabemos si salió: «comprobar» y se para el lote. */
async function stillHolding(input: RunnerInput): Promise<boolean> {
  if (!input.holdLock) return true;
  return input.holdLock();
}

async function safeDeliver(input: RunnerInput, recipient: RunnerRecipient, ctx: DeliverContext): Promise<DeliverResult> {
  try {
    return await input.deliver(recipient, ctx);
  } catch {
    return { ok: false, error: "Hay que comprobar si salió", outcome: "comprobar", stop: "red" };
  }
}

/**
 * Texto para la pantalla del chatter: corto, en español llano y sin nada técnico.
 * El motivo técnico va solo al log del servidor.
 */
export function launchNote(result: RunnerResult | { status: "simulado"; fans: number; blocked: string | null }): string {
  if (result.status === "simulado") {
    const who = result.fans === 1 ? "1 fan" : `${result.fans} fans`;
    return result.blocked ? `Prueba sin enviar: iría a ${who}, pero ahora no saldría. ${plainReason(result.blocked)}` : `Prueba sin enviar: saldría a ${who}. No se ha enviado nada.`;
  }
  if (result.status === "bloqueado") return plainReason(result.reason);
  const parts: string[] = [];
  if (result.sent) parts.push(`Enviados: ${result.sent}.`);
  if (result.check) parts.push(`Por comprobar en OnlyFans: ${result.check}.`);
  if (result.failed) parts.push(`No enviados: ${result.failed}.`);
  if (result.status === "cancelado") parts.push("Cancelado: no sale nada más.");
  if (result.status === "pausado") parts.push("En pausa: los que faltan siguen pendientes.");
  if (result.status === "parado") parts.push(plainReason(result.reason ?? ""));
  if (!parts.length) parts.push("No quedaba nadie por enviar.");
  return parts.join(" ");
}

export function plainReason(reason: string): string {
  if (/FANLINK_|compuerta|TEST_ACCOUNTS|SIN PROBAR/i.test(reason)) return "El envío real está apagado. El masivo queda guardado.";
  if (/429|esperar/i.test(reason)) return "OnlyFans pide esperar. Prueba otra vez en unos minutos.";
  if (/401|caducad|reconect|sesión/i.test(reason)) return "La sesión de OnlyFans de esta creadora no está lista. Pide que la reconecten.";
  if (/comprobar|\bred\b/i.test(reason)) return "No sabemos si salió el último. Míralo en OnlyFans antes de volver a enviar.";
  if (/pausa/i.test(reason)) return "La cuenta está en pausa un momento. Prueba otra vez en unos minutos.";
  return reason || "No se ha podido enviar. El masivo queda guardado.";
}
