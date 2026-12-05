import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, mock, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  clearAccountChatPace, VAULT_CHAT_MAX_WAIT_MS, withAccountApi, withAccountApiChat, withAccountApiChatBulk, withAccountApiVault,
} from "../sync/api-list-pace.ts";
import { MESSAGE_ACTION_TIMEOUT_MS, MESSAGE_ACTION_TIMEOUT_REASON, writeMessageAction } from "../sync/message-actions.ts";
import { VAULT_MEDIA_LIMIT } from "../sync/of-chat-api.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { ReadSql } from "../sync/store.ts";
import { vaultTailBusy } from "../sync/vault-pace.ts";
import { clearVaultWalkCache, continueVaultSlowly, VAULT_PREFETCH_GAP_MS, vaultPrefetchEnabled, vaultPrefetchWaitMs } from "../sync/vault-walk.ts";
import { pendingVaultThumbs } from "../sync/vault-read.ts";

// Sin probar contra OnlyFans: las respuestas son inventadas con la forma que ya lee el código.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RULES = {
  static_param: "param",
  format: "1:{}:{:x}:2",
  checksum_indexes: [0, 1],
  checksum_constants: [5, 5],
  checksum_constant: 10,
  app_token: "token",
  remove_headers: ["user-id"],
};
const MIGRATIONS = ["0037_vault_mirror.sql", "0038_vault_fan_filter.sql", "0040_vault_full_tags.sql", "0042_vault_paid_with.sql", "0044_vault_thumb_page.sql", "0050_vault_list_counts.sql", "0051_vault_list_media.sql"];

let keep: ReturnType<typeof setInterval> | undefined;
before(() => { keep = setInterval(() => undefined, 1000); });
after(() => { if (keep) clearInterval(keep); });

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function asSql(db: PGlite): ReadSql {
  return { async query<T>(text: string, params?: unknown[]): Promise<T[]> { return (await db.query<T>(text, params)).rows; } };
}

function storedState(): StorageStateFile {
  const cookie = (name: string, value: string) => ({ name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const });
  return {
    cookies: [cookie("auth_id", "42"), cookie("sess", "ok")],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

function vaultOf(total: number, hits: string[]): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const href = String(input);
    if (href.includes("dynamic-rules")) return Response.json(RULES);
    const url = new URL(href);
    if (url.pathname.endsWith("/vault/lists")) return Response.json({ list: [], hasMore: false });
    if (url.pathname.endsWith("/vault/media")) {
      const offset = Number(url.searchParams.get("offset") ?? "0");
      hits.push(String(offset));
      const count = Math.max(0, Math.min(VAULT_MEDIA_LIMIT, total - offset));
      return Response.json({ list: Array.from({ length: count }, (_, i) => ({ id: offset + i + 1, type: "photo" })), hasMore: offset + count < total });
    }
    return new Response("no", { status: 404 });
  }) as typeof fetch;
}

async function untilIdle(creatorId: string, ms = 30_000): Promise<void> {
  const limit = Date.now() + ms;
  while (vaultTailBusy(creatorId) && Date.now() < limit) await tick(25);
}

// ── Punto 2: el chat no espera más de unos segundos detrás de la bóveda ─────────────────────────────

test("con la bóveda abierta y dos peticiones suyas esperando, el chat sale tras VAULT_CHAT_MAX_WAIT_MS y no a los ~65 s", async () => {
  clearAccountChatPace();
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const order: string[] = [];
    const releases: Array<() => void> = [];
    const hold = (name: string) => withAccountApiVault("acc-starve", async () => {
      order.push(name);
      await new Promise<void>((resolve) => { releases.push(resolve); });
    });
    // Una petición en curso ocupa la cuenta; detrás esperan dos de bóveda y la del chat.
    const blocker = withAccountApi("acc-starve", () => new Promise<void>((resolve) => { releases.push(resolve); }));
    await tick();
    const v1 = hold("bóveda1");
    const v2 = hold("bóveda2");
    const v3 = hold("bóveda3");
    const queuedAt = Date.now();
    const chat = withAccountApiChat("acc-starve", async () => { order.push(`chat@${Date.now() - queuedAt}`); });
    const finish = async (): Promise<void> => { mock.timers.tick(2_000); releases.shift()?.(); await tick(); };
    await finish(); // termina el blocker (t=2 s): arranca bóveda1 (el chat lleva 2 s < 3 s)
    assert.deepEqual(order, ["bóveda1"]);
    await finish(); // termina bóveda1 (t=4 s): el chat lleva 4 s ≥ 3 s, sale antes que bóveda2
    assert.equal(order[1]?.startsWith("chat@"), true, order.join(","));
    const waited = Number(order[1]?.slice(5));
    assert.ok(waited <= VAULT_CHAT_MAX_WAIT_MS + 2_000, `el chat esperó ${waited} ms`);
    await finish(); // termina el chat: la bóveda sigue después
    assert.equal(order[2], "bóveda2");
    await finish();
    await finish();
    await Promise.all([blocker, v1, v2, v3, chat]);
    assert.deepEqual(order.filter((x) => x.startsWith("bóveda")), ["bóveda1", "bóveda2", "bóveda3"], "la bóveda no se pierde ni se reordena");
  } finally {
    mock.timers.reset();
    clearAccountChatPace();
  }
});

test("la bóveda sigue por delante del chat mientras el chat no lleve más de VAULT_CHAT_MAX_WAIT_MS (prioridad máxima tras un envío)", async () => {
  clearAccountChatPace();
  mock.timers.enable({ apis: ["Date"], now: 5_000_000 });
  try {
    const order: string[] = [];
    let release!: () => void;
    const blocker = withAccountApi("acc-prio", () => new Promise<void>((resolve) => { release = resolve; }));
    await tick();
    const chat = withAccountApiChat("acc-prio", async () => { order.push("chat"); });
    const vault = withAccountApiVault("acc-prio", async () => { order.push("bóveda"); });
    mock.timers.tick(VAULT_CHAT_MAX_WAIT_MS - 1);
    release();
    await Promise.all([blocker, chat, vault]);
    assert.deepEqual(order, ["bóveda", "chat"], order.join(","));
  } finally {
    mock.timers.reset();
    clearAccountChatPace();
  }
});

// ── Punto 4: «Anular envío» no sube la espera del chatter ───────────────────────────────────────────

test("un lote de anulaciones en el carril chat cede el turno: el chat del chatter sale antes que las anulaciones que quedan", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const blocker = withAccountApi("acc-bulk", () => new Promise<void>((resolve) => { release = resolve; }));
  await tick();
  const unsends = [1, 2, 3, 4].map((n) => withAccountApiChatBulk("acc-bulk", async () => { order.push(`anular${n}`); }));
  // El chatter pide algo DESPUÉS de las anulaciones: antes esperaba detrás de todas (FIFO del carril).
  const chat = withAccountApiChat("acc-bulk", async () => { order.push("chat"); });
  release();
  await Promise.all([blocker, chat, ...unsends]);
  assert.equal(order[0], "chat", order.join(","));
  assert.deepEqual(order.slice(1), ["anular1", "anular2", "anular3", "anular4"], "las anulaciones siguen en orden");
  clearAccountChatPace();
});

test("las anulaciones siguen por delante del fondo (carril chat) aunque cedan ante el chatter", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const blocker = withAccountApi("acc-bulk2", () => new Promise<void>((resolve) => { release = resolve; }));
  await tick();
  const fondo = withAccountApi("acc-bulk2", async () => { order.push("fondo"); });
  const anular = withAccountApiChatBulk("acc-bulk2", async () => { order.push("anular"); });
  release();
  await Promise.all([blocker, fondo, anular]);
  assert.deepEqual(order, ["anular", "fondo"], order.join(","));
  clearAccountChatPace();
});

test("una anulación que OnlyFans no contesta suelta el turno al agotar el tope y no se da por hecha", async () => {
  assert.ok(MESSAGE_ACTION_TIMEOUT_MS <= 10_000, "tope corto");
  const hung = (async (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("abort")));
  })) as typeof fetch;
  const started = Date.now();
  const result = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account: { creatorId: "c1", accountId: "a1", handle: "ana", userId: "42", label: "Ana" },
    state: storedState(),
    deps: {
      rules: { staticParam: "param", format: "1:{}:{:x}:2", checksumIndexes: [0, 1], checksumConstants: [50, 50], checksumConstant: 100, appToken: "token", removeHeaders: ["user-id"] },
      now: () => 1_700_000_000_000,
      fetch: hung,
    },
    request: { action: "unsend", messageId: "9", fanId: "2" },
    timeoutMs: 60,
  });
  assert.ok(Date.now() - started < 2_000, "no se queda colgada");
  assert.equal(result.ok, false);
  assert.equal(result.wrote, false);
  assert.equal(result.reason, MESSAGE_ACTION_TIMEOUT_REASON);
});

test("cableado: «Anular envío» del masivo usa el carril chat en lote y la anulación suelta del chatter, el carril chat normal", async () => {
  const source = await readFile(path.join(root, "src/lib/of-sessions-runtime.server.ts"), "utf8");
  assert.match(source, /gatedUnsendWriter\(account\.id, process\.env, \(request\) => withAccountApiChatBulk\(account\.id, \(\) => writeMessageAction\(/);
  assert.match(source, /const wrote = await withAccountApiChat\(account\.id, \(\) => writeMessageAction\(/);
});

// ── Punto 3: FANLINK_VAULT_PREFETCH y pausa entre páginas ───────────────────────────────────────────

test("FANLINK_VAULT_PREFETCH=false apaga la precarga de fondo también para el recorrido de /api/vault-query (refreshVault)", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = new PGlite();
  for (const file of MIGRATIONS) await db.exec(await readFile(path.join(root, "migrations", file), "utf8"));
  const hits: string[] = [];
  const before = process.env.FANLINK_VAULT_PREFETCH;
  try {
    assert.equal(vaultPrefetchEnabled({}), true);
    assert.equal(vaultPrefetchEnabled({ FANLINK_VAULT_PREFETCH: "true" }), true);
    assert.equal(vaultPrefetchEnabled({ FANLINK_VAULT_PREFETCH: "false" }), false);
    process.env.FANLINK_VAULT_PREFETCH = "false";
    // Igual que refreshVault: sin el parámetro `prefetch`, lo decide la variable.
    continueVaultSlowly({ creatorId: "3zk7kbr", listId: "all", offset: 40, state: storedState(), fetch: vaultOf(400, hits), now: () => 1_700_000_000_000, sql: asSql(db), sleep: async () => undefined, follow: false });
    await tick(100);
    assert.equal(vaultTailBusy("3zk7kbr"), false, "no arranca ninguna lectura de fondo");
    assert.deepEqual(hits, [], "ni una petición a OnlyFans");
    const route = await readFile(path.join(root, "src/routes/api/vault-query.ts"), "utf8");
    assert.match(route, /continueVaultSlowly\(\{/, "refreshVault pasa por continueVaultSlowly, que mira la variable");
  } finally {
    if (before === undefined) delete process.env.FANLINK_VAULT_PREFETCH;
    else process.env.FANLINK_VAULT_PREFETCH = before;
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("la precarga de fondo pausa entre páginas (VAULT_PREFETCH_GAP_MS) y no pide 250 páginas seguidas", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = new PGlite();
  for (const file of MIGRATIONS) await db.exec(await readFile(path.join(root, "migrations", file), "utf8"));
  const hits: string[] = [];
  const sleeps: number[] = [];
  const before = process.env.FANLINK_VAULT_PREFETCH;
  delete process.env.FANLINK_VAULT_PREFETCH;
  try {
    assert.equal(vaultPrefetchWaitMs(0), VAULT_PREFETCH_GAP_MS);
    assert.ok(vaultPrefetchWaitMs(1) > VAULT_PREFETCH_GAP_MS && vaultPrefetchWaitMs(1) <= VAULT_PREFETCH_GAP_MS + 1_000);
    // 190 medios; la persona ya vio la página 0: la precarga hace 40, 80, 120 y 160.
    continueVaultSlowly({ creatorId: "3zk7kbr", listId: "all", offset: 40, state: storedState(), fetch: vaultOf(190, hits), now: () => 1_700_000_000_000, sql: asSql(db), sleep: async (ms) => { sleeps.push(ms); }, follow: false });
    await untilIdle("3zk7kbr");
    assert.deepEqual(hits, ["40", "80", "120", "160"]);
    const pauses = sleeps.filter((ms) => ms >= VAULT_PREFETCH_GAP_MS && ms <= VAULT_PREFETCH_GAP_MS + 1_000);
    assert.equal(pauses.length, 3, `una pausa tras cada página salvo la última: ${sleeps.join(",")}`);
  } finally {
    if (before !== undefined) process.env.FANLINK_VAULT_PREFETCH = before;
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});
