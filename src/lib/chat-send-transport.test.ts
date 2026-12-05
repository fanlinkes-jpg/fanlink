import assert from "node:assert/strict";
import { test } from "node:test";
import { fromCrossJSON, toCrossJSONAsync } from "seroval";
import { createDefaultSerovalPlugins } from "@tanstack/router-core/ssr/client";
import { WorkspaceAccessError } from "./access-policy.ts";
import { tagHttpStatusError } from "./auth/middleware.ts";
import { rejectedChatSend } from "../../server/of-sessions/send/chat-message.ts";
import { OutboundClaimError } from "../../server/of-sessions/send/chat-message.ts";
import {
  CROSS_SITE_BLOCKED_REASON,
  CROSS_SITE_REASON,
  UNAUTHORIZED_REASON,
  DUPLICATE_IN_FLIGHT_REASON,
  looksTechnical,
  parseTaggedStatus,
} from "./chat-send-result.ts";
import { chatSendFromClientResult, chatSendFromThrown, createChatSendTransport, runChatSendTransport } from "./chat-send-transport.ts";
import type { OutboundSend } from "./send-queue.ts";

class UnauthorizedError extends Error {
  readonly status = 401;
  constructor() {
    super("Unauthorized");
    this.name = "UnauthorizedError";
  }
}

class CrossSiteRequestError extends Error {
  readonly status = 403;
  constructor() {
    super(CROSS_SITE_BLOCKED_REASON);
    this.name = "CrossSiteRequestError";
  }
}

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

async function startRoundTrip<T>(value: T): Promise<T> {
  const plugins = createDefaultSerovalPlugins();
  const encoded = await toCrossJSONAsync(value, { plugins, refs: new Map() });
  return fromCrossJSON(JSON.parse(JSON.stringify(encoded)), { plugins, refs: new Map() }) as T;
}

function thrownTagged(error: unknown): Error {
  try {
    tagHttpStatusError(error);
  } catch (thrown) {
    if (thrown instanceof Error) return thrown;
    throw thrown;
  }
}

test("ShallowErrorPlugin de TanStack Start solo conserva el message: se pierde name y status", async () => {
  const error = new WorkspaceAccessError("No tienes permiso para escribir.");
  const back = await startRoundTrip(error);
  assert.equal(back instanceof Error, true);
  assert.equal(back.name, "Error");
  assert.equal((back as Error & { status?: number }).status, undefined);
  assert.equal(back.message, "No tienes permiso para escribir.");
});

test("el resultado tipado de la server fn sobrevive la serialización real y pasa a error con motivo", async () => {
  const encoded = rejectedChatSend(new WorkspaceAccessError("No tienes permiso para escribir."));
  assert.deepEqual(encoded, {
    sent: false,
    rejected: true,
    reason: "No tienes permiso para escribir.",
    httpStatus: 403,
    messageId: null,
  });
  const back = await startRoundTrip(encoded);
  const result = chatSendFromClientResult(back!);
  assert.equal(result.sent, false);
  assert.equal(result.reason, "No tienes permiso para escribir.");
  assert.notEqual(result.reason, "Pendiente de confirmar");
});

test("un 401 del middleware llega como [401] Unauthorized tras ShallowErrorPlugin", async () => {
  const tagged = thrownTagged(new UnauthorizedError());
  assert.equal(tagged.message, "[401] Unauthorized");
  const back = await startRoundTrip(tagged);
  assert.equal(back.name, "Error");
  assert.equal(back.message, "[401] Unauthorized");
  assert.equal(parseTaggedStatus(back.message)?.status, 401);
  const result = chatSendFromThrown(back);
  assert.equal(result.sent, false);
  assert.equal(result.reason, UNAUTHORIZED_REASON);
  assert.notEqual(result.reason, "Pendiente de confirmar");
});

test("un CrossSite del middleware llega etiquetado y se muestra en español; looksTechnical no lo filtra", async () => {
  assert.equal(looksTechnical(CROSS_SITE_REASON), false);
  const tagged = thrownTagged(new CrossSiteRequestError());
  assert.equal(tagged.message, `[403] ${CROSS_SITE_BLOCKED_REASON}`);
  const back = await startRoundTrip(tagged);
  const result = chatSendFromThrown(back);
  assert.equal(result.reason, CROSS_SITE_REASON);
  assert.equal(/cross-site|Forbidden|blocked/i.test(result.reason ?? ""), false);
  assert.notEqual(result.reason, "Pendiente de confirmar");
});

test("un 409 already_sent serializado se trata como enviado; un 409 sellado o busy no ofrece reintento", async () => {
  const sent = await startRoundTrip(rejectedChatSend(new OutboundClaimError(409, "No se puede reenviar", {
    code: "already_sent",
    messageId: "of-9",
  }))!);
  const asSent = chatSendFromClientResult(sent);
  assert.equal(asSent.sent, true);
  assert.equal(asSent.messageId, "of-9");

  const sealed = await startRoundTrip(rejectedChatSend(new OutboundClaimError(409, "No se puede reenviar", { code: "sealed" }))!);
  const asSealed = chatSendFromClientResult(sealed);
  assert.equal(asSealed.sent, false);
  assert.equal(asSealed.retry, false);
  assert.equal(asSealed.reason, "Este envío ya no se puede repetir.");

  const conflict = await startRoundTrip(rejectedChatSend(new OutboundClaimError(409, "No se puede reenviar", { code: "conflict" }))!);
  const asConflict = chatSendFromClientResult(conflict);
  assert.equal(asConflict.sent, false);
  assert.equal(asConflict.retry, false);
  assert.equal(asConflict.reason, "Este envío no corresponde a este hilo.");
  assert.notEqual(asConflict.reason, "Pendiente de confirmar");

  const busy = chatSendFromClientResult({
    sent: false,
    rejected: true,
    reason: "Pendiente de confirmar",
    httpStatus: 409,
    messageId: null,
  });
  assert.equal(busy.sent, false);
  assert.equal(busy.retry, false);
  assert.equal(busy.reason, "Pendiente de confirmar");

  const duplicate = chatSendFromClientResult({
    sent: false,
    rejected: true,
    reason: DUPLICATE_IN_FLIGHT_REASON,
    httpStatus: 409,
    messageId: null,
  });
  assert.equal(duplicate.sent, false);
  assert.equal(duplicate.retry, false);
  assert.equal(duplicate.reason, DUPLICATE_IN_FLIGHT_REASON);
  assert.notEqual(duplicate.reason, "Pendiente de confirmar");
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

test("un 5xx etiquetado queda Pendiente porque el POST pudo salir", async () => {
  const back = await startRoundTrip(new Error("[502] Bad Gateway"));
  assert.equal(chatSendFromThrown(back).reason, "Pendiente de confirmar");
});

test("runChatSendTransport aplica la misma regla al resultado tipado y al corte", async () => {
  const denied = await runChatSendTransport(job, async () => ({
    sent: false,
    rejected: true,
    reason: "No es tuyo",
    httpStatus: 403,
    messageId: null,
  }));
  assert.deepEqual(denied, { sent: false, reason: "No es tuyo", messageId: null });

  const cut = await runChatSendTransport(job, async () => {
    throw new Error("fetch failed");
  });
  assert.deepEqual(cut, { sent: false, reason: "Pendiente de confirmar", messageId: null });

  const ok = await createChatSendTransport(async () => ({ sent: true, reason: null, messageId: "m-1" }))(job);
  assert.deepEqual(ok, { sent: true, reason: null, messageId: "m-1" });
});

test("el 403 Forbidden de texto plano del CSRF de TanStack Start se pinta en español, no Pendiente", async () => {
  const { createCsrfMiddleware } = await import("@tanstack/react-start");
  const csrf = createCsrfMiddleware();
  const request = new Request("http://127.0.0.1/_serverFn/sendChatMessage", {
    method: "POST",
    headers: { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" },
  });
  const run = csrf.options.server as unknown as (ctx: { request: Request; next: () => Promise<Response> }) => Promise<Response>;
  const response = await run({
    request,
    next: async () => {
      throw new Error("el CSRF no debería dejar pasar la petición");
    },
  });
  assert.equal(response instanceof Response, true, "el middleware devuelve la Response del framework");
  assert.equal(response.status, 403);
  assert.equal((response.headers.get("content-type") ?? "").includes("text/plain"), true);
  const clone = response.clone();
  const textBody = await response.text();
  assert.equal(textBody, "Forbidden");
  // Como hace @tanstack/start-client-core serverFnFetcher: `throw new Error(await response.text())`.
  const fromError = chatSendFromThrown(new Error(textBody));
  assert.equal(fromError.reason, CROSS_SITE_REASON);
  assert.equal(fromError.retry, false);
  assert.notEqual(fromError.reason, "Pendiente de confirmar");
  const fromResponse = chatSendFromThrown(clone);
  assert.equal(fromResponse.reason, CROSS_SITE_REASON);
  assert.equal(fromResponse.retry, false);
});
