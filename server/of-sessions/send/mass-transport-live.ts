/**
 * Enlaza el transporte del masivo a la sesión ya abierta de la cuenta. Va firmado desde Node, como el broadcast
 * de fans en línea; no es el envío 1:1 del chat (Chromium + of_chat_outbound). La reserva por fan la hace el motor
 * en of_mass_recipient antes de llamar aquí.
 * Solo debe llamarse cuando massSendGate está abierta. No escribe la clave de sesión.
 *
 * Ritmo por cuenta, el mismo cupo que el chat suelto y el broadcast en línea:
 *  - sharedSendLimiter con FANLINK_SEND_PER_MINUTE y un hueco mínimo de 60000/por-minuto ms entre envíos;
 *  - dentro del lector de la cuenta (withAccountApi), awaitAccountGap de 1,5 s respecto a cualquier otra petición.
 * Justo antes del POST, tras esas esperas: cuenta en pausa (429/401 previos o creadora desactivada) o masivo
 * pausado/cancelado → no sale. Un 429 pausa la cuenta lo que diga Retry-After (60 s si no lo dice); un 401, 60 s.
 */
import { ppvDryRun, type PpvApiBody } from "./ppv-api.ts";
import { fillMassName } from "../../../src/lib/fan-name.ts";
import type { MassWizard } from "../../../src/lib/mass/wizard.ts";
import type { DeliverContext, DeliverResult, RunnerRecipient } from "../../../src/lib/mass/runner.ts";
import { signedReadsBlocked } from "../sync/session-link.ts";
import { sessionForApi, signedHeaders } from "../sync/of-chat-api.ts";
import { loadSignRules } from "../sync/of-sign.ts";
import { awaitAccountGap, REQUEST_GAP_MS, withAccountApi } from "../sync/api-list-pace.ts";
import { accountPause, pauseAccountFor } from "../sync/backoff.ts";
import { isPausedAccount } from "../store/creator-pause.ts";
import { sendPerMinute, sharedSendLimiter } from "./gate.ts";
import { buildMassMessagePost, MASS_UNSUPPORTED, postMassMessage, type MassPostResult } from "./mass-transport.ts";
import type { SessionManager } from "../sessions/session-manager.ts";

/** Hueco mínimo entre dos peticiones de la misma cuenta (1,5 s). */
export const MASS_ACCOUNT_GAP_MS = REQUEST_GAP_MS;
export const ACCOUNT_PAUSED_REASON = "La cuenta está en pausa por OnlyFans. No se envía.";

export function massSendGapMs(perMinute: number): number {
  return Math.ceil(60_000 / Math.max(1, perMinute));
}

/**
 * Lo que el transporte no sabe hacer todavía (varios mensajes, desenvío automático, etiquetas). Se niega antes de
 * abrir nada. Precio, PPV y medios de la bóveda sí salen: el cuerpo es el del envío 1:1 con medios (ppv-api.ts).
 */
export function liveTransportRefusal(wizard: MassWizard): string | null {
  if (wizard.messages.length !== 1) return MASS_UNSUPPORTED.messages;
  if (wizard.unsend.enabled) return MASS_UNSUPPORTED.unsend;
  if (wizard.tagCreatorIds.length) return MASS_UNSUPPORTED.tags;
  return null;
}

export type SlotResult<T> = { sent: true; value: T } | { sent: false; why: "pausa" | "parado" };

/** Cada cuánto se llama a heartbeat durante una espera del cupo. El test lo mide. */
export const LOCK_HEARTBEAT_MS = 1_000;

/**
 * Parte una espera en trozos de LOCK_HEARTBEAT_MS y llama a heartbeat al empezar, en cada trozo y al terminar.
 * false: se perdió el candado (o heartbeat lo dice) y hay que parar antes del POST.
 */
export async function heartbeatDuringWait(
  waitMs: number,
  sleep: (ms: number) => Promise<void>,
  heartbeat: () => Promise<boolean>,
): Promise<boolean> {
  if (!(await heartbeat())) return false;
  let left = Math.max(0, waitMs);
  while (left > 0) {
    const step = Math.min(LOCK_HEARTBEAT_MS, left);
    await sleep(step);
    left -= step;
    if (!(await heartbeat())) return false;
  }
  return true;
}

/**
 * Turno de un POST: cupo por minuto + hueco mínimo, lector de la cuenta, 1,5 s respecto a otras peticiones,
 * heartbeat durante esas esperas y mientras el turno espera en la cola de la cuenta, y las comprobaciones
 * de última hora justo antes de `job`.
 */
export async function massPostSlot<T>(input: {
  accountId: string;
  perMinute: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  beforeSend: () => Promise<boolean>;
  heartbeat?: () => Promise<boolean>;
  job: () => Promise<T>;
}): Promise<SlotResult<T>> {
  const heartbeat = input.heartbeat ?? (async () => true);
  const sleep = (ms: number) => heartbeatDuringWait(ms, input.sleep, heartbeat).then((ok) => {
    if (!ok) throw new LockLostDuringWait();
  });
  try {
    return await sharedSendLimiter.run(
      input.accountId,
      () =>
        withAccountApi(input.accountId, async (): Promise<SlotResult<T>> => {
          await awaitAccountGap(input.accountId, input.now, sleep, MASS_ACCOUNT_GAP_MS);
          if (!(await heartbeat())) return { sent: false, why: "parado" };
          if (accountPause(input.accountId, input.now()) || isPausedAccount(input.accountId)) return { sent: false, why: "pausa" };
          if (await input.beforeSend()) return { sent: false, why: "parado" };
          return { sent: true, value: await input.job() };
        }, "background"),
      { perMinute: input.perMinute, minGapMs: massSendGapMs(input.perMinute), now: input.now, sleep, queueTickMs: LOCK_HEARTBEAT_MS },
    );
  } catch (error) {
    if (error instanceof LockLostDuringWait) return { sent: false, why: "parado" };
    throw error;
  }
}

class LockLostDuringWait extends Error {
  constructor() {
    super("candado perdido durante la espera");
  }
}

/**
 * Resultado de un POST del masivo para el motor: qué pasa con el fan y si el lote sigue.
 * 401 y 429 pausan la cuenta (y el fan sigue pendiente); un corte de red queda «comprobar»;
 * un rechazo de consentimiento (cuenta, no fan) deja el fan fallido y para el lote.
 */
export function deliverResultFromPost(posted: MassPostResult, accountId: string): DeliverResult {
  if (posted.delivered) return { ok: true, messageId: posted.messageId };
  if (posted.stop === "401") {
    pauseAccountFor(accountId, "401", 60_000);
    return { ok: false, error: posted.reason ?? "Sesión caducada", outcome: "no-salio", stop: "401" };
  }
  if (posted.stop === "429") {
    pauseAccountFor(accountId, "429", posted.retryAfterMs > 0 ? posted.retryAfterMs : 60_000);
    return { ok: false, error: posted.reason ?? "OnlyFans respondió 429", outcome: "no-salio", stop: "429" };
  }
  if (posted.check) return { ok: false, error: posted.reason ?? "Hay que comprobar si salió", outcome: "comprobar", stop: posted.stop ?? "parado" };
  if (posted.dryRun) return { ok: false, error: posted.reason ?? "En seco", outcome: "no-salio", stop: "parado" };
  // Consentimiento sin aceptar: es de la cuenta, no del fan. Este fan queda fallido y el lote para (no se golpea
  // a OnlyFans con un rechazo por fan). Al aceptarlo, «Enviar ahora» sigue con los pendientes.
  if (posted.consent) return { ok: false, error: posted.reason ?? "No se envió", outcome: "fallido", stop: "parado" };
  return { ok: false, error: posted.reason ?? "No se envió", outcome: "fallido" };
}

export async function bindLiveMassDeliver(input: {
  creatorId: string;
  wizard: MassWizard;
  sessions: SessionManager;
  env: NodeJS.ProcessEnv;
  names?: ReadonlyMap<string, { name: string | null; nickname: string | null }>;
}): Promise<{ ok: true; deliver: (recipient: RunnerRecipient, ctx: DeliverContext) => Promise<DeliverResult> } | { ok: false; reason: string }> {
  const refusal = liveTransportRefusal(input.wizard);
  if (refusal) return { ok: false, reason: refusal };
  const account = (await input.sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, reason: "Sin datos de la sesión." };
  if (signedReadsBlocked(account)) return { ok: false, reason: "Sesión caducada, reconecta" };
  if (accountPause(account.id) || isPausedAccount(account.id)) return { ok: false, reason: ACCOUNT_PAUSED_REASON };
  let state;
  try {
    state = await input.sessions.readStorageState(account.id);
  } catch {
    return { ok: false, reason: "No se pudo leer la sesión." };
  }
  const auth = sessionForApi(state, Date.now());
  if ("reason" in auth) return { ok: false, reason: "No se pudo leer la sesión." };
  let rules;
  try {
    rules = await loadSignRules(fetch, Date.now());
  } catch {
    return { ok: false, reason: "No se pudo leer la firma." };
  }
  const net = input.sessions.netFetch(account.id, "api2-envio");
  const piece = input.wizard.messages[0]!;
  const dryRun = ppvDryRun(input.env);
  const perMinute = sendPerMinute(input.env.FANLINK_SEND_PER_MINUTE);
  const deliver = async (recipient: RunnerRecipient, ctx: DeliverContext): Promise<DeliverResult> => {
    const fan = input.names?.get(recipient.fanKey) ?? { name: null, nickname: null };
    const built = buildMassMessagePost({
      fanKey: recipient.fanKey,
      text: fillMassName(piece.body, fan),
      mediaIds: piece.vaultIds,
      ppvVaultIds: piece.ppvVaultIds,
      priceCents: recipient.priceCents,
    });
    if (!built.ok) return { ok: false, error: built.reason, outcome: "fallido" };
    const slot = await massPostSlot({
      accountId: account.id,
      perMinute,
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      beforeSend: ctx.beforeSend,
      heartbeat: ctx.heartbeat,
      job: () =>
        postMassMessage({
          path: built.path,
          body: built.body,
          dryRun,
          request: (path, body) => requestSigned(net, rules, auth, path, body),
        }),
    });
    if (!slot.sent) {
      return slot.why === "pausa"
        ? { ok: false, error: ACCOUNT_PAUSED_REASON, outcome: "no-salio", stop: "pausa" }
        : { ok: false, error: "Parado antes de enviar", outcome: "no-salio", stop: "parado" };
    }
    return deliverResultFromPost(slot.value, account.id);
  };
  return { ok: true, deliver };
}

async function requestSigned(
  net: typeof fetch,
  rules: Awaited<ReturnType<typeof loadSignRules>>,
  auth: { cookie: string; userId: string; xBc: string },
  path: string,
  body: PpvApiBody,
): Promise<{ status: number; json: unknown; retryAfterMs: number; errorText?: string }> {
  const response = await net(`https://onlyfans.com${path}`, {
    method: "POST",
    headers: {
      ...signedHeaders(rules, path, auth, Date.now()),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const retryAfter = Number(response.headers.get("retry-after"));
  const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0;
  let json: unknown = null;
  let errorText: string | undefined;
  if (response.status >= 400 && response.status !== 401 && response.status !== 429) {
    // El cuerpo del rechazo solo se usa para sacar status, code y message limpios (reject-body.ts); no se guarda.
    errorText = (await response.text().catch(() => "")).slice(0, 8_000);
  } else {
    try {
      json = await response.json();
    } catch {
      json = null;
    }
  }
  return { status: response.status, json, retryAfterMs, errorText };
}
