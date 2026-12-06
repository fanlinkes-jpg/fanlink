import { ONLINE_FAN_CAP } from "../../../src/lib/online-fan-row.ts";
import { friendlyOfReason, isConsentRejected } from "../../../src/lib/of-reject-reason.ts";
import { rejectLogLine, rejectReason } from "./reject-body.ts";
import { releaseFormFields, type ReleaseFormRef } from "./release-forms.ts";
import { PPV_NEEDS_MEDIA } from "../../../src/lib/composer-tools.ts";
import type { SignRules } from "../sync/of-sign.ts";
import { readJsonBody } from "../sync/of-sign.ts";
import { signedHeaders } from "../sync/of-chat-api.ts";
import { withAccountApiUi } from "../sync/api-list-pace.ts";
import { chatSendGate, createSendLimiter, sendPerMinute, sharedSendLimiter, type SendAccount } from "./gate.ts";
import { ONLINE_STALE_REASON, parseOnlineBatchId } from "./online-claim.ts";

export const ONLINE_BROADCAST_FLAG = "FANLINK_ENABLE_ONLINE_BROADCAST";

const batches = new Map<string, { controller: AbortController; creatorId: string; userId: string }>();

export class AmbiguousOnlineSend extends Error {
  constructor() {
    super(ONLINE_STALE_REASON);
    this.name = "AmbiguousOnlineSend";
  }
}

export type OnlineSendStatus = "enviado" | "fallido";

export type OnlineSendRow = {
  fanKey: string;
  status: OnlineSendStatus;
  reason: string | null;
};

export type OnlineBroadcastResult = {
  posted: number;
  results: OnlineSendRow[];
  stopped: boolean;
  retryAfter: number | null;
  reason: string | null;
  cap: number;
};

export type OnlineBroadcastInput = {
  env: NodeJS.ProcessEnv;
  account: SendAccount;
  userId: string;
  batchId: string;
  auth: { cookie: string; userId: string; xBc: string };
  rules: SignRules;
  /** fanKeys que pidió el cliente. No se envían si la relectura no los trae. */
  requested: readonly string[];
  /** Lista firmada recién leída. */
  online: ReadonlyArray<{ fanKey: string }>;
  text: string;
  mediaIds: readonly number[];
  /** Etiquetas de los medios (rfTag, rfGuest, rfPartner). Sin ellas van vacías. Sin probar contra OnlyFans. */
  releaseForms?: readonly ReleaseFormRef[];
  /** isConsentAccepted en cada POST con medios (cuenta con needConsent). Sin probar contra OnlyFans. */
  consentAccepted?: boolean;
  /**
   * Si un fan devuelve 400 «Consent not accepted» y el POST no llevaba la marca, se reintenta UNA vez con
   * isConsentAccepted (misma reserva del fan: ese 4xx es que no se creó) y el resto del envío ya la lleva.
   * Se avisa aquí para recordar la cuenta. Sin esta función no hay reintento. Sin probar contra OnlyFans.
   */
  onConsentRequired?: () => void;
  priceCents: number | null;
  vaultReason: string | null;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  limiter?: ReturnType<typeof createSendLimiter>;
  claim: (fanKey: string) => Promise<{ state: "nuevo" | "enviado" | "comprobar"; id: string }>;
  finish: (id: string, status: OnlineSendStatus, messageId: string | null, reason: string | null) => Promise<void>;
};

export function clearOnlineBroadcastPace(): void {
  batches.clear();
}

/** Hueco mínimo entre dos POST de la misma cuenta: 60/N segundos. */
export function onlineSendGapMs(perMinute: number): number {
  return Math.ceil(60_000 / perMinute);
}

export function emptyOnlineBroadcast(reason: string): OnlineBroadcastResult {
  return { posted: 0, results: [], stopped: false, retryAfter: null, reason, cap: ONLINE_FAN_CAP };
}

/** El envío a todos tiene su propio flag y el mismo gate que un mensaje suelto. */
export function onlineBroadcastGate(env: NodeJS.ProcessEnv, account: SendAccount): { allowed: boolean; reason: string } {
  if (env[ONLINE_BROADCAST_FLAG] !== "true") return { allowed: false, reason: "Envío a todos desactivado" };
  return chatSendGate(env.FANLINK_ENABLE_SEND, env.FANLINK_SEND_ALLOW_ACCOUNTS, account);
}

/**
 * Cuentas cuya lista en línea puede pedirse. «all» solo deja las que
 * canSeeOnlineFans acepta: un miembro sin mensajes, o sin esa cuenta
 * asignada, no entra y no dispara la lectura firmada.
 */
export function visibleOnlineCreatorIds(
  access: { role: "owner" | "member"; perms: readonly string[]; creatorIds: readonly string[] },
  creatorId: string,
  known: readonly string[],
): string[] {
  if (creatorId === "all") return known.filter((id) => canSeeOnlineFans(access, id));
  return canSeeOnlineFans(access, creatorId) ? [creatorId] : [];
}

export function canSeeOnlineFans(
  access: { role: "owner" | "member"; perms: readonly string[]; creatorIds: readonly string[] },
  creatorId: string,
): boolean {
  switch (access.role) {
    case "owner":
      return true;
    case "member":
      return access.perms.includes("mensajes") && access.creatorIds.includes(creatorId);
    default: {
      const unreachable: never = access.role;
      return unreachable;
    }
  }
}

export function refuseOnlineBroadcast(input: {
  env: NodeJS.ProcessEnv;
  account: SendAccount;
  text: string;
  priceCents: number | null;
  mediaIds?: readonly number[];
  vaultReason: string | null;
}): string | null {
  const gate = onlineBroadcastGate(input.env, input.account);
  if (!gate.allowed) return gate.reason;
  if (!input.text.replace(/\s+/g, " ").trim()) return "Escribe un mensaje.";
  if (input.priceCents != null && input.priceCents > 0 && input.priceCents < 300) return "Mínimo $3 USD o gratis";
  const media = (input.mediaIds ?? []).filter((id) => Number.isSafeInteger(id) && id > 0);
  if (input.priceCents != null && input.priceCents > 0 && media.length === 0) return PPV_NEEDS_MEDIA;
  if (input.vaultReason) return input.vaultReason;
  return null;
}

/**
 * Destinatarios: solo quien sigue en la lista firmada, hasta el tope.
 * Un fanKey que el cliente manda y ya no está en línea no sale.
 */
export function onlineRecipients(
  requested: readonly string[],
  online: ReadonlyArray<{ fanKey: string }>,
  cap = ONLINE_FAN_CAP,
): { send: string[]; offline: string[]; capped: boolean } {
  const live = new Set(online.map((fan) => fan.fanKey));
  const send: string[] = [];
  const offline: string[] = [];
  const seen = new Set<string>();
  for (const key of requested) {
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!live.has(key)) offline.push(key);
    else send.push(key);
  }
  return { send: send.slice(0, cap), offline, capped: send.length > cap };
}

/** OF usa el id del fan en POST /api2/v2/chats/{userId}/messages. No es otro threadKey. */
export function onlineChatId(fanKey: string): string | null {
  return /^[0-9]{1,20}$/.test(fanKey) ? fanKey : null;
}

export function onlineMessagePath(fanKey: string): string {
  return `/api2/v2/chats/${fanKey}/messages`;
}

export type OnlineMessageBody = {
  text: string;
  lockedText: false;
  mediaFiles: number[];
  price: number;
  previews: number[];
  rfTag: number[];
  rfGuest: number[];
  rfPartner: number[];
  isForward: false;
  replyToMessageId?: number;
  isConsentAccepted?: true;
};

/**
 * Cuerpo de POST /chats/{userId}/messages del bundle (vuex chats/sendChatMessage).
 * El precio va en dólares. El cuerpo no entra en la firma.
 */
export function onlineMessageBody(input: {
  text: string;
  mediaIds: number[];
  price: number;
  /** Id del mensaje citado. Campo del contrato OF (FansMetric). */
  replyToMessageId?: string | null;
  /** Release forms de los medios (cliente web: `getReleaseFormsFromVaultImages` + módulo rf*). Sin ellos, rf* va vacío. */
  releaseForms?: readonly ReleaseFormRef[];
  /** El cliente web manda `isConsentAccepted` cuando la cuenta tiene `needConsent` y el mensaje lleva medios. */
  consentAccepted?: boolean;
}): OnlineMessageBody {
  const rf = releaseFormFields(input.releaseForms ?? []);
  const body: OnlineMessageBody = {
    text: input.text,
    lockedText: false,
    mediaFiles: input.mediaIds,
    price: input.price,
    previews: [],
    rfTag: rf.rfTag,
    rfGuest: rf.rfGuest,
    rfPartner: rf.rfPartner,
    isForward: false,
  };
  if (input.consentAccepted === true && input.mediaIds.length > 0) body.isConsentAccepted = true;
  const reply = input.replyToMessageId && /^\d{1,18}$/.test(input.replyToMessageId) ? Number(input.replyToMessageId) : null;
  if (reply != null) body.replyToMessageId = reply;
  return body;
}

/**
 * Texto 1:1 por la API firmada: el mismo POST y el mismo cuerpo que el masivo de texto.
 * Con cita añade replyToMessageId; sin cita sale como texto normal.
 */
export function buildTextReplyPost(input: {
  fanId: string;
  text: string;
  priceCents: number | null;
  replyToMessageId?: string | null;
}): { ok: true; path: string; body: ReturnType<typeof onlineMessageBody> } | { ok: false; reason: string } {
  const fanId = onlineChatId(input.fanId);
  if (!fanId) return { ok: false, reason: "Sin datos" };
  const reply = input.replyToMessageId ?? null;
  if (reply != null && !/^\d{1,18}$/.test(reply)) return { ok: false, reason: "Sin datos" };
  if (input.priceCents != null && input.priceCents > 0) return { ok: false, reason: PPV_NEEDS_MEDIA };
  const text = input.text.replace(/\s+/g, " ").trim();
  const price = input.priceCents != null && input.priceCents > 0 ? input.priceCents / 100 : 0;
  return {
    ok: true,
    path: onlineMessagePath(fanId),
    body: onlineMessageBody({ text, mediaIds: [], price, replyToMessageId: reply }),
  };
}

export async function deliverTextReplyPost(input: {
  fanId: string;
  text: string;
  priceCents: number | null;
  replyToMessageId?: string | null;
  dryRun: boolean;
  request: (path: string, body: ReturnType<typeof onlineMessageBody>) => Promise<{ status: number; json: unknown; retryAfterMs: number; errorText?: string }>;
  log?: (line: string) => void;
}): Promise<{ messageId: string | null; reason: string | null; dryRun: boolean }> {
  const built = buildTextReplyPost(input);
  if (!built.ok) return { messageId: null, reason: built.reason, dryRun: false };
  if (input.dryRun) return { messageId: null, reason: "Envío en seco", dryRun: true };
  let response: { status: number; json: unknown; retryAfterMs: number; errorText?: string };
  try {
    response = await input.request(built.path, built.body);
  } catch {
    // El POST pudo salir (corte, tiempo agotado): no se sabe si llegó. No se reintenta.
    return { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
  }
  if (response.status === 429 || response.retryAfterMs > 0) {
    (input.log ?? console.info)(`[fanlink:send] texto rechazado ${rejectLogLine(response.status, response.errorText)}`);
    return { messageId: null, reason: "OnlyFans respondió 429", dryRun: false };
  }
  if (response.status >= 500) {
    (input.log ?? console.info)(`[fanlink:send] texto rechazado ${rejectLogLine(response.status, response.errorText)}`);
    return { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
  }
  if (response.status < 200 || response.status >= 300) {
    (input.log ?? console.info)(`[fanlink:send] texto rechazado ${rejectLogLine(response.status, response.errorText)}`);
    return { messageId: null, reason: friendlyOfReason(rejectReason(response.errorText) ?? "No se envió"), dryRun: false };
  }
  const messageId = textReplyIdOf(response.json);
  if (!messageId) return { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
  return { messageId, reason: null, dryRun: false };
}

function textReplyIdOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const direct = (value as Record<string, unknown>).id;
  if (typeof direct === "number" && Number.isFinite(direct)) return String(Math.trunc(direct));
  if (typeof direct === "string" && /^\d{1,18}$/.test(direct.trim())) return direct.trim();
  return null;
}

export function cancelOnlineBroadcast(batchId: string, userId: string, creatorId: string): boolean {
  const live = batches.get(batchId);
  if (!live || live.userId !== userId || live.creatorId !== creatorId) return false;
  live.controller.abort();
  return true;
}

/** El ritmo espera fuera del mutex. El mutex solo cubre cada POST. */
export function sendOnlineBroadcast(input: OnlineBroadcastInput): Promise<OnlineBroadcastResult> {
  const key = input.account.accountId || input.account.creatorId || "cuenta";
  return runOnlineBroadcast(input, key);
}

async function runOnlineBroadcast(input: OnlineBroadcastInput, key: string): Promise<OnlineBroadcastResult> {
  if (!parseOnlineBatchId(input.batchId)) return emptyOnlineBroadcast("Sin datos");
  const refusal = refuseOnlineBroadcast(input);
  if (refusal) return emptyOnlineBroadcast(refusal);
  const picked = onlineRecipients(input.requested, input.online);
  const results: OnlineSendRow[] = [];
  for (const fanKey of picked.offline) {
    results.push({ fanKey, status: "fallido", reason: "Ya no está en línea" });
  }
  if (picked.send.length === 0) {
    return { ...emptyOnlineBroadcast(picked.offline.length > 0 ? "Ya no está en línea" : "Nadie en línea"), results };
  }
  const controller = new AbortController();
  const creatorId = input.account.creatorId ?? "";
  batches.set(input.batchId, { controller, creatorId, userId: input.userId });
  const text = input.text.replace(/\s+/g, " ").trim();
  const price = input.priceCents != null && input.priceCents > 0 ? input.priceCents / 100 : 0;
  const mediaIds = input.mediaIds.filter((id) => Number.isSafeInteger(id) && id > 0);
  let consent = input.consentAccepted === true;
  let posted = 0;
  let stopped = false;
  let retryAfter: number | null = null;
  let reason: string | null = picked.capped ? `Tope de ${ONLINE_FAN_CAP}` : null;
  try {
    const queue = picked.send;
    for (let index = 0; index < queue.length; index += 1) {
      const fanKey = queue[index] ?? "";
      if (controller.signal.aborted) {
        noteRest(queue.slice(index), results, "Cancelado");
        reason = "Cancelado";
        break;
      }
      const chatId = onlineChatId(fanKey);
      if (!chatId) {
        results.push({ fanKey, status: "fallido", reason: "Sin datos" });
        continue;
      }
      const claimed = await input.claim(fanKey);
      if (claimed.state === "enviado") {
        results.push({ fanKey, status: "enviado", reason: null });
        continue;
      }
      if (claimed.state === "comprobar") {
        results.push({ fanKey, status: "fallido", reason: "Hay que comprobar si salió" });
        continue;
      }
      const path = onlineMessagePath(chatId);
      let response: Response;
      try {
        response = await postWhenPaced(input, key, path, mediaIds, price, text, controller.signal, consent);
        if (!consent && mediaIds.length > 0 && input.onConsentRequired && response.status === 400 && isConsentRejected(await response.clone().text().catch(() => ""))) {
          consent = true;
          input.onConsentRequired();
          response = await postWhenPaced(input, key, path, mediaIds, price, text, controller.signal, true);
        }
      } catch (error) {
        if (error instanceof AmbiguousOnlineSend) {
          results.push({ fanKey, status: "fallido", reason: ONLINE_STALE_REASON });
          continue;
        }
        const why = controller.signal.aborted ? "Cancelado" : "No se pudo leer.";
        await input.finish(claimed.id, "fallido", null, why);
        results.push({ fanKey, status: "fallido", reason: why });
        if (controller.signal.aborted) {
          noteRest(queue.slice(index + 1), results, "Cancelado");
          reason = "Cancelado";
          break;
        }
        continue;
      }
      if (response.status === 429) {
        retryAfter = retryAfterSeconds(response);
        stopped = true;
        await input.finish(claimed.id, "fallido", null, "OnlyFans pide esperar.");
        results.push({ fanKey, status: "fallido", reason: "OnlyFans pide esperar." });
        noteRest(queue.slice(index + 1), results, "OnlyFans pide esperar.");
        reason = "OnlyFans pide esperar.";
        break;
      }
      if (!response.ok) {
        await input.finish(claimed.id, "fallido", null, "No se pudo leer.");
        results.push({ fanKey, status: "fallido", reason: "No se pudo leer." });
        continue;
      }
      const messageId = await messageIdOf(response);
      posted += 1;
      await input.finish(claimed.id, "enviado", messageId, null);
      results.push({ fanKey, status: "enviado", reason: null });
    }
  } finally {
    batches.delete(input.batchId);
  }
  const failed = results.some((row) => row.status === "fallido");
  return {
    posted,
    results,
    stopped,
    retryAfter,
    reason: reason ?? (failed ? "Hay fans que no recibieron el mensaje." : null),
    cap: ONLINE_FAN_CAP,
  };
}

async function postWhenPaced(
  input: OnlineBroadcastInput,
  key: string,
  path: string,
  mediaIds: number[],
  price: number,
  text: string,
  signal: AbortSignal,
  consent: boolean,
): Promise<Response> {
  const limiter = input.limiter ?? sharedSendLimiter;
  return limiter.run(key, async () => {
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    return withAccountApiUi(key, async () => {
      const now = input.now();
      try {
        return await input.fetch(`https://onlyfans.com${path}`, {
          method: "POST",
          headers: {
            ...signedHeaders(input.rules, path, input.auth, now),
            "content-type": "application/json",
          },
          body: JSON.stringify(onlineMessageBody({ text, mediaIds, price, releaseForms: input.releaseForms, consentAccepted: consent })),
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        });
      } catch {
        throw new AmbiguousOnlineSend();
      }
    });
  }, {
    perMinute: sendPerMinute(input.env.FANLINK_SEND_PER_MINUTE),
    minGapMs: onlineSendGapMs(sendPerMinute(input.env.FANLINK_SEND_PER_MINUTE)),
    now: input.now,
    sleep: async (ms) => {
      if (signal.aborted) throw new DOMException("aborted", "AbortError");
      await input.sleep(ms);
      if (signal.aborted) throw new DOMException("aborted", "AbortError");
    },
  });
}

function noteRest(fanKeys: readonly string[], results: OnlineSendRow[], why: string): void {
  for (const fanKey of fanKeys) results.push({ fanKey, status: "fallido", reason: why });
}

async function messageIdOf(response: Response): Promise<string | null> {
  try {
    const body = await readJsonBody(response);
    if (!body || typeof body !== "object") return null;
    const id = (body as Record<string, unknown>).id;
    if (typeof id === "number" && Number.isFinite(id)) return String(id);
    if (typeof id === "string" && id.trim()) return id.trim().slice(0, 40);
    return null;
  } catch {
    return null;
  }
}

function retryAfterSeconds(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds);
}
