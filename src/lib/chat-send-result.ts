import { chatterReason } from "./chat-send-session.ts";

/** Motivo para el chatter si la petición viene de otra página. Sin jerga técnica. */
export const CROSS_SITE_REASON = "No se puede enviar desde otra página. Recarga e inténtalo de nuevo.";
export const UNAUTHORIZED_REASON = "Tu sesión ha caducado. Vuelve a entrar.";

/** Resultado tipado cuando la server fn captura un 4xx y no lanza. */
export type ChatSendRejected = {
  sent: false;
  rejected: true;
  reason: string;
  httpStatus: number;
  messageId: string | null;
};

export type ChatSendViewResult = {
  sent: boolean;
  reason: string | null;
  messageId: string | null;
  rejected?: true;
  httpStatus?: number;
};

export function isChatSendRejected(
  result: ChatSendViewResult | ChatSendRejected,
): result is ChatSendRejected {
  return result.rejected === true;
}

export function isCrossSiteMessage(message: string): boolean {
  return message === CROSS_SITE_REASON || /cross-site request blocked/i.test(message);
}

/** El cliente parsea un Error del middleware: `[401] Unauthorized`. */
export const TAGGED_STATUS = /^\[(\d{3})\]\s*(.*)$/;

export function parseTaggedStatus(message: string): { status: number; rest: string } | null {
  const match = message.match(TAGGED_STATUS);
  if (!match) return null;
  return { status: Number(match[1]), rest: match[2] };
}

export function friendlyReason(status: number, message: string): string {
  const cleaned = chatterReason(message);
  if (
    cleaned
    && cleaned !== "No se envió"
    && cleaned !== "Unauthorized"
    && !looksTechnical(cleaned)
  ) {
    return cleaned;
  }
  if (status === 401) return UNAUTHORIZED_REASON;
  if (isCrossSiteMessage(message) || isCrossSiteMessage(cleaned)) return CROSS_SITE_REASON;
  if (status === 403) return "No tienes permiso para enviar.";
  if (status === 409) return "Pendiente de confirmar";
  if (status === 429) return "Espera un momento y vuelve a intentarlo.";
  if (status === 404) return "No se encontró el envío.";
  return "No se pudo enviar.";
}

/**
 * Un motivo en español para el chatter no es jerga técnica.
 * El texto de CrossSiteRequestError no debe filtrarse.
 */
export function looksTechnical(text: string): boolean {
  if (isCrossSiteMessage(text)) return false;
  return /https?:\/\/|ECONN|EPIPE|ETIMEDOUT|socket hang|fetch failed|Failed to fetch|status=\d|HTTP\s*\d|TypeError|Unauthorized|at\s+\S+\s+\(|\{\s*"|null is not/i.test(text);
}
