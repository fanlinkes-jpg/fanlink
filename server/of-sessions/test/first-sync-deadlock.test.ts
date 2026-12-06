import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { writeEncryptedSession } from "../crypto.ts";
import { createSessionRuntime } from "../runtime.ts";
import type { BrowserFactory } from "../sessions/browser-factory.ts";
import { onlyFansSite } from "../sessions/onlyfans.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { accountApiBusy, clearAccountChatPace, withAccountApi, withAccountApiUi } from "../sync/api-list-pace.ts";
import { waitUntilAccountIdle } from "../sync/read-queue.ts";
import { clearAccountPauses } from "../sync/backoff.ts";
import { clearFanSpendCache } from "../sync/fan-spend.ts";
import { clearIdleRefresh, lastChatterActivity } from "../sync/idle-refresh.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import { removeDir, tempDataDir, TEST_SESSION_KEY, testConfig, testDisplay } from "./helpers.ts";

const RULES = {
  static_param: "param",
  format: "1:{}:{:x}:2",
  checksum_indexes: [0, 1],
  checksum_constants: [4, 6],
  checksum_constant: 10,
  app_token: "token",
  remove_headers: ["user-id"],
};

const browsers: BrowserFactory = {
  async launchPersistentContext() {
    throw new Error("chromium");
  },
  async launch() {
    throw new Error("chromium");
  },
};

const signedFetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("dynamic-rules")) return new Response(JSON.stringify(RULES), { status: 200 });
  if (url.includes("/messages")) return new Response(JSON.stringify({ list: [message("m-1")], hasMore: false }), { status: 200 });
  return new Response(JSON.stringify({ list: [thread("1")], hasMore: false }), { status: 200 });
}) as typeof fetch;

async function withRuntime(run: (created: Awaited<ReturnType<typeof createSessionRuntime>>, accountId: string) => Promise<void>): Promise<void> {
  clearSignRulesCache();
  clearAccountChatPace();
  clearAccountPauses();
  clearFanSpendCache();
  clearIdleRefresh();
  const dataDir = await tempDataDir();
  let clock = 1_700_000_000_000;
  const created = await createSessionRuntime({
    config: testConfig(dataDir, { openLoginOnInvalidate: false }),
    site: onlyFansSite,
    browserFactory: browsers,
    displayEnv: testDisplay,
    fetch: signedFetch,
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms;
    },
  });
  try {
    const account = await created.store.create("Conectada");
    await writeEncryptedSession(path.join(dataDir, "sessions", `${account.id}.json`), storedState(), TEST_SESSION_KEY);
    await created.store.update(account.id, { hasStorageState: true, status: "active" });
    await run(created, account.id);
  } finally {
    clearSignRulesCache();
    clearAccountChatPace();
    clearAccountPauses();
    clearIdleRefresh();
    await created.close();
    await removeDir(dataDir);
  }
}

async function within<T>(promise: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ done: false }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), ms);
  });
  try {
    return await Promise.race([promise.then((value) => ({ done: true as const, value })), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

test("meter readCreatorChats dentro de withAccountApi cuelga para siempre (el interbloqueo de kickFirstSync)", async () => {
  await withRuntime(async (created, accountId) => {
    const nested = await within(withAccountApi(accountId, () => created.sessions.readCreatorChats(accountId)), 1_500);
    assert.equal(nested.done, false);
  });
});

test("la primera lectura llama a readCreatorChats sin withAccountApi alrededor y termina", async () => {
  await withRuntime(async (created, accountId) => {
    const read = await within(created.sessions.readCreatorChats(accountId), 5_000);
    assert.equal(read.done, true);
    if (read.done) assert.equal(read.value.reason?.includes("sincronización en curso") ?? false, false);
    // La cuenta queda libre: otra lectura en cola pasa.
    const again = await within(created.sessions.readPacedChats(accountId, "list"), 5_000);
    assert.equal(again.done, true);
  });
});

test("kickFirstSync no vuelve a meter la lectura de chats dentro de withAccountApi", async () => {
  const source = await readFile(path.join(import.meta.dirname, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  const start = source.indexOf("async function kickFirstSync(");
  const end = source.indexOf("function bootSyncLoop(");
  assert.ok(start > 0 && end > start);
  const body = source.slice(start, end);
  assert.equal(/withAccountApi(Ui)?\(/.test(body), false);
  assert.ok(body.includes("sessions.readCreatorChats(accountId)"));
});

test("las lecturas de los bucles son de fondo y no marcan actividad; la bandeja abierta y «Sincronizar» a mano sí", async () => {
  await withRuntime(async (created, accountId) => {
    await created.sessions.readCreatorChats(accountId);
    await created.sessions.readPacedChats(accountId, "list");
    // Segunda lista pedida enseguida: «la lista firmada espera el ritmo». Tampoco marca actividad.
    const waiting = await created.sessions.readPacedChats(accountId, "list");
    assert.match(waiting.reason ?? "", /espera el ritmo/);
    assert.equal(lastChatterActivity(accountId), null);
    await created.sessions.readPacedChats(accountId, "all", ["1"], "ui");
    assert.notEqual(lastChatterActivity(accountId), null);
    clearIdleRefresh();
    await created.sessions.readCreatorChats(accountId, "ui");
    assert.notEqual(lastChatterActivity(accountId), null);
  });
});

function thread(id: string) {
  return {
    withUser: { id, name: `Fan ${id}` },
    lastMessage: { id: `p-${id}`, text: "previo", createdAt: "2026-11-12T00:00:00.000Z", fromUser: { id } },
    unreadMessagesCount: 0,
  };
}

function message(id: string) {
  return { id, text: "hola", createdAt: "2026-11-12T00:00:01.000Z", fromUser: { id: "fan" } };
}

function storedState(): StorageStateFile {
  return {
    cookies: [cookie("auth_id", "42"), cookie("sess", "ok")],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

function cookie(name: string, value: string): StorageStateFile["cookies"][number] {
  return {
    name,
    value,
    domain: ".onlyfans.com",
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
  };
}

test("el 401 de pullOlder (histórico) pasa la generación de la sesión leída antes de la petición", async () => {
  const source = await readFile(path.join(import.meta.dirname, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  const start = source.indexOf("async function pullOlder(");
  const end = source.indexOf("async function finishApiRead(");
  const body = source.slice(start, end);
  assert.ok(body.indexOf("sessions.sessionGeneration(accountId)") > 0);
  assert.ok(body.indexOf("sessions.sessionGeneration(accountId)") < body.indexOf("readStorageState"));
  assert.ok(body.includes("noteApiSessionRejected(accountId, epoch)"));
});

test("kickFirstSync reclama la cuenta antes de cualquier await para no duplicar la lectura", async () => {
  const source = await readFile(path.join(import.meta.dirname, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  const start = source.indexOf("async function kickFirstSync(");
  const end = source.indexOf("function bootSyncLoop(");
  const body = source.slice(start, end);
  const claimAt = body.indexOf("claimFirstSync(accountId)");
  const firstAwait = body.indexOf("await ");
  assert.ok(claimAt > 0 && firstAwait > claimAt, "claimFirstSync va antes del primer await");
  assert.ok(body.includes("releaseFirstSync(accountId)"));
});

test("el borrado espera a que la cuenta esté libre antes de encolar, no dentro de la cola", async () => {
  const source = await readFile(path.join(import.meta.dirname, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  const start = source.indexOf("export async function deleteCreatorAccountView(");
  const end = source.indexOf("await afterDropCommitRows", start);
  assert.ok(start > 0 && end > start);
  const body = source.slice(start, end);
  assert.equal(/withAccountApiUi\([^;]*waitUntilAccountIdle/.test(body), false);
  assert.match(body, /await waitUntilAccountIdle\(/);
  assert.equal(/withAccountApiUi\(/.test(body), false);

  clearAccountChatPace();
  const accountId = "acc-del-idle";
  let releaseHeld!: () => void;
  const held = withAccountApi(accountId, () => new Promise<void>((resolve) => { releaseHeld = resolve; }));
  const stuck = withAccountApiUi(accountId, () => waitUntilAccountIdle(() => accountApiBusy(accountId), { stepMs: 10, maxWaitMs: 80 }));
  const bad = await within(stuck, 120);
  assert.equal(bad.done, false, "encolar la espera ocupa la cola que la lectura necesita");
  releaseHeld();
  await held;
  await stuck.then(() => undefined, () => undefined);
  const started = Date.now();
  await waitUntilAccountIdle(() => accountApiBusy(accountId), { stepMs: 5, maxWaitMs: 200 });
  let ran = false;
  await withAccountApiUi(accountId, async () => { ran = true; });
  assert.equal(ran, true);
  assert.ok(Date.now() - started < 200, "esperar antes de encolar termina enseguida si la cuenta ya está libre");
});

test("kickFirstSync recompueba la pausa antes de guardar y antes de la segunda lectura", async () => {
  const source = await readFile(path.join(import.meta.dirname, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  const start = source.indexOf("async function kickFirstSync(");
  const end = source.indexOf("function bootSyncLoop(");
  const body = source.slice(start, end);
  const firstSave = body.indexOf("saveChatRead(");
  const secondRead = body.indexOf("sessions.readCreatorData(");
  const firstBlock = body.indexOf("firstSyncBlocked(");
  const secondBlock = body.indexOf("firstSyncBlocked(", firstBlock + 1);
  const thirdBlock = body.indexOf("firstSyncBlocked(", secondBlock + 1);
  assert.ok(firstBlock > 0 && firstBlock < firstSave, "pausa comprobada antes de saveChatRead");
  assert.ok(secondBlock > firstSave && secondBlock < secondRead, "pausa comprobada otra vez antes de readCreatorData");
  assert.ok(thirdBlock > secondRead, "pausa comprobada otra vez antes de guardar la segunda lectura");
});
