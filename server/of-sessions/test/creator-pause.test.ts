import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CREATOR_PAUSED_REASON,
  CreatorPausedError,
  NO_ACCOUNT_DIRECT_BLOCKED,
  creatorPausedGate,
  isPausedAccount,
  isPausedCreator,
  pausedFetch,
  rememberAccountPause,
  resetPausedCreators,
  resolveCreatorFetch,
  setPausedCreators,
} from "../store/creator-pause.ts";
import { waitUntilAccountIdle } from "../sync/read-queue.ts";
import { passNotificationAccounts } from "../sync/notification-cycle.ts";
import { cutSkipReason, type CutAccount } from "../sync/cut-loop.ts";
import { pruneAccountBackups } from "../store/account-lifecycle.ts";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

test("el registro de pausa y la puerta no dejan pasar a una creadora desactivada", () => {
  resetPausedCreators();
  setPausedCreators(["c-pausa"], [{ id: "acc-1", creatorId: "c-pausa" }, { id: "acc-2", creatorId: "c-activa" }]);
  assert.equal(isPausedCreator("c-pausa"), true);
  assert.equal(isPausedAccount("acc-1"), true);
  assert.equal(isPausedCreator("c-activa"), false);
  assert.equal(isPausedAccount("acc-2"), false);
  assert.equal(creatorPausedGate(true).allowed, false);
  assert.equal(creatorPausedGate(true).reason, CREATOR_PAUSED_REASON);
  assert.equal(creatorPausedGate(false).allowed, true);
  rememberAccountPause("acc-2", "c-activa", true);
  assert.equal(isPausedAccount("acc-2"), true);
  rememberAccountPause("acc-2", "c-activa", false);
  assert.equal(isPausedAccount("acc-2"), false);
  resetPausedCreators();
});

test("pausedFetch y resolveCreatorFetch no hacen ninguna petición", async () => {
  let calls = 0;
  const spy = (async () => {
    calls += 1;
    return new Response("no");
  }) as typeof fetch;
  await assert.rejects(() => pausedFetch()("https://onlyfans.com/api2/v2/users/me"), CreatorPausedError);
  const blocked = resolveCreatorFetch({
    account: { id: "acc-1" },
    supervisor: true,
    paused: true,
    fetchFor: () => spy,
    directFor: () => spy,
  });
  await assert.rejects(() => blocked("https://onlyfans.com/api2/v2/users/me"), (error: unknown) => {
    assert.equal(error instanceof CreatorPausedError, true);
    return true;
  });
  assert.equal(calls, 0);

  const noAccount = resolveCreatorFetch({
    account: undefined,
    supervisor: true,
    paused: false,
    fetchFor: () => spy,
    directFor: () => spy,
  });
  await assert.rejects(() => noAccount("https://onlyfans.com/api2/v2/users/me"), (error: unknown) => {
    assert.equal(error instanceof Error && error.message, NO_ACCOUNT_DIRECT_BLOCKED);
    return true;
  });
  assert.equal(calls, 0);

  const direct = resolveCreatorFetch({
    account: undefined,
    supervisor: false,
    paused: false,
    fetchFor: () => spy,
    directFor: () => spy,
  });
  await direct("https://example.com");
  assert.equal(calls, 1);
});

test("el bucle de avisos no lee una creadora en pausa", async () => {
  const reads: string[] = [];
  await passNotificationAccounts({
    accounts: [
      { id: "acc-pausa", creatorId: "c-p", status: "active", identityState: "verified", hasStorageState: true, paused: true },
      { id: "acc-ok", creatorId: "c-ok", status: "active", identityState: "verified", hasStorageState: true, paused: false },
    ],
    noted: new Set(),
    pace: new Map(),
    now: () => 1_000,
    read: async (account) => {
      reads.push(account.id);
      return {
        items: [],
        counts: null,
        reason: null,
        motivo: "ok",
        countMotivo: null,
        routes: [],
        jsonPaths: [],
        captured: true,
        sessionRejected: false,
        signatureRejected: false,
        status: 200,
        retryAfterMs: 0,
      };
    },
    finish: async () => undefined,
    onBlock: () => undefined,
    log: () => undefined,
  });
  assert.deepEqual(reads, ["acc-ok"]);
});

test("el corte combina la pausa de la creadora con la de un 429", () => {
  const hours = [0, 8, 16];
  const now = new Date("2026-12-01T08:00:00+01:00");
  const base: CutAccount = {
    accountId: "acc",
    creatorId: "c-p",
    status: "active",
    identityState: "verified",
    hasStorageState: true,
    consecutiveFailures: 0,
    lastAttemptAt: "2026-11-30T08:00:00.000Z",
    allowed: true,
    paused: false,
  };
  assert.equal(cutSkipReason({ ...base, paused: true }, now, hours), "paused");
  assert.equal(cutSkipReason({ ...base, paused: false }, now, hours), null);
});

test("waitUntilAccountIdle espera a que deje de estar ocupada y no lanza lecturas", async () => {
  let busy = true;
  let ticks = 0;
  const done = waitUntilAccountIdle(() => busy, {
    stepMs: 5,
    maxWaitMs: 100,
    sleep: async () => {
      ticks += 1;
      if (ticks >= 2) busy = false;
    },
  });
  await done;
  assert.equal(busy, false);
  assert.ok(ticks >= 2);
});

test("pruneAccountBackups conserva 30 días o las más recientes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "fanlink-prune-"));
  try {
    const backups = path.join(root, "backups");
    mkdirSync(backups);
    const oldDir = path.join(backups, "cuenta-old-20260101-000000");
    const newDir = path.join(backups, "cuenta-new-20261201-120000");
    mkdirSync(oldDir);
    mkdirSync(newDir);
    writeFileSync(path.join(oldDir, "db.json"), "{}\n");
    writeFileSync(path.join(newDir, "db.json"), "{}\n");
    const { utimesSync } = await import("node:fs");
    utimesSync(oldDir, new Date("2026-01-02"), new Date("2026-01-02"));
    utimesSync(newDir, new Date("2026-12-01"), new Date("2026-12-01"));
    const removed = pruneAccountBackups(backups, new Date("2026-12-01T12:00:00Z"), { keepDays: 30, keepCount: 1 });
    assert.equal(removed.includes("cuenta-old-20260101-000000"), true);
    assert.equal(existsSync(oldDir), false);
    assert.equal(existsSync(newDir), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("la pausa se ve desde otra copia del módulo porque vive en globalThis", async () => {
  resetPausedCreators();
  const url = pathToFileURL(fileURLToPath(new URL("../store/creator-pause.ts", import.meta.url))).href;
  const other = await import(`${url}?copia=otra`);
  setPausedCreators(["c-pausa"], [{ id: "acc-1", creatorId: "c-pausa" }]);
  assert.equal(other.isPausedCreator("c-pausa"), true);
  assert.equal(other.isPausedAccount("acc-1"), true);
  other.resetPausedCreators();
  assert.equal(isPausedCreator("c-pausa"), false);
  assert.equal(isPausedAccount("acc-1"), false);
});
