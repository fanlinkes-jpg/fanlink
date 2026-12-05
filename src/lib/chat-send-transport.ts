import { type SendTransport, type SendTransportResult } from "./chat-send-session.ts";
import {
  CROSS_SITE_REASON,
  UNAUTHORIZED_REASON,
  friendlyReason,
  isChatSendRejected,
  isCrossSiteMessage,
  looksTechnical,
  parseTaggedStatus,
  type ChatSendViewResult,
} from "./chat-send-result.ts";
import type { OutboundSend } from "./send-queue.ts";

export type ChatSendFn = (input: {
  data: {
    creatorId: string;
    fanKey: string | null;
    threadKey: string;
    body: string;
    priceCents: number | null;
    vaultItemIds?: string[];
    previewIds?: string[];
    tagHandle?: string | null;
    clientId?: string;
    replyToMessageId?: string | null;
  };
}) => Promise<ChatSendViewResult>;

/**
 * Un corte, timeout o abort no es un rechazo de OnlyFans: el POST pudo salir.
 * Queda «Pendiente de confirmar» y no se reintenta, para no duplicar.
 * Una respuesta HTTP definitiva (4xx con motivo) sí pasa a error, con un
 * motivo claro y sin jerga técnica para el chatter.
 *
 * TanStack Start serializa los Error lanzados solo con `message` (ShallowErrorPlugin).
 * WorkspaceAccessError y OutboundClaimError se devuelven tipados
 * ({ sent:false, rejected:true, reason, httpStatus }). El 401 y el CrossSite
 * del middleware llegan como `[status] mensaje`, que el cliente parsea con
 * /^\\[(\\d{3})\\]/.
 */
export function createChatSendTransport(send: ChatSendFn): SendTransport {
  return async (job) => runChatSendTransport(job, send);
}

export async function runChatSendTransport(
  job: OutboundSend,
  send: ChatSendFn,
): Promise<SendTransportResult> {
  try {
    const result = await send({
      data: {
        creatorId: job.creatorId,
        fanKey: job.fanKey,
        threadKey: job.threadKey,
        body: job.body,
        priceCents: job.priceCents,
        vaultItemIds: job.vault.map((item) => item.id),
        previewIds: job.priceCents != null && job.priceCents > 0
          ? job.vault.filter((item) => item.free === true).map((item) => item.id)
          : [],
        tagHandle: job.tagHandle,
        clientId: job.clientId,
        replyToMessageId: job.replyToMessageId ?? null,
      },
    });
    return chatSendFromClientResult(result);
  } catch (error) {
    return chatSendFromThrown(error);
  }
}

export function chatSendFromClientResult(result: ChatSendViewResult): SendTransportResult {
  if (isChatSendRejected(result)) {
    if (result.httpStatus === 409) {
      if (result.messageId || result.reason === "Ya salió") {
        return { sent: true, reason: null, messageId: result.messageId, retry: false };
      }
      if (result.reason === "Pendiente de confirmar") {
        return { sent: false, reason: "Pendiente de confirmar", messageId: null, retry: false };
      }
      return {
        sent: false,
        reason: result.reason || "Este envío ya no se puede repetir.",
        messageId: null,
        retry: false,
      };
    }
    return {
      sent: false,
      reason: friendlyReason(result.httpStatus, result.reason),
      messageId: result.messageId,
    };
  }
  return { sent: result.sent, reason: result.reason, messageId: result.messageId };
}

/**
 * Clasifica una excepción del transporte. Los cortes sin respuesta van a
 * Pendiente. Un Error del middleware llega como `[401] Unauthorized` o
 * `[403] …` tras ShallowErrorPlugin; se parsea con /^\\[(\\d{3})\\]/.
 */
export function chatSendFromThrown(error: unknown): SendTransportResult {
  if (typeof Response !== "undefined" && error instanceof Response) {
    if (error.status === 403) {
      return { sent: false, reason: CROSS_SITE_REASON, messageId: null, retry: false };
    }
    if (error.status === 401) {
      return { sent: false, reason: UNAUTHORIZED_REASON, messageId: null };
    }
    if (error.status >= 500) {
      return { sent: false, reason: "Pendiente de confirmar", messageId: null };
    }
  }
  if (isCutWithoutResponse(error)) {
    return { sent: false, reason: "Pendiente de confirmar", messageId: null };
  }
  const message = messageOf(error);
  const tagged = parseTaggedStatus(message);
  if (tagged) {
    if (tagged.status >= 500) {
      return { sent: false, reason: "Pendiente de confirmar", messageId: null };
    }
    if (tagged.status >= 400) {
      return {
        sent: false,
        reason: reasonFromTagged(tagged.status, tagged.rest),
        messageId: null,
        ...(tagged.status === 409 || tagged.status === 403 ? { retry: false } : {}),
      };
    }
  }
  if (message === "Unauthorized") {
    return { sent: false, reason: UNAUTHORIZED_REASON, messageId: null };
  }
  if (isCrossSiteMessage(message)) {
    return { sent: false, reason: CROSS_SITE_REASON, messageId: null, retry: false };
  }
  return { sent: false, reason: "Pendiente de confirmar", messageId: null };
}

function reasonFromTagged(status: number, rest: string): string {
  if (status === 401 || rest === "Unauthorized") return UNAUTHORIZED_REASON;
  if (isCrossSiteMessage(rest) || rest === "Forbidden") return CROSS_SITE_REASON;
  const cleaned = rest.trim();
  if (cleaned && cleaned !== "No se envió" && cleaned !== "Unauthorized" && !looksTechnical(cleaned)) {
    return cleaned;
  }
  return friendlyReason(status, rest);
}

function isCutWithoutResponse(error: unknown): boolean {
  const name = nameOf(error);
  if (name === "AbortError" || name === "TimeoutError") return true;
  const text = messageOf(error);
  return /fetch failed|Failed to fetch|networkerror|network error|socket hang up|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|The operation was aborted|This operation was aborted|aborted due to timeout/i.test(text);
}

function nameOf(error: unknown): string {
  if (error && typeof error === "object" && "name" in error && typeof error.name === "string") return error.name;
  return "";
}

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return "";
}
