import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheKeys, persistId } from "./cache-keys.ts";
import { CACHE_MAX_AGE_MS, CACHE_SCHEMA, MOBILE_LIMITS, type CacheLimits } from "./cache-policy.ts";
import { CACHE_DB_PREFIX, WORKSPACE_ID, cacheDbName, createCachePersistence, wipeClientCache, type CacheKV } from "./cache-store.ts";

function memoryKV(options: { quotaAfter?: number } = {}) {
  const map = new Map<string, unknown>();
  let writes = 0;
  const kv: CacheKV = {
    get: async (id) => map.get(id),
    set: async (id, value) => {
      writes += 1;
      if (options.quotaAfter != null && writes > options.quotaAfter) {
        const error = new Error("The quota has been exceeded.");
        error.name = "QuotaExceededError";
        throw error;
      }
      map.set(id, structuredClone(value));
    },
    del: async (id) => {
      map.delete(id);
    },
    entries: async () => [...map.entries()],
    clear: async () => map.clear(),
  };
  return { kv, map };
}

function setup(options: { limits?: CacheLimits; saveChats?: boolean; quotaAfter?: number; now?: number } = {}) {
  const { kv, map } = memoryKV({ quotaAfter: options.quotaAfter });
  let now = options.now ?? 1_000_000;
  let saveChats = options.saveChats ?? true;
  const disabled: string[] = [];
  const persistence = createCachePersistence({
    kv,
    now: () => now,
    limits: () => options.limits ?? MOBILE_LIMITS,
    saveChats: () => saveChats,
    onDisabled: (reason) => disabled.push(reason),
  });
  return {
    persistence, map, disabled,
    tick: (ms: number) => { now += ms; },
    setSaveChats: (value: boolean) => { saveChats = value; },
  };
}

const page = (n: number) => ({ done: true, messages: Array.from({ length: n }, (_, i) => ({ creatorId: "c1", threadKey: "t", messageKey: `m${i}`, sentAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), body: "hola", media: null, mediaPreview: null })) });

test("una entrada por consulta, recortada; lo que no es de un dominio guardable no se escribe", async () => {
  const { persistence, map } = setup();
  assert.equal(persistence.schedule(cacheKeys.creatorReads("dashboard"), { fans: [1, 2, 3] }, 1), false);
  assert.equal(persistence.schedule(cacheKeys.chatThread("c1", "t1"), page(100), 5), true);
  assert.equal(persistence.schedule(cacheKeys.chatThread("c2", "t1"), page(1), 6), true);
  await persistence.flush();
  assert.equal(map.size, 2);
  const stored = map.get(persistId(cacheKeys.chatThread("c1", "t1"))) as { data: { messages: unknown[] }; updatedAt: number; schema: number };
  assert.equal(stored.data.messages.length, MOBILE_LIMITS.threadMessages);
  assert.equal(stored.updatedAt, 5);
  assert.equal(stored.schema, CACHE_SCHEMA);
});

test("tope por dominio: con muchos hilos se quedan los más recientes", async () => {
  const { persistence, map } = setup();
  for (let i = 0; i < 30; i += 1) persistence.schedule(cacheKeys.chatThread("c1", `t${i}`), page(2), 100 + i);
  await persistence.flush();
  assert.equal(map.size, MOBILE_LIMITS.perDomain.thread);
  assert.ok(map.has(persistId(cacheKeys.chatThread("c1", "t29"))));
  assert.ok(!map.has(persistId(cacheKeys.chatThread("c1", "t0"))));
});

test("tope total (LRU) y tope por entrada", async () => {
  const limits: CacheLimits = { ...MOBILE_LIMITS, totalMaxBytes: 3_000, entryMaxBytes: 1_000 };
  const { persistence, map } = setup({ limits });
  for (let i = 0; i < 15; i += 1) persistence.schedule(cacheKeys.chatThread("c1", `t${i}`), page(2), 100 + i);
  persistence.schedule(cacheKeys.chatThread("c9", "huge"), page(30), 999);
  await persistence.flush();
  assert.ok(!map.has(persistId(cacheKeys.chatThread("c9", "huge"))), "una entrada demasiado grande no se guarda");
  assert.ok(persistence.stats().bytes <= limits.totalMaxBytes);
  assert.ok(map.has(persistId(cacheKeys.chatThread("c1", "t14"))), "la más reciente se queda");
  assert.ok(!map.has(persistId(cacheKeys.chatThread("c1", "t0"))), "la más vieja sale");
});

test("cuota llena: se borra lo guardado, se desactiva en esta sesión y la app sigue", async () => {
  const { persistence, map, disabled } = setup({ quotaAfter: 1 });
  persistence.schedule(cacheKeys.chatThread("c1", "a"), page(1), 1);
  await persistence.flush();
  persistence.schedule(cacheKeys.chatThread("c1", "b"), page(1), 2);
  await assert.doesNotReject(persistence.flush());
  assert.deepEqual(disabled, ["quota"]);
  assert.equal(map.size, 0);
  assert.equal(persistence.disabled(), true);
  assert.equal(persistence.schedule(cacheKeys.chatThread("c1", "c"), page(1), 3), false);
  assert.equal(await persistence.writeWorkspace({ userId: "u", version: 1, state: {}, access: null }), false);
});

test("al restaurar se descarta lo caducado, de otro esquema, sensible o de chats si están apagados", async () => {
  const { persistence, map, tick, setSaveChats } = setup();
  persistence.schedule(cacheKeys.chatThread("c1", "t1"), page(1), 1);
  persistence.schedule(cacheKeys.creatorSessions(), [{ creatorId: "c1", proxyLabel: "x" }], 1);
  await persistence.flush();
  map.set("q:[\"vault\",\"mirror\",\"c1\",\"\",\"\",\"full\"]", { schema: CACHE_SCHEMA - 1, key: ["vault", "mirror", "c1", "", "", "full"], domain: "vaultMirror", data: {}, updatedAt: 1, savedAt: 1_000_000, bytes: 2 });
  map.set(persistId(cacheKeys.fanCard("c1", "f1")), { schema: CACHE_SCHEMA, key: cacheKeys.fanCard("c1", "f1"), domain: "fanCard", data: { cookie: "sess=abc" }, updatedAt: 1, savedAt: 1_000_000, bytes: 2 });
  setSaveChats(false);
  const restored = await persistence.restore();
  assert.deepEqual(restored.map((entry) => entry.domain), ["sessions"]);
  assert.equal(map.size, 1);
  tick(CACHE_MAX_AGE_MS + 1);
  assert.deepEqual(await persistence.restore(), []);
  assert.equal(map.size, 0);
});

test("apagar «Guardar chats» borra bandeja, hilos, fichas y la copia del espacio; sesiones y bóveda se quedan", async () => {
  const { persistence, map } = setup();
  persistence.schedule(cacheKeys.chatsInbox(), { threads: [] }, 1);
  persistence.schedule(cacheKeys.chatThread("c1", "t1"), page(1), 1);
  persistence.schedule(cacheKeys.fanCard("c1", "f1"), { creatorId: "c1", fanKey: "f1", tips: [], purchases: [] }, 1);
  persistence.schedule(cacheKeys.creatorSessions(), [], 1);
  persistence.schedule(cacheKeys.vaultMirror("c1", null, null, "full"), { items: [] }, 1);
  await persistence.flush();
  await persistence.writeWorkspace({ userId: "u1", version: 3, state: { fans: [] }, access: null });
  assert.equal(map.size, 6);
  await persistence.removeChatData();
  assert.deepEqual([...map.keys()].sort(), [persistId(cacheKeys.creatorSessions()), persistId(cacheKeys.vaultMirror("c1", null, null, "full"))].sort());
});

test("quitar acceso a una creadora borra solo lo suyo", async () => {
  const { persistence, map } = setup();
  persistence.schedule(cacheKeys.chatThread("c1", "t1"), page(1), 1);
  persistence.schedule(cacheKeys.chatThread("c2", "t1"), page(1), 1);
  persistence.schedule(cacheKeys.vaultMirror("c1", null, null, "full"), { items: [] }, 1);
  await persistence.flush();
  await persistence.removeCreators(["c1"]);
  assert.deepEqual([...map.keys()], [persistId(cacheKeys.chatThread("c2", "t1"))]);
});

test("copia del espacio: solo la lee su dueño, caduca y respeta el tope", async () => {
  const { persistence, tick } = setup();
  assert.equal(await persistence.writeWorkspace({ userId: "u1", version: 7, state: { creators: [] }, access: { userId: "u1" } }), true);
  assert.equal((await persistence.readWorkspace("u1"))?.version, 7);
  assert.equal(await persistence.readWorkspace("u2"), null, "otra persona en el mismo navegador no la ve");
  assert.equal(await persistence.writeWorkspace({ userId: "u1", version: 8, state: { blob: "x".repeat(MOBILE_LIMITS.workspaceMaxBytes) }, access: null }), false);
  assert.equal(await persistence.readWorkspace("u1"), null, "si no cabe, se borra la anterior");
  await persistence.writeWorkspace({ userId: "u1", version: 9, state: { creators: [] }, access: null });
  tick(CACHE_MAX_AGE_MS + 1);
  assert.equal(await persistence.readWorkspace("u1"), null);
  assert.equal(await persistence.writeWorkspace({ userId: "u1", version: 10, state: { creators: [{ proxy: "http://u:p@h" }] }, access: null }), false, "nunca con un proxy dentro");
});

test("cambio de usuario: cada persona y agencia tiene su base; se borran las demás y se queda la nueva", async () => {
  const a = cacheDbName("user-a");
  const b = cacheDbName("user-b");
  assert.notEqual(a, b);
  assert.notEqual(cacheDbName("user-a", "agencia-2"), a);
  assert.equal(cacheDbName("user-a"), a, "estable entre sesiones");
  assert.ok(a.startsWith(CACHE_DB_PREFIX));
  assert.ok(!a.includes("user-a"), "el id no va en claro");
  const calls: string[] = [];
  const deleted = await wipeClientCache({
    listDbNames: async () => [a, b, "otra-app"],
    deleteDb: async (name) => { calls.push(`del:${name}`); },
    clearMemory: () => calls.push("memory"),
    closeOpen: async () => { calls.push("close"); },
    notifyTabs: () => calls.push("tabs"),
    removeLocal: () => calls.push("local"),
    keep: b,
  });
  assert.deepEqual(deleted, [a]);
  assert.deepEqual(calls, ["memory", "tabs", "close", `del:${a}`, "local"]);
});

test("cerrar sesión: se borra la memoria, todas las bases fanlink-cache-* y se avisa a las otras pestañas", async () => {
  const names = [cacheDbName("u1"), cacheDbName("u2"), "fanlink-otra-cosa"];
  const calls: string[] = [];
  const deleted = await wipeClientCache({
    listDbNames: async () => names,
    deleteDb: async (name) => {
      if (name === names[1]) throw new Error("blocked");
      calls.push(`del:${name}`);
    },
    clearMemory: () => calls.push("memory"),
    closeOpen: async () => { calls.push("close"); },
    notifyTabs: () => calls.push("tabs"),
    removeLocal: () => calls.push("local"),
  });
  assert.deepEqual(deleted, [names[0]], "una base bloqueada no corta el borrado del resto");
  assert.deepEqual(calls, ["memory", "tabs", "close", `del:${names[0]}`, "local"]);
});

test("el id de la copia del espacio no choca con las consultas", () => {
  assert.ok(!persistId(cacheKeys.chatsInbox()).startsWith(WORKSPACE_ID + ":"));
  assert.notEqual(persistId(cacheKeys.chatsInbox()), WORKSPACE_ID);
});
