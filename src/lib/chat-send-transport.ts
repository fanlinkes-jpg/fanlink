import type { SendTransport, SendTransportResult } from "./chat-send-session.ts";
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
  } catch {
    return { sent: false, reason: "Pendiente de confirmar", messageId: null };
  }
}
