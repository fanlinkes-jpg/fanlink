import assert from "node:assert/strict";
import { test } from "node:test";
import { chatSendFromThrown, createChatSendTransport, runChatSendTransport } from "./chat-send-transport.ts";
import type { OutboundSend } from "./send-queue.ts";

const job: OutboundSend = {
  clientId: "id-1",
  creatorId: "c-1",
  threadKey: "hilo",
  fanKey: "7",
  body: "hola",
  priceCents: null,
  priceLabel: null,
  vault: [],
  tagHandle: null,
  at: 1,
  state: "sending",
  messageId: null,
  reason: null,
};

function withStatus(status: number, message: string, name?: string): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  if (name) error.name = name;
  return error;
}

test("un 4xx con motivo pasa a error claro, no a Pendiente", () => {
  const cases: Array<{ error: unknown; reason: string }> = [
    { error: withStatus(401, "Unauthorized", "UnauthorizedError"), reason: "Tu sesión ha caducado. Vuelve a entrar." },
    { error: withStatus(403, "No tienes permiso para escribir.", "WorkspaceAccessError"), reason: "No tienes permiso para escribir." },
    { error: withStatus(400, "clientId no válido", "WorkspaceAccessError"), reason: "clientId no válido" },
    { error: withStatus(409, "No se puede reenviar", "OutboundClaimError"), reason: "No se puede reenviar" },
    { error: withStatus(403, "HTTP 403 at sendChatMessage"), reason: "No tienes permiso para enviar." },
  ];
  for (const item of cases) {
    const result = chatSendFromThrown(item.error);
    assert.equal(result.sent, false, String(item.reason));
    assert.equal(result.reason, item.reason, String((item.error as Error).message));
    assert.equal(result.messageId, null);
  }
});

test("un corte sin respuesta (fetch, abort, timeout) queda Pendiente de confirmar", () => {
  const abort = new Error("This operation was aborted");
  abort.name = "AbortError";
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  const failed = new Error("fetch failed");
  const browser = new TypeError("Failed to fetch");
  for (const error of [abort, timeout, failed, browser, new Error("socket hang up")]) {
    const result = chatSendFromThrown(error);
    assert.equal(result.reason, "Pendiente de confirmar", error.message);
  }
});

test("un 5xx queda Pendiente porque el POST pudo salir", () => {
  assert.equal(chatSendFromThrown(withStatus(502, "Bad Gateway")).reason, "Pendiente de confirmar");
});

test("runChatSendTransport aplica la misma regla al lanzar el envío", async () => {
  const denied = await runChatSendTransport(job, async () => {
    throw withStatus(403, "No es tuyo", "OutboundClaimError");
  });
  assert.deepEqual(denied, { sent: false, reason: "No es tuyo", messageId: null });

  const cut = await runChatSendTransport(job, async () => {
    throw new Error("fetch failed");
  });
  assert.deepEqual(cut, { sent: false, reason: "Pendiente de confirmar", messageId: null });

  const ok = await createChatSendTransport(async () => ({ sent: true, reason: null, messageId: "m-1" }))(job);
  assert.deepEqual(ok, { sent: true, reason: null, messageId: "m-1" });
});
