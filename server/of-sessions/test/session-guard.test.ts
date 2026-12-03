import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { onlyFansSite } from "../sessions/onlyfans.ts";
import type { BrowserFactory } from "../sessions/browser-factory.ts";
import { createSessionRuntime } from "../runtime.ts";
import { readWhenFree } from "../sync/read-queue.ts";
import { removeDir, testConfig, testDisplay } from "./helpers.ts";

const noBrowser: BrowserFactory = {
  async launch() {
    throw new Error("no");
  },
  async launchPersistentContext() {
    throw new Error("no");
  },
};

test("una lectura de otra generación de sesión no marca la cuenta caída", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-guard-"));
  const created = await createSessionRuntime({ config: testConfig(dir), site: onlyFansSite, browserFactory: noBrowser, displayEnv: testDisplay });
  try {
    const account = await created.sessions.ensureAccount("Jose", "c-jose");
    await created.sessions.getAccount(account.id);
    const before = await created.sessions.getAccount(account.id);
    const staleEpoch = created.sessions.sessionGeneration(account.id);
    created.sessions.rotateSessionEpoch(account.id); // Reconectar guardó una sesión nueva
    await created.sessions.markLoginRequired(account.id, { readEpoch: staleEpoch });
    const after = await created.sessions.getAccount(account.id);
    assert.equal(after.sessionRejected, before.sessionRejected);
    assert.notEqual(after.connection, "login_required");
  } finally {
    await created.close?.();
    await removeDir(dir);
  }
});

test("sin sesión guardada y con la generación vigente sí se marca", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-guard-"));
  const created = await createSessionRuntime({ config: testConfig(dir), site: onlyFansSite, browserFactory: noBrowser, displayEnv: testDisplay });
  try {
    const account = await created.sessions.ensureAccount("Alba", "c-alba");
    const epoch = created.sessions.sessionGeneration(account.id);
    await created.sessions.markLoginRequired(account.id, { readEpoch: epoch });
    const after = await created.sessions.getAccount(account.id);
    assert.equal(after.sessionRejected, true);
    assert.equal(after.connection, "login_required");
  } finally {
    await created.close?.();
    await removeDir(dir);
  }
});

test("la primera lectura espera su turno en vez de fallar por solaparse", async () => {
  let busy = 3;
  const waits: number[] = [];
  let calls = 0;
  const result = await readWhenFree(
    () => busy-- > 0,
    async () => {
      calls += 1;
      return { alreadyRunning: false, value: "ok" };
    },
    { stepMs: 10, sleep: async () => undefined, onWait: (ms) => waits.push(ms) },
  );
  assert.equal(result.value, "ok");
  assert.equal(calls, 1);
  assert.deepEqual(waits, [30]);
});

test("si aun así le tocó «en curso», reintenta y no se rinde a la primera", async () => {
  const answers = [true, true, false];
  let calls = 0;
  const result = await readWhenFree(
    () => false,
    async () => ({ alreadyRunning: answers[calls++] }),
    { sleep: async () => undefined },
  );
  assert.equal(calls, 3);
  assert.equal(result.alreadyRunning, false);
});
