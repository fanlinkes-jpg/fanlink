import { chatterReason, type SendTransport, type SendTransportResult } from "./chat-send-session.ts";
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
}) => Promise<{ sent: boolean; reason: string | null; messageId: string | null }>;

/**
 * Un corte, timeout o abort no es un rechazo de OnlyFans: el POST pudo salir.
 * Queda «Pendiente de confirmar» y no se reintenta, para no duplicar.
 * Una respuesta HTTP definitiva (4xx con motivo) sí pasa a error, con un
 * motivo claro y sin jerga técnica para el chatter.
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
    return { sent: result.sent, reason: result.reason, messageId: result.messageId };
  } catch (error) {
    return chatSendFromThrown(error);
  }
}

const NAMED_CLIENT_ERRORS = new Set([
  "UnauthorizedError",
  "OutboundClaimError",
  "WorkspaceAccessError",
  "CrossSiteRequestError",
]);

const STATUS_REASON: Record<number, string> = {
  400: "No se pudo enviar.",
  401: "Tu sesión ha caducado. Vuelve a entrar.",
  403: "No tienes permiso para enviar.",
  404: "No se encontró el envío.",
  409: "Este envío ya no se puede repetir.",
  429: "Espera un momento y vuelve a intentarlo.",
};

/** Clasifica una excepción del transporte: 4xx con motivo a error; corte sin respuesta a Pendiente. */
export function chatSendFromThrown(error: unknown): SendTransportResult {
  if (isCutWithoutResponse(error)) {
    return { sent: false, reason: "Pendiente de confirmar", messageId: null };
  }
  const status = httpStatusOf(error);
  if (status != null && status >= 500) {
    return { sent: false, reason: "Pendiente de confirmar", messageId: null };
  }
  if ((status != null && status >= 400 && status < 500) || isNamedClientError(error)) {
    return { sent: false, reason: friendlyHttpReason(status, messageOf(error)), messageId: null };
  }
  return { sent: false, reason: "Pendiente de confirmar", messageId: null };
}

function isCutWithoutResponse(error: unknown): boolean {
  const name = nameOf(error);
  if (name === "AbortError" || name === "TimeoutError") return true;
  const text = messageOf(error);
  return /fetch failed|Failed to fetch|networkerror|network error|socket hang up|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|The operation was aborted|This operation was aborted|aborted due to timeout/i.test(text);
}

function isNamedClientError(error: unknown): boolean {
  return NAMED_CLIENT_ERRORS.has(nameOf(error));
}

function httpStatusOf(error: unknown): number | null {
  if (typeof Response !== "undefined" && error instanceof Response) {
    return Number.isFinite(error.status) ? error.status : null;
  }
  if (!error || typeof error !== "object") return null;
  const record = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  for (const value of [record.status, record.statusCode, record.response?.status]) {
    const status = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (Number.isFinite(status) && status >= 100) return status;
  }
  return null;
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

function friendlyHttpReason(status: number | null, message: string): string {
  const cleaned = chatterReason(message);
  if (cleaned && cleaned !== "No se envió" && cleaned !== "Unauthorized" && !looksTechnical(cleaned)) {
    return cleaned;
  }
  if (status != null && STATUS_REASON[status]) return STATUS_REASON[status];
  return "No se pudo enviar.";
}

function looksTechnical(text: string): boolean {
  return /https?:\/\/|ECONN|EPIPE|ETIMEDOUT|socket hang|fetch failed|Failed to fetch|status=\d|HTTP\s*\d|TypeError|Unauthorized|at\s+\S+\s+\(|\{\s*"|null is not/i.test(text);
}
