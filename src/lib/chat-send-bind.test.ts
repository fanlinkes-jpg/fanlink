import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DUPLICATE_IN_FLIGHT_REASON } from "./chat-send-result.ts";
import { createChatSendTransport } from "./chat-send-transport.ts";
import { createChatSendSession, type ComposerSend } from "./chat-send-session.ts";
import { pendingBubbleActions } from "./send-queue.ts";

/** sendDeadline y el tope de vuelo hacen unref: sin un handle referenciado, node:test cancela el archivo. */
const keepEventLoop = setTimeout(() => undefined, 120_000);
after(() => clearTimeout(keepEventLoop));


const draft: ComposerSend = {
  body: "hola",
  creatorId: "c-1",
  threadKey: "hilo",
  fanKey: "7",
  priceCents: null,
  priceLabel: null,
  vault: [],
};

test("si el transporte real lanza, queda Pendiente de confirmar y no se reintenta", async () => {
  const throws = async () => {
    throw new Error("socket hang up");
  };
  const session = createChatSendSession({
    uuid: () => "id-1",
    transport: createChatSendTransport(throws),
    waitMs: 20,
  });
  session.submit({ ...draft, realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "awaiting");
  assert.equal(session.getJobs()[0]?.reason, "Pendiente de confirmar");
  const actions = pendingBubbleActions(
    { status: "pending", errorReason: "Pendiente de confirmar", authorId: "yo" },
    "yo",
    "owner",
  );
  assert.equal(actions.retry, false);
  assert.equal(actions.review, true);
});

test("un timeout o abort del transporte real también queda Pendiente, sin reintentar", async () => {
  for (const message of ["The operation was aborted due to timeout", "This operation was aborted"]) {
    const session = createChatSendSession({
      uuid: () => "id-1",
      transport: createChatSendTransport(async () => {
        const error = new Error(message);
        error.name = message.includes("timeout") ? "TimeoutError" : "AbortError";
        throw error;
      }),
      waitMs: 20,
    });
    session.submit({ ...draft, realSend: true, now: 1_000 });
    await session.whenIdle();
    assert.equal(session.getJobs()[0]?.state, "awaiting", message);
    assert.equal(session.getJobs()[0]?.reason, "Pendiente de confirmar", message);
    assert.equal(
      pendingBubbleActions(
        { status: "pending", errorReason: session.getJobs()[0]?.reason ?? null, authorId: "yo" },
        "yo",
        "owner",
      ).retry,
      false,
    );
  }
});

test("un rechazo explícito de OnlyFans sigue yendo a error con el motivo", async () => {
  const session = createChatSendSession({
    uuid: () => "id-1",
    transport: createChatSendTransport(async () => ({ sent: false, reason: "OnlyFans dice: Wrong price", messageId: null })),
    waitMs: 20,
  });
  session.submit({ ...draft, realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "error");
  assert.equal(session.getJobs()[0]?.reason, "OnlyFans dice: Wrong price");
});

test("un 4xx tipado de la server fn pasa a error con el motivo, no a Pendiente", async () => {
  const session = createChatSendSession({
    uuid: () => "id-1",
    transport: createChatSendTransport(async () => ({
      sent: false,
      rejected: true,
      reason: "No tienes permiso para escribir.",
      httpStatus: 403,
      messageId: null,
    })),
    waitMs: 20,
  });
  session.submit({ ...draft, realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "error");
  assert.equal(session.getJobs()[0]?.reason, "No tienes permiso para escribir.");
  const actions = pendingBubbleActions(
    { status: "error", errorReason: session.getJobs()[0]?.reason ?? null, authorId: "yo" },
    "yo",
    "owner",
  );
  assert.equal(actions.retry, true);
  assert.equal(actions.review, false);
});

test("un [401] Unauthorized del middleware, ya serializado, pasa a error en español", async () => {
  const session = createChatSendSession({
    uuid: () => "id-1",
    transport: createChatSendTransport(async () => {
      throw new Error("[401] Unauthorized");
    }),
    waitMs: 20,
  });
  session.submit({ ...draft, realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "error");
  assert.equal(session.getJobs()[0]?.reason, "Tu sesión ha caducado. Vuelve a entrar.");
});

test("un 409 de ya enviado se marca enviado; un busy o sellado se pinta pendiente, sin Reintentar", async () => {
  let posts = 0;
  const session = createChatSendSession({
    uuid: () => "id-1",
    transport: createChatSendTransport(async () => {
      posts += 1;
      return { sent: false, rejected: true, reason: "Ya salió", httpStatus: 409, messageId: "of-9" };
    }),
    waitMs: 20,
  });
  session.submit({ ...draft, realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "sent");
  assert.equal(session.getJobs()[0]?.messageId, "of-9");
  assert.equal(posts, 1);

  const busy = createChatSendSession({
    uuid: () => "id-2",
    transport: createChatSendTransport(async () => {
      posts += 1;
      return { sent: false, rejected: true, reason: "Pendiente de confirmar", httpStatus: 409, messageId: null };
    }),
    waitMs: 20,
  });
  busy.submit({ ...draft, realSend: true, now: 2_000 });
  await busy.whenIdle();
  assert.equal(busy.getJobs()[0]?.state, "awaiting");
  assert.equal(busy.getJobs()[0]?.reason, "Pendiente de confirmar");
  assert.equal(busy.getJobs()[0]?.retryable, false);
  const before = posts;
  busy.retry("id-2");
  await busy.whenIdle();
  assert.equal(posts, before, "no se reintenta un envío busy/409");
  assert.equal(busy.getJobs()[0]?.state, "awaiting");
});

test("un 409 de conflicto pasa a error claro, sin Reintentar ni Pendiente", async () => {
  let posts = 0;
  const session = createChatSendSession({
    uuid: () => "id-3",
    transport: createChatSendTransport(async () => {
      posts += 1;
      return {
        sent: false,
        rejected: true,
        reason: "Este envío no corresponde a este hilo.",
        httpStatus: 409,
        messageId: null,
      };
    }),
    waitMs: 20,
  });
  session.submit({ ...draft, realSend: true, now: 3_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "error");
  assert.equal(session.getJobs()[0]?.reason, "Este envío no corresponde a este hilo.");
  assert.equal(session.getJobs()[0]?.retryable, false);
  const before = posts;
  session.retry("id-3");
  await session.whenIdle();
  assert.equal(posts, before, "no se reintenta un 409 de conflicto");
});

test("un 409 de envío igual en curso pasa a error claro, sin Reintentar ni Pendiente", async () => {
  let posts = 0;
  const session = createChatSendSession({
    uuid: () => "id-4",
    transport: createChatSendTransport(async () => {
      posts += 1;
      return {
        sent: false,
        rejected: true,
        reason: DUPLICATE_IN_FLIGHT_REASON,
        httpStatus: 409,
        messageId: null,
      };
    }),
    waitMs: 20,
  });
  session.submit({ ...draft, realSend: true, now: 4_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "error");
  assert.equal(session.getJobs()[0]?.reason, DUPLICATE_IN_FLIGHT_REASON);
  assert.equal(session.getJobs()[0]?.retryable, false);
  const before = posts;
  session.retry("id-4");
  await session.whenIdle();
  assert.equal(posts, before, "no se reintenta un envío igual en curso");
});
