import assert from "node:assert/strict";
import { test } from "node:test";
import { chatterReason, createChatSendSession, REAL_SEND_OFF_REASON, SEND_INFLIGHT_MS, SEND_WAIT_MS, sendDeadline, type ComposerSend } from "./chat-send-session.ts";

const draft: ComposerSend = {
  body: "hola",
  creatorId: "c-1",
  threadKey: "hilo",
  fanKey: "7",
  priceCents: 500,
  priceLabel: "$5.00",
  vault: [{ id: "v1", name: "playa" }],
};

test("doble Enter real, mismo cuerpo, es un solo envío", async () => {
  let n = 0;
  const session = createChatSendSession({ uuid: () => `id-${++n}` });
  const calls: string[] = [];
  session.setTransport(async (job) => {
    calls.push(job.clientId);
    return { sent: true, reason: null, messageId: "m-1" };
  });
  const first = session.press({ ...draft, key: "Enter", shiftKey: false, realSend: true, now: 5_000 });
  const second = session.press({ ...draft, key: "Enter", shiftKey: false, realSend: true, now: 5_400 });
  assert.equal(first.action, "queued");
  assert.equal(second.action, "duplicate");
  assert.equal(session.getJobs().length, 1);
  assert.equal(session.getJobs()[0]?.clientId, "id-1");
  assert.equal(session.getJobs()[0]?.priceCents, 500);
  assert.deepEqual(session.getJobs()[0]?.vault, [{ id: "v1", name: "playa" }]);
  await session.whenIdle();
  assert.deepEqual(calls, ["id-1"]);
  assert.equal(session.getJobs()[0]?.state, "sent");
});

test("si el primero falla, el siguiente del hilo sí sale y el otro hilo también", async () => {
  let n = 0;
  const session = createChatSendSession({ uuid: () => `id-${++n}` });
  const sent: string[] = [];
  session.setTransport(async (job) => {
    sent.push(`${job.threadKey}:${job.body}`);
    if (job.body === "uno") return { sent: false, reason: "cayó", messageId: null };
    return { sent: true, reason: null, messageId: "m" };
  });
  session.submit({ ...draft, body: "uno", realSend: true, now: 1_000 });
  session.submit({ ...draft, body: "dos", realSend: true, now: 3_000 });
  session.submit({ ...draft, body: "otro", threadKey: "b", realSend: true, now: 4_000 });
  await session.whenIdle();
  assert.equal(sent.includes("hilo:uno"), true);
  assert.equal(sent.includes("hilo:dos"), true);
  assert.equal(sent.includes("b:otro"), true);
  assert.equal(session.getJobs().find((job) => job.body === "dos")?.state, "sent");
  assert.equal(session.getJobs().find((job) => job.body === "uno")?.state, "error");
});

test("un hold de error (PPV «no enviado») no frena un texto nuevo; un sending no stale sí", async () => {
  let n = 0;
  const session = createChatSendSession({ uuid: () => `id-${++n}` });
  const sent: string[] = [];
  session.setTransport(async (job) => {
    sent.push(job.body);
    return { sent: true, reason: null, messageId: "m" };
  });
  session.setHolds([]);
  session.submit({ ...draft, body: "aqui bb", realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.deepEqual(sent, ["aqui bb"]);
  assert.equal(session.getJobs()[0]?.state, "sent");
  session.reset();
  n = 0;
  sent.length = 0;
  session.setTransport(async (job) => {
    sent.push(job.body);
    return { sent: true, reason: null, messageId: "m" };
  });
  session.setHolds([{ clientId: "en-curso", creatorId: "c-1", threadKey: "hilo" }]);
  session.submit({ ...draft, body: "despues", realSend: true, now: 2_000 });
  await Promise.resolve();
  assert.deepEqual(sent, []);
  assert.equal(session.getJobs()[0]?.state, "queued");
  session.setHolds([]);
  await session.whenIdle();
  assert.deepEqual(sent, ["despues"]);
});

test("la cola vive en memoria, no en localStorage; un sending colgado caduca a pendiente sin reenviar", async () => {
  let now = 1_000;
  let posts = 0;
  const session = createChatSendSession({
    uuid: () => "id-1",
    now: () => now,
    waitMs: 45_000,
    transport: () => {
      posts += 1;
      return new Promise(() => undefined);
    },
  });
  session.submit({ ...draft, realSend: true, now: 1_000 });
  assert.equal(session.getJobs()[0]?.state, "sending");
  assert.equal(posts, 1);
  assert.equal(typeof localStorage, "undefined");
  now = 1_000 + 45_000;
  session.setHolds([]);
  assert.equal(session.getJobs()[0]?.state, "awaiting");
  assert.equal(session.getJobs()[0]?.reason, "Pendiente de confirmar");
  assert.equal(posts, 1);
});

test("si el POST de A sigue vivo a los 45 s, el texto B del mismo hilo no sale antes", async () => {
  let n = 0;
  let now = 0;
  const calls: string[] = [];
  let finishA: (result: { sent: boolean; reason: string | null; messageId: string | null }) => void = () => undefined;
  const session = createChatSendSession({
    uuid: () => `id-${++n}`,
    now: () => now,
    waitMs: 45_000,
  });
  session.setTransport((job) => {
    calls.push(job.body);
    if (job.body === "ppv A") {
      return new Promise((resolve) => {
        finishA = resolve;
      });
    }
    return Promise.resolve({ sent: true, reason: null, messageId: "b" });
  });
  session.submit({ ...draft, body: "ppv A", priceCents: 4000, realSend: true, now: 0 });
  session.submit({ ...draft, body: "texto B", priceCents: null, realSend: true, now: 1_000 });
  assert.deepEqual(calls, ["ppv A"]);
  now = 45_000;
  session.setHolds([{ clientId: "id-1", creatorId: "c-1", threadKey: "hilo" }]);
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.state, "awaiting");
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.reason, "Pendiente de confirmar");
  assert.deepEqual(calls, ["ppv A"]);
  assert.equal(session.getJobs().find((job) => job.body === "texto B")?.state, "queued");
  session.setHolds([]);
  assert.deepEqual(calls, ["ppv A"], "sin el POST de A terminado, B no sale aunque se quite el hold");
  finishA({ sent: true, reason: null, messageId: "a" });
  await session.whenIdle();
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.state, "sent");
  assert.deepEqual(calls, ["ppv A", "texto B"]);
  assert.equal(session.getJobs().find((job) => job.body === "texto B")?.state, "sent");
});


test("si el transporte no vuelve en 3 minutos, se libera el hilo y A queda pendiente sin reenvío", async () => {
  assert.equal(SEND_INFLIGHT_MS, 180_000);
  let n = 0;
  let now = 0;
  const calls: string[] = [];
  const session = createChatSendSession({
    uuid: () => `id-${++n}`,
    now: () => now,
    waitMs: 20,
    inFlightMs: 80,
  });
  session.setTransport((job) => {
    calls.push(job.body);
    if (job.body === "ppv A") return new Promise(() => undefined);
    return Promise.resolve({ sent: true, reason: null, messageId: "b" });
  });
  session.submit({ ...draft, body: "ppv A", priceCents: 4000, realSend: true, now: 0 });
  session.submit({ ...draft, body: "texto B", priceCents: null, realSend: true, now: 1_000 });
  assert.deepEqual(calls, ["ppv A"]);
  now = 20;
  session.setHolds([]);
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.state, "awaiting");
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.reason, "Pendiente de confirmar");
  assert.deepEqual(calls, ["ppv A"]);
  assert.equal(session.getJobs().find((job) => job.body === "texto B")?.state, "queued");
  now = 80;
  session.setHolds([]);
  await session.whenIdle();
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.state, "awaiting");
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.reason, "Pendiente de confirmar");
  assert.deepEqual(calls, ["ppv A", "texto B"], "A no se reenvía; B sale al vencer el tope");
  assert.equal(session.getJobs().find((job) => job.body === "texto B")?.state, "sent");
});

test("al vencer el tope de 3 min un temporizador relanza pump y libera el hilo", async () => {
  assert.equal(SEND_INFLIGHT_MS, 180_000);
  let n = 0;
  let now = 0;
  const calls: string[] = [];
  const timers = new Map<number, { at: number; fn: () => void }>();
  let tid = 0;
  const session = createChatSendSession({
    uuid: () => `id-${++n}`,
    now: () => now,
    waitMs: 20,
    inFlightMs: 80,
    schedule: (fn, ms) => {
      const id = ++tid;
      timers.set(id, { at: now + Number(ms), fn });
      return id;
    },
    cancel: (id) => {
      timers.delete(Number(id));
    },
  });
  session.setTransport((job) => {
    calls.push(job.body);
    if (job.body === "ppv A") return new Promise(() => undefined);
    return Promise.resolve({ sent: true, reason: null, messageId: "b" });
  });
  session.submit({ ...draft, body: "ppv A", priceCents: 4000, realSend: true, now: 0 });
  session.submit({ ...draft, body: "texto B", priceCents: null, realSend: true, now: 1_000 });
  assert.deepEqual(calls, ["ppv A"]);
  now = 80;
  for (const [id, timer] of [...timers]) {
    if (timer.at > now) continue;
    timers.delete(id);
    timer.fn();
  }
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.state, "awaiting");
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.reason, "Pendiente de confirmar");
  assert.deepEqual(calls, ["ppv A", "texto B"]);
  assert.equal(session.getJobs().find((job) => job.body === "texto B")?.state, "sent");
});

test("un POST colgado en un hilo no frena el envío de otro hilo", async () => {
  let n = 0;
  const calls: string[] = [];
  const session = createChatSendSession({
    uuid: () => `id-${++n}`,
    now: () => 0,
    waitMs: 20,
  });
  session.setTransport((job) => {
    calls.push(`${job.threadKey}:${job.body}`);
    if (job.threadKey === "hilo-a") return new Promise(() => undefined);
    return Promise.resolve({ sent: true, reason: null, messageId: "b" });
  });
  session.submit({ ...draft, body: "ppv A", threadKey: "hilo-a", realSend: true, now: 0 });
  session.submit({ ...draft, body: "texto B", threadKey: "hilo-b", realSend: true, now: 1 });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(calls, ["hilo-a:ppv A", "hilo-b:texto B"]);
  assert.equal(session.getJobs().find((job) => job.body === "texto B")?.state, "sent");
  assert.equal(session.getJobs().find((job) => job.body === "ppv A")?.state, "sending");
});

test("un rechazo de OnlyFans después de 45 s pasa a error con el motivo, no se queda pendiente", async () => {
  let now = 0;
  let finish: (result: { sent: boolean; reason: string | null; messageId: string | null }) => void = () => undefined;
  const session = createChatSendSession({
    uuid: () => "id-1",
    now: () => now,
    waitMs: 45_000,
  });
  session.setTransport(() => new Promise((resolve) => {
    finish = resolve;
  }));
  session.submit({ ...draft, body: "ppv", realSend: true, now: 0 });
  now = 45_000;
  session.setHolds([]);
  assert.equal(session.getJobs()[0]?.state, "awaiting");
  finish({ sent: false, reason: "OnlyFans dice: Wrong price https://onlyfans.com/foo", messageId: null });
  await Promise.resolve();
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "error");
  assert.equal(session.getJobs()[0]?.reason, "OnlyFans dice: Wrong price");
});

test("si el transporte lanza después de 45 s, sigue pendiente de confirmar", async () => {
  let now = 0;
  let fail: (error: Error) => void = () => undefined;
  const session = createChatSendSession({
    uuid: () => "id-1",
    now: () => now,
    waitMs: 45_000,
  });
  session.setTransport(() => new Promise((_, reject) => {
    fail = reject;
  }));
  session.submit({ ...draft, body: "ppv", realSend: true, now: 0 });
  now = 45_000;
  session.setHolds([]);
  assert.equal(session.getJobs()[0]?.state, "awaiting");
  fail(new Error("socket hang up"));
  await Promise.resolve();
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "awaiting");
  assert.equal(session.getJobs()[0]?.reason, "Pendiente de confirmar");
});

test("chatterReason quita URLs y no deja un motivo vacío", () => {
  assert.equal(chatterReason("OnlyFans dice: Wrong price"), "OnlyFans dice: Wrong price");
  assert.equal(chatterReason("mira https://onlyfans.com/x acaba"), "mira acaba");
  assert.equal(chatterReason("   "), "No se envió");
  assert.equal(chatterReason(null), "No se envió");
});

test("desmontar la página no vacía la cola", () => {
  const session = createChatSendSession({ uuid: () => "id-1" });
  session.setTransport(() => new Promise(() => undefined));
  const mounted = session.subscribe(() => undefined);
  const queued = session.press({ ...draft, key: "Enter", shiftKey: false, realSend: true, now: 1_000 });
  assert.equal(queued.action, "queued");
  mounted();
  assert.equal(session.getJobs().length, 1);
  assert.equal(session.getJobs()[0]?.clientId, "id-1");
  const seen: string[] = [];
  session.subscribe(() => {
    seen.push(session.getJobs()[0]?.body ?? "");
  });
  session.noteFailure("id-1", "sigue");
  assert.deepEqual(seen, ["hola"]);
  assert.equal(session.getJobs()[0]?.state, "error");
  assert.equal(session.shouldWarn(), true);
});

test("cerrar sesión o cambiar de usuario vacía la cola", () => {
  const session = createChatSendSession({ uuid: () => "id-1" });
  session.setTransport(() => new Promise(() => undefined));
  session.bindUser("ana");
  session.press({ ...draft, key: "Enter", shiftKey: false, realSend: true, now: 1_000 });
  assert.equal(session.getJobs().length, 1);
  session.bindUser("ana");
  assert.equal(session.getJobs().length, 1);
  session.bindUser("luis");
  assert.equal(session.getJobs().length, 0);
  session.press({ ...draft, key: "Enter", shiftKey: false, realSend: true, now: 2_000 });
  assert.equal(session.getJobs().length, 1);
  session.bindUser(null, { pending: true });
  assert.equal(session.getJobs().length, 1);
  session.reset();
  assert.equal(session.getJobs().length, 0);
  assert.equal(session.shouldWarn(), false);
});

test("Enter encola y Mayúsculas+Enter no", () => {
  const session = createChatSendSession({ uuid: () => "id-1" });
  session.setTransport(() => new Promise(() => undefined));
  const shift = session.press({ ...draft, key: "Enter", shiftKey: true, realSend: true, now: 1_000 });
  assert.equal(shift.action, "newline");
  assert.equal(session.getJobs().length, 0);
  const composing = session.press({ ...draft, key: "Enter", shiftKey: false, composing: true, realSend: true, now: 1_100 });
  assert.equal(composing.action, "ignored");
  assert.equal(session.getJobs().length, 0);
  const enter = session.press({ ...draft, key: "Enter", shiftKey: false, realSend: true, now: 2_000 });
  assert.equal(enter.action, "queued");
  assert.equal(session.getJobs().length, 1);
});

test("sin envío real no se encola y se dice el motivo", () => {
  const session = createChatSendSession({ uuid: () => "id-1" });
  let opened = 0;
  session.setTransport(async () => {
    opened += 1;
    return { sent: true, reason: null, messageId: "no" };
  });
  const blocked = session.press({ ...draft, key: "Enter", shiftKey: false, realSend: false, now: 1_000 });
  assert.equal(blocked.action, "blocked");
  if (blocked.action === "blocked") assert.equal(blocked.reason, REAL_SEND_OFF_REASON);
  assert.equal(session.getJobs().length, 0);
  assert.equal(opened, 0);
  assert.equal(session.shouldWarn(), false);
});

test("un envío casado deja el id y sale de pendiente", async () => {
  const session = createChatSendSession({ uuid: () => "id-1" });
  session.setTransport(async () => ({ sent: false, reason: "Pendiente de confirmar", messageId: null }));
  session.submit({ ...draft, realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.equal(session.getJobs()[0]?.state, "awaiting");
  assert.equal(session.getJobs()[0]?.messageId, null);
  session.noteMatches([{ clientId: "id-1", messageId: "900" }]);
  assert.equal(session.getJobs()[0]?.state, "sent");
  assert.equal(session.getJobs()[0]?.messageId, "900");
  session.noteMatches([{ clientId: "id-1", messageId: "900" }]);
  assert.equal(session.getJobs().length, 1);
});

test("si el transporte no contesta en el plazo, queda pendiente de confirmar y no se reenvía", async () => {
  assert.equal(SEND_WAIT_MS, 45_000);
  let calls = 0;
  const session = createChatSendSession({ uuid: () => "id-lento", waitMs: 20 });
  session.setTransport(() => {
    calls += 1;
    return new Promise(() => undefined);
  });
  session.submit({ ...draft, realSend: true, now: 1_000 });
  await session.whenIdle();
  assert.equal(calls, 1);
  assert.equal(session.getJobs()[0]?.state, "awaiting");
  assert.equal(session.getJobs()[0]?.reason, "Pendiente de confirmar");
});

test("el temporizador del tope de vuelo hace unref (falla si falta unref)", { timeout: 5_000 }, async () => {
  const timers: NodeJS.Timeout[] = [];
  const session = createChatSendSession({
    uuid: () => "id-1",
    waitMs: 20,
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timers.push(timer);
      return timer;
    },
    cancel: (id) => clearTimeout(id as NodeJS.Timeout),
  });
  session.setTransport(() => new Promise(() => undefined));
  session.submit({ ...draft, realSend: true, now: 0 });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(session.getJobs()[0]?.state, "sending");
  assert.ok(timers.length > 0, "debe armar el tope de vuelo");
  for (const timer of timers) {
    assert.equal(timer.hasRef(), false, "sin unref este timer retendría el proceso");
  }
  for (const timer of timers) clearTimeout(timer);
});

test("sendDeadline hace unref y done limpia el temporizador", { timeout: 5_000 }, () => {
  const created: NodeJS.Timeout[] = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const timer = realSetTimeout(fn, ms, ...args) as NodeJS.Timeout;
    created.push(timer);
    return timer;
  }) as typeof setTimeout;
  try {
    const open = sendDeadline(45_000);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.hasRef(), false, "sin unref este timer retendría el proceso 45 s");
    const cleared = sendDeadline(45_000);
    assert.equal(created.length, 2);
    assert.equal(created[1]?.hasRef(), false);
    cleared.done();
    open.done();
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});
