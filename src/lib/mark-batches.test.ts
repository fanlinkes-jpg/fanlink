import assert from "node:assert/strict";
import { test } from "node:test";
import { batchesOf, MARK_BATCH_SIZE, markInBatches } from "./mark-batches.ts";

const keys = (count: number) => Array.from({ length: count }, (_, index) => `k${index}`);

test("55 chats elegidos salen en dos tandas, 50 y 5, y se marcan los 55", async () => {
  assert.equal(MARK_BATCH_SIZE, 50);
  assert.deepEqual(batchesOf(keys(55)).map((batch) => batch.length), [50, 5]);
  const sent: string[][] = [];
  const reply = await markInBatches(keys(55), async (batch) => {
    sent.push(batch);
    return { ok: true, marked: batch.length, reason: null };
  });
  assert.deepEqual(sent.map((batch) => batch.length), [50, 5]);
  assert.deepEqual(sent.flat(), keys(55));
  assert.deepEqual(reply, { ok: true, marked: 55, pending: 0, reason: null });
});

test("justo 50 es una tanda, 0 no manda nada y los repetidos cuentan una vez", async () => {
  let calls = 0;
  const send = async (batch: string[]) => { calls += 1; return { ok: true, marked: batch.length, reason: null }; };
  assert.equal((await markInBatches(keys(50), send)).marked, 50);
  assert.equal(calls, 1);
  calls = 0;
  assert.equal((await markInBatches([], send)).marked, 0);
  assert.equal(calls, 0);
  assert.equal((await markInBatches(["a", "a", "b"], send)).marked, 2);
});

test("si una tanda falla se corta y se dice cuántos quedan sin marcar", async () => {
  let calls = 0;
  const reply = await markInBatches(keys(120), async (batch) => {
    calls += 1;
    return calls === 2 ? { ok: false, marked: 10, reason: "OnlyFans pide esperar un poco." } : { ok: true, marked: batch.length, reason: null };
  });
  assert.equal(calls, 2);
  assert.equal(reply.ok, false);
  assert.equal(reply.marked, 60);
  assert.equal(reply.pending, 60);
  assert.equal(reply.reason, "OnlyFans pide esperar un poco. Quedan 60 sin marcar.");
});
