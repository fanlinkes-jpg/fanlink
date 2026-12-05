import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingForThread } from "./pending-thread.ts";
import {
  acceptSend,
  applyDiscardResult,
  bubbleCaption,
  draftFromPending,
  draftFromRejected,
  enterSendsMessage,
  expireStuckSending,
  holdsForUser,
  pendingBesideLocal,
  pendingBubbleActions,
  PENDING_EXPIRE_MS,
  settlePendingOut,
  pendingCaption,
  reconcileBubbles,
  runnableJobIds,
  shouldWarnOnLeave,
  type SendJob,
} from "./send-queue.ts";

function job(patch: Partial<SendJob> & Pick<SendJob, "clientId" | "threadKey">): SendJob {
  return {
    creatorId: "c-1",
    body: "hola",
    at: 1_000,
    state: "queued",
    ...patch,
  };
}

test("la cola del hilo va en orden y un hilo no bloquea a otro", () => {
  const jobs = [
    job({ clientId: "a1", threadKey: "hilo-a", at: 1, state: "sending" }),
    job({ clientId: "a2", threadKey: "hilo-a", at: 2 }),
    job({ clientId: "b1", threadKey: "hilo-b", creatorId: "c-2", at: 3 }),
  ];
  assert.deepEqual(runnableJobIds(jobs), ["b1"]);
  const after = jobs.map((item) => item.clientId === "a1" ? { ...item, state: "sent" as const } : item);
  assert.deepEqual(runnableJobIds(after), ["a2", "b1"]);
});

test("si uno falla, los textos nuevos del mismo hilo salen y el otro hilo también", () => {
  const jobs = [
    job({ clientId: "a1", threadKey: "hilo-a", state: "error" }),
    job({ clientId: "a2", threadKey: "hilo-a", at: 2 }),
    job({ clientId: "b1", threadKey: "hilo-b", at: 3 }),
  ];
  assert.deepEqual(runnableJobIds(jobs).sort(), ["a2", "b1"]);
  const retried = jobs.map((item) => item.clientId === "a1" ? { ...item, state: "queued" as const } : item);
  assert.deepEqual(runnableJobIds(retried), ["a1", "b1"]);
  assert.equal(runnableJobIds(retried).includes("a2"), false);
});

test("un doble Enter con el mismo cuerpo en menos de un segundo es un solo envío", () => {
  const first = acceptSend([], { clientId: "1", creatorId: "c-1", threadKey: "hilo", body: "hola", at: 5_000 }, 5_000);
  assert.equal(first.accepted, true);
  const second = acceptSend(first.jobs, { clientId: "2", creatorId: "c-1", threadKey: "hilo", body: "hola", at: 5_400 }, 5_400);
  assert.equal(second.accepted, false);
  assert.equal(second.jobs.length, 1);
  assert.equal(second.jobs[0]?.clientId, "1");
  const other = acceptSend(first.jobs, { clientId: "3", creatorId: "c-1", threadKey: "hilo", body: "otro", at: 5_200 }, 5_200);
  assert.equal(other.accepted, true);
  const later = acceptSend(first.jobs, { clientId: "4", creatorId: "c-1", threadKey: "hilo", body: "hola", at: 6_000 }, 6_000);
  assert.equal(later.accepted, true);
  const anotherThread = acceptSend(first.jobs, { clientId: "5", creatorId: "c-1", threadKey: "otro", body: "hola", at: 5_100 }, 5_100);
  assert.equal(anotherThread.accepted, true);
});

test("la burbuja optimista se sustituye por el mensaje real y no se duplica", () => {
  const local = [
    { clientId: "b1", creatorId: "c-1", threadKey: "hilo", body: "hola", messageId: "m-1" },
    { clientId: "b1", creatorId: "c-1", threadKey: "hilo", body: "hola", messageId: "m-1" },
    { clientId: "b2", creatorId: "c-1", threadKey: "hilo", body: "sigo", messageId: null },
  ];
  const shown = reconcileBubbles(local, [
    { messageKey: "m-1", creatorId: "c-1", threadKey: "hilo" },
  ]);
  assert.deepEqual(shown.map((item) => item.clientId), ["b2"]);
  const pending = pendingBesideLocal([
    { id: "b2", creatorId: "c-1", threadKey: "hilo", body: "sigo" },
    { id: "srv", creatorId: "c-1", threadKey: "hilo", body: "viejo" },
  ], shown);
  assert.deepEqual(pending.map((item) => item.id), ["srv"]);
});

test("Enter envía y Mayúsculas+Enter no", () => {
  assert.equal(enterSendsMessage("Enter", false, false), true);
  assert.equal(enterSendsMessage("Enter", true, false), false);
  assert.equal(enterSendsMessage("Enter", false, true), false);
  assert.equal(enterSendsMessage("a", false, false), false);
});

test("la burbuja de un hilo no aparece en otro hilo ni en otra creadora", () => {
  const pending = [
    { id: "a", creatorId: "c-1", threadKey: "hilo", body: "uno" },
    { id: "b", creatorId: "c-2", threadKey: "hilo", body: "dos" },
    { id: "c", creatorId: "c-1", threadKey: "otro", body: "tres" },
  ];
  assert.deepEqual(pendingForThread(pending, { creatorId: "c-1", threadKey: "hilo" }).map((item) => item.id), ["a"]);
  assert.deepEqual(pendingForThread(pending, { creatorId: "c-2", threadKey: "hilo" }).map((item) => item.body), ["dos"]);
  assert.deepEqual(pendingForThread(pending, { creatorId: "c-1", threadKey: "otro" }).map((item) => item.id), ["c"]);
});

test("caso Eris: un PPV en error «no enviado» o descartado no frena los textos nuevos", () => {
  const item = {
    id: "4c7c0601-9bc1-495a-9539-bdfcfb1f9321",
    creatorId: "4f47of3",
    threadKey: "129488962",
    status: "error",
    authorId: "dueño",
  };
  const holds = holdsForUser([item], "dueño");
  assert.equal(holds.length, 0);
  const text = job({ clientId: "nuevo", creatorId: "4f47of3", threadKey: "129488962", body: "aqui bb", at: 2 });
  assert.deepEqual(runnableJobIds([text], holds), ["nuevo"]);
  const withError = [
    job({ clientId: item.id, creatorId: "4f47of3", threadKey: "129488962", body: "desbloquea aqui bb", at: 1, state: "error" }),
    text,
  ];
  assert.deepEqual(runnableJobIds(withError, holds), ["nuevo"]);
  const discardedHold = holdsForUser([{ ...item, status: "discarded" }], "dueño");
  assert.deepEqual(discardedHold, []);
  assert.deepEqual(runnableJobIds([text], discardedHold), ["nuevo"]);
  const awaiting = holdsForUser([{ ...item, status: "pending", errorReason: "Pendiente de confirmar" }], "dueño");
  assert.deepEqual(runnableJobIds([text], awaiting), ["nuevo"]);
});


test("la burbuja dice Enviando, Pendiente de confirmar o No se envió", () => {
  assert.equal(bubbleCaption("queued", null), "Enviando…");
  assert.equal(bubbleCaption("sending", null), "Enviando…");
  assert.equal(bubbleCaption("awaiting", null), "Pendiente de confirmar");
  assert.equal(bubbleCaption("error", "Envío real desactivado"), "No se envió: Envío real desactivado");
  assert.equal(bubbleCaption("error", "Envío en seco"), "Envío en seco");
  assert.equal(bubbleCaption("error", "  "), "No se envió");
  assert.equal(bubbleCaption("error", "no enviado"), "No se envió");
  assert.equal(bubbleCaption("sent", null), null);
});

test("la burbuja de un error «no enviado» ofrece Descartar, no Marcar como revisado", () => {
  const eris = {
    status: "error" as const,
    errorReason: "no enviado",
    dedupeKey: "k",
    authorId: "dueño",
    scheduledAt: null,
    authorName: "FANLINK",
  };
  assert.equal(pendingCaption(eris), "No se envió");
  const owner = pendingBubbleActions(eris, "dueño", "owner");
  assert.equal(owner.review, false);
  assert.equal(owner.discard, true);
  assert.equal(owner.retry, false);
  assert.equal(owner.menu, true);
  const awaiting = pendingBubbleActions(
    { status: "pending", errorReason: "Pendiente de confirmar", authorId: "dueño" },
    "dueño",
    "owner",
  );
  assert.equal(awaiting.review, true);
  assert.equal(awaiting.discard, false);
  assert.equal(awaiting.menu, true);
  const chatter = pendingBubbleActions(
    { status: "pending", errorReason: "Pendiente de confirmar", authorId: "chatter" },
    "chatter",
    "member",
  );
  assert.equal(chatter.review, false);
  const staleError = pendingBubbleActions(
    { status: "error", errorReason: "Pendiente de confirmar", authorId: "chatter" },
    "chatter",
    "member",
  );
  assert.equal(staleError.review, false);
  assert.equal(staleError.discard, true);
  assert.equal(staleError.retry, false);
  assert.equal(staleError.restore, false);
  assert.equal(staleError.menu, true);
  const staleSending = pendingBubbleActions(
    { status: "sending", errorReason: null, authorId: "dueño", stale: true },
    "dueño",
    "owner",
  );
  assert.equal(staleSending.resolveStale, true);
  assert.equal(staleSending.menu, true);
  assert.equal(staleSending.review, false);
});

test("un sending que no vuelve caduca a pendiente de confirmar y no se reenvía", () => {
  const jobs = [job({ clientId: "a", threadKey: "h", state: "sending", at: 1_000 })];
  const early = expireStuckSending(jobs, 1_000 + 44_000, 45_000);
  assert.equal(early.expiredIds.length, 0);
  assert.equal(early.jobs[0]?.state, "sending");
  const late = expireStuckSending(jobs, 1_000 + 45_000, 45_000);
  assert.deepEqual(late.expiredIds, ["a"]);
  assert.equal(late.jobs[0]?.state, "awaiting");
});

test("una fila sending no stale frena el hilo; error y descartado no", () => {
  const sending = {
    id: "a1",
    creatorId: "4f47of3",
    threadKey: "129488962",
    status: "sending",
    authorId: "dueño",
    stale: false,
  };
  const text = job({ clientId: "b1", creatorId: "4f47of3", threadKey: "129488962", body: "texto B", at: 2 });
  assert.deepEqual(runnableJobIds([text], holdsForUser([sending], "dueño")), []);
  assert.deepEqual(runnableJobIds([text], holdsForUser([{ ...sending, stale: true }], "dueño")), ["b1"]);
  assert.deepEqual(runnableJobIds([text], holdsForUser([{ ...sending, status: "error" }], "dueño")), ["b1"]);
  assert.deepEqual(runnableJobIds([text], holdsForUser([{ ...sending, status: "discarded" }], "dueño")), ["b1"]);
});

test("tras recargar, un pending no caducado frena el hilo; uno ya confirmado o programado no", () => {
  const live = {
    id: "p1",
    creatorId: "4f47of3",
    threadKey: "129488962",
    status: "pending",
    authorId: "dueño",
    stale: false,
    scheduledAt: null,
    errorReason: null,
  };
  const text = job({ clientId: "b1", creatorId: "4f47of3", threadKey: "129488962", body: "texto B", at: 2 });
  assert.deepEqual(runnableJobIds([text], holdsForUser([live], "dueño")), []);
  assert.deepEqual(runnableJobIds([text], holdsForUser([{ ...live, errorReason: "Pendiente de confirmar" }], "dueño")), ["b1"]);
  assert.deepEqual(runnableJobIds([text], holdsForUser([{ ...live, errorReason: "Envío en seco" }], "dueño")), ["b1"]);
  assert.deepEqual(runnableJobIds([text], holdsForUser([{ ...live, scheduledAt: "2026-12-05T10:00:00.000Z" }], "dueño")), ["b1"]);
  assert.deepEqual(runnableJobIds([text], holdsForUser([{ ...live, status: "error" }], "dueño")), ["b1"]);
});

test("un pending sin motivo y no programado caduca a Pendiente de confirmar y tiene acción en el menú", () => {
  assert.equal(PENDING_EXPIRE_MS, 180_000);
  const live = {
    id: "p1",
    creatorId: "4f47of3",
    threadKey: "129488962",
    status: "pending",
    authorId: "dueño",
    stale: false,
    scheduledAt: null,
    errorReason: null as string | null,
    createdAt: "2026-12-05T01:00:00.000Z",
    claimedAt: null as string | null,
  };
  const text = job({ clientId: "b1", creatorId: "4f47of3", threadKey: "129488962", body: "texto B", at: 2 });
  const start = Date.parse(live.createdAt);
  assert.deepEqual(runnableJobIds([text], holdsForUser([live], "dueño", start + 179_000)), []);
  const expired = settlePendingOut([live], start + 180_000);
  assert.equal(expired[0]?.errorReason, "Pendiente de confirmar");
  assert.deepEqual(runnableJobIds([text], holdsForUser([live], "dueño", start + 180_000)), ["b1"]);
  const actions = pendingBubbleActions(live, "dueño", "owner", start + 180_000);
  assert.equal(actions.review, true);
  assert.equal(actions.retry, false);
  assert.equal(actions.menu, true);
  const fresh = pendingBubbleActions(live, "dueño", "owner", start + 1_000);
  assert.equal(fresh.review, false);
  const pulsed = holdsForUser([{ ...live, claimedAt: "2026-12-05T01:02:50.000Z" }], "dueño", start + 180_000);
  assert.deepEqual(runnableJobIds([text], pulsed), []);
});

test("beforeunload avisa mientras la cola del navegador no está vacía", () => {
  assert.equal(shouldWarnOnLeave([]), false);
  assert.equal(shouldWarnOnLeave([job({ clientId: "1", threadKey: "h", state: "queued" })]), true);
  assert.equal(shouldWarnOnLeave([job({ clientId: "1", threadKey: "h", state: "sending" })]), true);
  assert.equal(shouldWarnOnLeave([job({ clientId: "1", threadKey: "h", state: "error" })]), true);
  assert.equal(shouldWarnOnLeave([job({ clientId: "1", threadKey: "h", state: "sent" })]), false);
  assert.equal(shouldWarnOnLeave([job({ clientId: "1", threadKey: "h", state: "awaiting" })]), false);
  assert.equal(shouldWarnOnLeave([
    job({ clientId: "1", threadKey: "h", state: "sent" }),
    job({ clientId: "2", threadKey: "h", state: "queued" }),
  ]), true);
});

test("un rechazo recupera el borrador con texto, precio y piezas", () => {
  const restored = draftFromRejected({
    body: "mira",
    priceCents: 500,
    priceLabel: "$5.00",
    vault: [{ id: "v1", name: "playa" }],
  });
  assert.equal(restored.body, "mira");
  assert.equal(restored.priceCents, 500);
  assert.equal(restored.priceLabel, "$5.00");
  assert.deepEqual(restored.vault, [{ id: "v1", name: "playa" }]);
  restored.vault.push({ id: "otro", name: "no" });
  const again = draftFromRejected({
    body: "mira",
    priceCents: 500,
    priceLabel: "$5.00",
    vault: [{ id: "v1", name: "playa" }],
  });
  assert.equal(again.vault.length, 1);
});

test("holdsForUser solo lista el sending propio no caducado; el error no frena el hilo", () => {
  const items = [
    { id: "ajeno", creatorId: "c-1", threadKey: "hilo", status: "sending", authorId: "otro", stale: false },
    { id: "mio", creatorId: "c-1", threadKey: "hilo", status: "sending", authorId: "yo", stale: false },
    { id: "error", creatorId: "c-1", threadKey: "hilo", status: "error", authorId: "yo" },
  ];
  assert.deepEqual(holdsForUser(items, "yo").map((hold) => hold.clientId), ["mio"]);
  assert.deepEqual(holdsForUser(items, "otro").map((hold) => hold.clientId), ["ajeno"]);
  assert.deepEqual(holdsForUser(items, null), []);
  const waiting = [job({ clientId: "siguiente", threadKey: "hilo", at: 2 })];
  assert.deepEqual(runnableJobIds(waiting, holdsForUser(items, "otro")), []);
  assert.deepEqual(runnableJobIds(waiting, holdsForUser(items, "yo")), []);
  assert.deepEqual(runnableJobIds(waiting, holdsForUser(items, "nadie")), ["siguiente"]);
});

test("descartar sin ok no saca el envío de la cola", () => {
  const jobs = [job({ clientId: "a", threadKey: "hilo", state: "error" })];
  const denied = applyDiscardResult(jobs, "a", { ok: false });
  assert.equal(denied.length, 1);
  assert.equal(denied[0]?.clientId, "a");
  assert.equal(applyDiscardResult(jobs, "a", { ok: true }).length, 0);
});

test("recuperar un pendiente del servidor conserva precio y piezas", () => {
  const draft = draftFromPending({
    body: "mira",
    priceCents: 500,
    vault: [{ id: "v1", name: "playa" }],
  });
  assert.equal(draft.body, "mira");
  assert.equal(draft.priceCents, 500);
  assert.equal(draft.priceLabel, "$5.00");
  assert.deepEqual(draft.vault, [{ id: "v1", name: "playa" }]);
  assert.equal(draftFromPending({ body: "gratis", priceCents: null, vault: [] }).priceLabel, null);
});

test("recuperar conserva si el medio es gratis o de pago", () => {
  const draft = draftFromRejected({
    body: "foto",
    priceCents: 500,
    priceLabel: "$5.00",
    vault: [{ id: "v1", name: "playa", free: false }, { id: "v2", name: "previa", free: true }],
  });
  assert.equal(draft.vault[0]?.free, false);
  assert.equal(draft.vault[1]?.free, true);
});
