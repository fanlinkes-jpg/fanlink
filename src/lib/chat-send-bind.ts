import { sendChatMessage } from "@/lib/of-sessions";
import { chatSendSession } from "@/lib/chat-send-session";
import { createChatSendTransport, type ChatSendFn } from "./chat-send-transport.ts";

export { createChatSendTransport, runChatSendTransport, type ChatSendFn } from "./chat-send-transport.ts";

/** El transporte no vive en Mensajes: salir de la sección no lo deja congelado. */
export function installChatSendTransport(send?: ChatSendFn): void {
  chatSendSession.setTransport(createChatSendTransport(send ?? (sendChatMessage as ChatSendFn)));
}
