import assert from "node:assert/strict";
import test from "node:test";
import { clearAccountChatPace, withAccountApi } from "../../server/of-sessions/sync/api-list-pace.ts";
import { accountPause, clearAccountPauses, noteAccountBlock } from "../../server/of-sessions/sync/backoff.ts";
import { claimFirstSync, clearFirstSync, FIRST_SYNC_CLAIM_MS, releaseFirstSync, shouldKickCreatorRead } from "./first-sync.ts";

test("la primera lectura no sale en pausa ni si la anterior es reciente", () => {
  const now = 1_700_000_000_000;
  noteAccountBlock("acc-kick", "429", now, () => 0);
  try {
    assert.equal(accountPause("acc-kick", now) != null, true);
    assert.equal(shouldKickCreatorRead({
      paused: accountPause("acc-kick", now) != null,
      lastAttemptAt: null,
      now,
      intervalMs: 60_000,
    }), false);
  } finally {
    clearAccountPauses();
  }
  assert.equal(shouldKickCreatorRead({
    paused: false,
    lastAttemptAt: new Date(now - 1_000).toISOString(),
    now,
    intervalMs: 60_000,
  }), false);
  assert.equal(shouldKickCreatorRead({ paused: false, lastAttemptAt: null, now, intervalMs: 60_000 }), true);
  assert.equal(shouldKickCreatorRead({
    paused: false,
    lastAttemptAt: new Date(now - 120_000).toISOString(),
    now,
    intervalMs: 60_000,
  }), true);
});

test("dos lecturas de la misma cuenta esperan el turno", async () => {
  clearAccountChatPace();
  let active = 0;
  let max = 0;
  const run = () => withAccountApi("acc-kick-pace", async () => {
    active += 1;
    max = Math.max(max, active);
    await new Promise((resolve) => setTimeout(resolve, 30));
    active -= 1;
  });
  await Promise.all([run(), run()]);
  assert.equal(max, 1);
});

test("dos kickFirstSync casi a la vez: solo uno reclama la lectura", () => {
  clearFirstSync();
  try {
    assert.equal(claimFirstSync("acc-a"), true);
    assert.equal(claimFirstSync("acc-a"), false, "el segundo no duplica la lectura");
    assert.equal(claimFirstSync("acc-b"), true, "otra cuenta sí puede empezar");
    releaseFirstSync("acc-a");
    assert.equal(claimFirstSync("acc-a"), true, "al terminar se puede volver a reclamar");
  } finally {
    clearFirstSync();
  }
});

test("una marca de primera lectura caduca y no bloquea los kicks hasta reiniciar", () => {
  clearFirstSync();
  try {
    const now = 1_700_000_000_000;
    assert.equal(claimFirstSync("acc-ttl", now), true);
    assert.equal(claimFirstSync("acc-ttl", now + FIRST_SYNC_CLAIM_MS - 1), false, "dentro del tope sigue ocupada");
    assert.equal(claimFirstSync("acc-ttl", now + FIRST_SYNC_CLAIM_MS), true, "al caducar se puede volver a reclamar");
    assert.equal(FIRST_SYNC_CLAIM_MS, 20 * 60_000);
  } finally {
    clearFirstSync();
  }
});
