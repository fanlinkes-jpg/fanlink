/**
 * Motor del envío masivo. Lo primero que hace es mirar la compuerta (massSendGate). Cerrada, no llama a `deliver`.
 * El transporte, cuando la compuerta está abierta, lo inyecta el llamador (la misma ruta de mensaje 1:1 ya usada en el repo).
 * `unverifiedTransport` se niega siempre y no abre red. Un fan solo pasa a «enviado» si el transporte confirma la entrega.
 * 401/429 o un error de red paran el lote. SIN PROBAR CONTRA ONLYFANS como masivo.
 */
import { massSendGate, type MassEnv } from "./gates.ts";
import type { RecipientState, RunState } from "./wizard.ts";

export type RunnerRecipient = { fanKey: string; state: RecipientState; priceCents: number | null };

export type DeliverResult = { ok: true } | { ok: false; error: string; stop?: "401" | "429" | "red" };

export type RunnerInput = {
  accountId: string;
  env: MassEnv;
  runState: RunState;
  recipients: readonly RunnerRecipient[];
  /** Se vuelve a leer antes de cada fan: pausar corta el lote entre dos envíos. */
  isPaused: () => Promise<boolean> | boolean;
  deliver: (recipient: RunnerRecipient) => Promise<DeliverResult>;
  record: (fanKey: string, state: RecipientState, error: string | null) => Promise<void> | void;
};

export type RunnerResult =
  | { status: "bloqueado"; reason: string; attempted: 0 }
  | { status: "pausado" | "terminado" | "parado"; attempted: number; sent: number; failed: number; reason?: string };

export const TRANSPORT_PENDIENTE = "SIN PROBAR CONTRA ONLYFANS: el transporte del masivo no está conectado.";

/** Transporte por defecto: se niega. No abre red. */
export async function unverifiedTransport(): Promise<DeliverResult> {
  return { ok: false, error: TRANSPORT_PENDIENTE };
}

export async function runMassBatch(input: RunnerInput): Promise<RunnerResult> {
  const gate = massSendGate(input.accountId, input.env);
  if (!gate.open) return { status: "bloqueado", reason: gate.reason, attempted: 0 };
  if (input.deliver === unverifiedTransport) return { status: "bloqueado", reason: TRANSPORT_PENDIENTE, attempted: 0 };
  if (input.runState === "cancelado") return { status: "bloqueado", reason: "El masivo está cancelado.", attempted: 0 };
  if (input.runState === "pausado") return { status: "pausado", attempted: 0, sent: 0, failed: 0 };
  let attempted = 0;
  let sent = 0;
  let failed = 0;
  for (const recipient of input.recipients) {
    if (recipient.state !== "pendiente") continue;
    if (await input.isPaused()) return { status: "pausado", attempted, sent, failed };
    attempted += 1;
    const result = await input.deliver(recipient);
    if (result.ok) {
      sent += 1;
      await input.record(recipient.fanKey, "enviado", null);
    } else {
      failed += 1;
      await input.record(recipient.fanKey, "fallido", result.error.slice(0, 180));
      if (result.stop) return { status: "parado", reason: result.error, attempted, sent, failed };
    }
  }
  return { status: "terminado", attempted, sent, failed };
}
