import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { writeEncryptedSession } from "../crypto.ts";
import { createSessionRuntime } from "../runtime.ts";
import type { BrowserFactory } from "../sessions/browser-factory.ts";
import { onlyFansSite } from "../sessions/onlyfans.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { clearAccountChatPace } from "../sync/api-list-pace.ts";
import { clearAccountPauses } from "../sync/backoff.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import { firstChatScrollProbeOffset } from "../sync/of-chat-api.ts";
import { bindSignedViews, loadMoreChatsSignedView, resetChatScrollState } from "../sync/signed-views.ts";
import type { ReadSql } from "../sync/store.ts";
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

const row = (id: number) => ({ id, withUser: { id, name: `Fan ${id}` }, lastMessage: { id: id * 10, text: "hola", createdAt: "2026-12-02T10:00:00.000Z", fromUser: { id } }, unreadMessagesCount: 0 });

/** OnlyFans con 100 hilos (ids 1..100), 20 por página. Devuelve los offsets pedidos. */
async function scrollCase(knownIds: number[], run: () => Promise<unknown>): Promise<number[]> {
  clearSignRulesCache();
  clearAccountPauses();
  clearAccountChatPace();
  resetChatScrollState();
  const dataDir = await tempDataDir();
  const offsets: number[] = [];
  const created = await createSessionRuntime({
    config: testConfig(dataDir, { openLoginOnInvalidate: false }),
    site: onlyFansSite,
    browserFactory: closedBrowser(),
    displayEnv: testDisplay,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("dynamic-rules")) return Response.json(RULES);
      if (!url.includes("/chats?")) return new Response("{}", { status: 404 });
      const offset = Number(new URL(url).searchParams.get("offset") ?? "0");
      offsets.push(offset);
      const list = Array.from({ length: 20 }, (_, i) => row(offset + i + 1)).filter((item) => item.id <= 100);
      return Response.json({ list, hasMore: offset + 20 < 100 });
    }) as typeof fetch,
  });
  const sql: ReadSql = {
    async query<T>(text: string): Promise<T[]> {
      if (text.startsWith("select thread_key")) return knownIds.map((id) => ({ thread_key: String(id) })) as T[];
      return [];
    },
  };
  bindSignedViews({
    accessFor: (userId) => Promise.resolve({ userId, role: "owner" as const, perms: [], creatorIds: [] }),
    sessions: async () => created.sessions,
    sql: async () => sql,
  });
  try {
    const account = await created.store.create("Scroll", "3zk7kbr");
    await writeEncryptedSession(path.join(dataDir, "sessions", `${account.id}.json`), storedState(), TEST_SESSION_KEY);
    await created.store.update(account.id, { hasStorageState: true, status: "active", connection: "live", sessionRejected: false });
    await run();
    return offsets;
  } finally {
    clearSignRulesCache();
    clearAccountPauses();
    clearAccountChatPace();
    resetChatScrollState();
    await created.close();
    await removeDir(dataDir);
  }
}

test("CDF-51: si el fondo se cortó antes del tope, el scroll recorre desde el principio y no salta hilos", async () => {
  // El fondo solo guardó la primera página (1..20); el tope por defecto es 60.
  const known = Array.from({ length: 20 }, (_, i) => i + 1);
  let added = 0;
  const offsets = await scrollCase(known, async () => {
    const result = await loadMoreChatsSignedView("dueña", { creatorId: "3zk7kbr" });
    added = result.added;
  });
  // Comprobación del último tramo del fondo (40), luego desde 0: la página 0 ya está guardada, la 20 trae hilos nuevos.
  assert.deepEqual(offsets.slice(0, 3), [40, 0, 20]);
  assert.equal(offsets.includes(60), false);
  assert.equal(added, 40);
});

test("CDF-51: si el fondo llegó al tope, el scroll sigue desde ahí y dos scrolls seguidos no repiten página", async () => {
  const known = Array.from({ length: 60 }, (_, i) => i + 1);
  const offsets = await scrollCase(known, async () => {
    await Promise.all([
      loadMoreChatsSignedView("dueña", { creatorId: "3zk7kbr" }),
      loadMoreChatsSignedView("otro", { creatorId: "3zk7kbr" }),
    ]);
  });
  assert.deepEqual(offsets, [40, 60, 80]);
});


test("la primera bajada comprueba cerca de los hilos ya guardados, no desde el tope del fondo", () => {
  assert.equal(firstChatScrollProbeOffset(60), 40);
  assert.equal(firstChatScrollProbeOffset(20), 40);
  assert.equal(firstChatScrollProbeOffset(0), 40);
  assert.equal(firstChatScrollProbeOffset(805), 780);
  assert.equal(firstChatScrollProbeOffset(80), 60);
});

test("si la base ya tiene más hilos que el tope del fondo, el scroll no vuelve a pedir las páginas ya guardadas", async () => {
  const known = Array.from({ length: 80 }, (_, i) => i + 1);
  let result = { ok: false, added: 0, done: false, reason: null as string | null };
  const offsets = await scrollCase(known, async () => {
    result = await loadMoreChatsSignedView("dueña", { creatorId: "3zk7kbr" });
  });
  assert.deepEqual(offsets, [60, 80]);
  assert.equal(result.ok, true);
  assert.equal(result.added, 20);
  assert.equal(result.done, true);
});

function closedBrowser(): BrowserFactory {
  return {
    async launchPersistentContext() { throw new Error("chromium"); },
    async launch() { throw new Error("chromium"); },
  };
}

function storedState(): StorageStateFile {
  return {
    cookies: [
      { name: "auth_id", value: "42", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
      { name: "sess", value: "ok", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
    ],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}
