import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  accountApiVaultWaiting, accountApiYieldWaiting, accountVaultOpen, clearAccountChatPace, closeAccountVault, noteVaultOpen,
  VAULT_OPEN_MAX_MS, VAULT_OPEN_MS, VAULT_OPEN_REST_MS, withAccountApi, withAccountApiChat, withAccountApiSend, withAccountApiVault,
} from "../sync/api-list-pace.ts";
import { fetchSignedChats } from "../sync/of-chat-api.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { Account } from "../types.ts";
import type { ReadSql } from "../sync/store.ts";
import { cachedVaultPage, pendingVaultThumbs, readChatVaultView } from "../sync/vault-read.ts";
import { clearVaultRefresh, refreshVaultInBackground, VAULT_REFRESH_MIN_GAP_MS, vaultHasMirrorLists, vaultRefreshBusy } from "../sync/vault-refresh.ts";
import { queryVaultForActor } from "../sync/vault-query.ts";
import { beginVaultTail, finishVaultTail, vaultTailBusy } from "../sync/vault-pace.ts";
import { boundVaultOffset, clearVaultWalkCache, VAULT_OFFSET_CAP, VAULT_PREFETCH_PAGES, vaultEndSeen } from "../sync/vault-walk.ts";
import { VAULT_MEDIA_LIMIT } from "../sync/of-chat-api.ts";
import { clampVaultOffset } from "../../../src/lib/vault-offset.ts";
import { normalizeVaultOffset } from "../sync/vault-thumbs.ts";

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

async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  for (const file of MIGRATIONS) await db.exec(await readFile(path.join(root, "migrations", file), "utf8"));
  return db;
}

/** Una bóveda de `total` fotos que OnlyFans reparte de 40 en 40 y cuenta las peticiones de medios. */
function vaultOf(total: number, hits: { media: string[] }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const href = String(input);
    if (href.includes("dynamic-rules")) return Response.json(RULES);
    const url = new URL(href);
    if (url.pathname.endsWith("/vault/lists")) return Response.json({ list: [], hasMore: false });
    if (url.pathname.endsWith("/vault/media")) {
      const offset = Number(url.searchParams.get("offset") ?? "0");
      hits.media.push(String(offset));
      const count = Math.max(0, Math.min(VAULT_MEDIA_LIMIT, total - offset));
      return Response.json({
        list: Array.from({ length: count }, (_, i) => ({ id: offset + i + 1, type: "photo" })),
        hasMore: offset + count < total,
      });
    }
    return new Response("no", { status: 404 });
  }) as typeof fetch;
}

function setup(db: PGlite, fetchImpl: typeof fetch, sleeps: number[] = []) {
  return {
    fetch: fetchImpl,
    now: () => 1_700_000_000_000,
    sql: asSql(db),
    sleep: async (ms: number) => { sleeps.push(ms); },
    access: { role: "owner" as const, perms: ["vault"] },
    sessions: vaultSessions("acc-carga"),
  };
}

async function untilIdle(creatorId: string, ms = 30_000): Promise<void> {
  const limit = Date.now() + ms;
  while (vaultTailBusy(creatorId) && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 25));
}

test("la precarga de fondo lee toda la bóveda y las páginas siguientes salen sin otra petición a OnlyFans", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  try {
    const deps = { ...setup(db, vaultOf(100, hits)), prefetch: true };
    const first = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 0 }, deps);
    assert.equal(first.items.length, 40);
    assert.equal(first.hasMore, true);
    await untilIdle("3zk7kbr");
    // 0, 40 y 80: cada página una sola vez (la primera por la persona, las otras dos por la precarga).
    assert.deepEqual(hits.media, ["0", "40", "80"]);
    const second = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 40, refresh: true }, deps);
    const third = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 80, refresh: true }, deps);
    assert.deepEqual(hits.media, ["0", "40", "80"], "servir la página precargada no pide nada más");
    assert.equal(second.items.length, 40);
    assert.equal(second.hasMore, true);
    assert.equal(second.nextOffset, 80);
    assert.equal(third.items.length, 20);
    assert.equal(third.hasMore, false);
    assert.equal(vaultEndSeen("3zk7kbr", "all", 1_700_000_000_000), true);
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("sin precarga activa no se lanza ninguna lectura de fondo", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  try {
    const first = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 0 }, setup(db, vaultOf(100, hits)));
    assert.equal(first.hasMore, true);
    assert.equal(vaultTailBusy("3zk7kbr"), false);
    assert.deepEqual(hits.media, ["0"]);
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("una página que pide la persona ya no espera 3-4,5 s de más: solo el hueco de 1,5 s por cuenta", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  const sleeps: number[] = [];
  try {
    const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 40, refresh: true }, setup(db, vaultOf(100, hits), sleeps));
    assert.equal(view.items.length, 40);
    assert.deepEqual(hits.media, ["40"]);
    assert.equal(sleeps.some((ms) => ms >= 3_000), false, `esperas: ${sleeps.join(",")}`);
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("la copia en disco de una bóveda a medias no dice «no hay más» hasta que OnlyFans lo diga", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  try {
    const deps = setup(db, vaultOf(60, hits));
    await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 0 }, deps);
    // El espejo tiene solo los 40 de la primera página: antes se daba por completo (hasMore=false).
    const partial = await cachedVaultPage(asSql(db), "3zk7kbr", "all", 0, 1_700_000_000_000);
    assert.equal(partial?.cached, true);
    assert.equal(partial?.items.length, 40);
    assert.equal(partial?.hasMore, true);
    // OnlyFans cierra la lista en la segunda página: ahora sí.
    await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 40, refresh: true }, deps);
    const whole = await cachedVaultPage(asSql(db), "3zk7kbr", "all", 40, 1_700_000_000_000);
    assert.equal(whole?.items.length, 20);
    assert.equal(whole?.hasMore, false);
    // Pasado el tiempo de la copia, deja de valer como «fin».
    const later = await cachedVaultPage(asSql(db), "3zk7kbr", "all", 40, 1_700_000_000_000 + 11 * 60 * 1000);
    assert.equal(later?.hasMore, true);
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("el tope de offset ya no corta en silencio una bóveda de más de 2 000 medios", () => {
  assert.ok(VAULT_OFFSET_CAP >= 5_000);
  assert.equal(boundVaultOffset(2_040, 2_000, () => undefined), 2_040);
  assert.equal(boundVaultOffset(VAULT_OFFSET_CAP + 40, VAULT_OFFSET_CAP, () => undefined), VAULT_OFFSET_CAP, "solo una cota de cordura");
  assert.ok(VAULT_OFFSET_CAP >= 100_000, "ya no hay tope práctico de 2 000 ni de 10 000");
  assert.equal(boundVaultOffset(12_040, 12_000, () => undefined), 12_040);
  assert.equal(clampVaultOffset(10_040), 10_040);
  assert.equal(normalizeVaultOffset(10_040), 10_040);
  assert.equal(clampVaultOffset(-5), 0);
  assert.equal(clampVaultOffset(Number.NaN), 0);
});

test("el espejo avisa de que la precarga sigue (loading) para que el panel lo vuelva a pedir", async () => {
  clearVaultWalkCache();
  const db = await freshDb();
  try {
    const ask = async () => (await queryVaultForActor(asSql(db), { userId: "dueña", role: "owner", perms: ["vault"] }, { creatorId: "3zk7kbr", remember: false })).payload.loading;
    assert.equal(await ask(), false);
    const ticket = beginVaultTail("3zk7kbr");
    assert.equal(await ask(), true);
    finishVaultTail(ticket);
    assert.equal(await ask(), false);
  } finally {
    clearVaultWalkCache();
    await db.close();
  }
});

const tickMs = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test("bóveda abierta y pullList en curso: la página de bóveda sale antes del siguiente hilo (de extremo a extremo)", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const calls: string[] = [];
  let vaultRead: Promise<unknown> | undefined;
  const hits = { media: [] as string[] };
  const vaultFetch = vaultOf(100, hits);
  const deps = { ...setup(db, (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = String(input);
    if (href.includes("/vault/media")) calls.push("vault");
    else if (href.includes("/messages")) calls.push(`hilo:${href.match(/chats\/(\d+)\/messages/)?.[1] ?? "?"}`);
    return vaultFetch(input, init);
  }) as typeof fetch) };
  try {
    const chatsFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const href = String(input);
      if (href.includes("dynamic-rules")) return vaultFetch(input, init);
      if (href.includes("/messages")) {
        calls.push(`hilo:${href.match(/chats\/(\d+)\/messages/)?.[1] ?? "?"}`);
        // El chatter abre la bóveda mientras se lee el primer hilo; se espera a que su petición esté en cola.
        if (!vaultRead) {
          vaultRead = readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 0 }, deps);
          const limit = Date.now() + 3_000;
          while (!accountApiVaultWaiting("acc-carga") && Date.now() < limit) await tickMs();
        }
        return Response.json({ list: [], hasMore: false });
      }
      return Response.json({ list: [], hasMore: false });
    }) as typeof fetch;
    const pulled = await withAccountApiChat("acc-carga", () => fetchSignedChats(vaultState(), {
      fetch: chatsFetch,
      now: () => 1_700_000_000_000,
      accountId: "acc-carga",
      shouldYield: () => accountApiYieldWaiting("acc-carga"),
    }, { openThreadKeys: ["11", "22", "33"], list: "none", messages: "open", messagePageCap: 1 }));
    assert.equal(pulled.yielded, true, "el pullList cedió el turno");
    const view = await vaultRead as { items: unknown[] };
    assert.equal(view.items.length, 40);
    assert.deepEqual(calls.slice(0, 2), ["hilo:11", "vault"], `orden: ${calls.join(",")}`);
    assert.equal(calls.includes("hilo:22"), false, "el siguiente hilo no salió antes que la bóveda");
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("con la bóveda abierta su petición va delante del chat y del fondo; un envío va delante de la bóveda", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const blocker = withAccountApi("acc-open", () => gate);
  await tickMs();
  const chat = withAccountApiChat("acc-open", async () => { order.push("chat"); });
  const bg = withAccountApi("acc-open", async () => { order.push("fondo"); });
  const vault = withAccountApiVault("acc-open", async () => { order.push("bóveda"); });
  const send = withAccountApiSend("acc-open", async () => { order.push("envío"); });
  release();
  await Promise.all([blocker, chat, bg, vault, send]);
  assert.deepEqual(order.slice(0, 3), ["envío", "bóveda", "chat"], order.join(","));
  clearAccountChatPace();
});

test("al cerrar la bóveda vuelve la prioridad normal: el chat va delante de lo que quede de bóveda", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const blocker = withAccountApi("acc-close", () => gate);
  await tickMs();
  const vault = withAccountApiVault("acc-close", async () => { order.push("bóveda"); });
  const chat = withAccountApiChat("acc-close", async () => { order.push("chat"); });
  assert.equal(accountVaultOpen("acc-close"), true);
  closeAccountVault("acc-close");
  assert.equal(accountVaultOpen("acc-close"), false);
  assert.equal(accountApiVaultWaiting("acc-close"), false);
  release();
  await Promise.all([blocker, vault, chat]);
  assert.deepEqual(order, ["chat", "bóveda"], order.join(","));
  clearAccountChatPace();
});

test("la prioridad de bóveda abierta caduca sola a los 8 s sin peticiones y tiene tope seguido de 60 s", () => {
  clearAccountChatPace();
  noteVaultOpen("acc-ttl", 1_000);
  assert.equal(accountVaultOpen("acc-ttl", 1_000 + VAULT_OPEN_MS - 1), true);
  assert.equal(accountVaultOpen("acc-ttl", 1_000 + VAULT_OPEN_MS), false);
  // Si sigue pidiendo sin parar, tras 60 s seguidos la prioridad descansa 5 s y el chat avanza; luego vuelve.
  const end = 1_000 + VAULT_OPEN_MAX_MS;
  for (let at = 1_000; at < end; at += 4_000) noteVaultOpen("acc-cap", at);
  assert.equal(accountVaultOpen("acc-cap", end - 1), true);
  noteVaultOpen("acc-cap", end + 1_000);
  assert.equal(accountVaultOpen("acc-cap", end + 1_001), false, "descansa");
  noteVaultOpen("acc-cap", end + 2_000);
  assert.equal(accountVaultOpen("acc-cap", end + 2_001), false, "sigue descansando");
  noteVaultOpen("acc-cap", end + 1_000 + VAULT_OPEN_REST_MS);
  assert.equal(accountVaultOpen("acc-cap", end + 1_001 + VAULT_OPEN_REST_MS), true, "vuelve tras el descanso");
  clearAccountChatPace();
});

function asSql(db: PGlite): ReadSql {
  return {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
}

function vaultState(): StorageStateFile { return storedState(); }

function storedState(): StorageStateFile {
  return {
    cookies: [
      { name: "auth_id", value: "42", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
      { name: "sess", value: "ok", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
    ],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

function vaultSessions(accountId: string) {
  return {
    listAccounts: async () => [{
      id: accountId,
      creatorId: "3zk7kbr",
      label: "Prueba",
      status: "active" as const,
      loginInProgress: false,
      sessionRejected: false,
      hasStorageState: true,
      connection: "live" as const,
      identityState: "unavailable" as const,
      identityLabel: null,
      identityHandle: null,
      identityName: null,
      identityUserId: null,
      identityCheckedAt: null,
      identityReason: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      lastCheckedAt: null,
      lastError: null,
    } satisfies Account],
    readStorageState: async () => storedState(),
    borrowProfile: async () => {
      throw new Error("no");
    },
  };
}

test("las carpetas salen de la copia al momento: el refresco de OnlyFans no se espera si ya hay copia", async () => {
  clearVaultRefresh();
  let release: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  let ran = 0;
  const started = Date.now();
  const result = await refreshVaultInBackground({ creatorId: "3zk7kbr", run: async () => { ran += 1; await slow; }, hasMirror: async () => true });
  assert.equal(result.started, true);
  assert.equal(result.waited, false);
  assert.ok(Date.now() - started < 500, "con copia no se espera al refresco");
  assert.equal(vaultRefreshBusy("3zk7kbr"), true, "el panel sabe que sigue refrescando");
  // Un segundo POST mientras tanto no lanza otra lectura.
  const again = await refreshVaultInBackground({ creatorId: "3zk7kbr", run: async () => { ran += 1; }, hasMirror: async () => true });
  assert.equal(again.started, false);
  assert.equal(ran, 1);
  release();
  await untilRefreshed("3zk7kbr");
  assert.equal(vaultRefreshBusy("3zk7kbr"), false);
  clearVaultRefresh();
});

test("sin copia (primera vez) espera como mucho coldWaitMs y no a que acabe todo", async () => {
  clearVaultRefresh();
  let release: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const started = Date.now();
  const result = await refreshVaultInBackground({ creatorId: "3zk7kbr", run: () => slow, hasMirror: async () => false, coldWaitMs: 60 });
  assert.equal(result.waited, true);
  const took = Date.now() - started;
  assert.ok(took >= 50 && took < 1_500, `tardó ${took} ms`);
  assert.equal(vaultRefreshBusy("3zk7kbr"), true);
  release();
  await untilRefreshed("3zk7kbr");
  clearVaultRefresh();
});

test("el refresco no repite la lectura de OnlyFans antes del hueco mínimo", async () => {
  clearVaultRefresh();
  let clock = 1_000_000;
  let ran = 0;
  const input = { creatorId: "3zk7kbr", run: async () => { ran += 1; }, hasMirror: async () => true, now: () => clock };
  await refreshVaultInBackground(input);
  await untilRefreshed("3zk7kbr");
  clock += 5_000;
  assert.equal((await refreshVaultInBackground(input)).started, false);
  clock += VAULT_REFRESH_MIN_GAP_MS;
  assert.equal((await refreshVaultInBackground(input)).started, true);
  await untilRefreshed("3zk7kbr");
  assert.equal(ran, 2);
  clearVaultRefresh();
});

test("las carpetas guardadas se detectan sin cargar los medios", async () => {
  const db = await freshDb();
  try {
    assert.equal(await vaultHasMirrorLists(asSql(db), "3zk7kbr"), false);
    await db.query("insert into of_vault_list (creator_id, list_key, name) values ($1, $2, $3)", ["3zk7kbr", "10", "Carpeta"]);
    assert.equal(await vaultHasMirrorLists(asSql(db), "3zk7kbr"), true);
    assert.equal(await vaultHasMirrorLists(asSql(db), "otra"), false);
  } finally {
    await db.close();
  }
});

async function untilRefreshed(creatorId: string): Promise<void> {
  const limit = Date.now() + 2_000;
  while (vaultRefreshBusy(creatorId) && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 10));
}

test("lazy loading: página a página (como el scroll) se recorre toda la bóveda hasta hasMore=false, en vivo y desde la copia", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  try {
    const deps = setup(db, vaultOf(250, hits));
    const live = new Set<string>();
    let offset = 0;
    let pages = 0;
    for (;;) {
      const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset, refresh: true }, deps);
      pages += 1;
      for (const item of view.items) live.add(item.id);
      if (!view.hasMore) break;
      assert.ok(view.nextOffset > offset, "cada página avanza");
      offset = view.nextOffset;
      assert.ok(pages <= 20, "no se queda dando vueltas");
    }
    assert.equal(pages, 7);
    assert.equal(live.size, 250);
    assert.deepEqual(hits.media, ["0", "40", "80", "120", "160", "200", "240"]);
    // Segunda vuelta sin refresco: sale de la copia (sin pedir nada) y también llega al final.
    const cached = new Set<string>();
    offset = 0;
    pages = 0;
    for (;;) {
      const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset }, deps);
      pages += 1;
      for (const item of view.items) cached.add(item.id);
      if (!view.hasMore) break;
      offset = view.nextOffset;
      assert.ok(pages <= 20, "no se queda dando vueltas");
    }
    assert.equal(cached.size, 250);
    assert.equal(hits.media.length, 7, `la copia no vuelve a pedir a OnlyFans: ${hits.media.join(",")}`);
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("una bóveda simulada de 10 000 medios llega entera, sin duplicados, y hasMore=false solo en la última página", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  const total = 10_000;
  try {
    const deps = setup(db, vaultOf(total, hits));
    const seen = new Set<string>();
    let received = 0;
    let offset = 0;
    let pages = 0;
    let endedAt = -1;
    for (;;) {
      const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset, refresh: true }, deps);
      pages += 1;
      for (const item of view.items) { seen.add(item.id); received += 1; }
      if (!view.hasMore) { endedAt = offset; break; }
      assert.ok(view.nextOffset > offset, `cada página avanza (offset ${offset})`);
      offset = view.nextOffset;
      assert.ok(pages <= 400, "no se queda dando vueltas");
    }
    assert.equal(received, total, "llegan todos");
    assert.equal(seen.size, total, "ninguno repetido");
    // El recorrido trata una página llena como «puede haber más» (pageFull) aunque OnlyFans diga hasMore=false:
    // con un total múltiplo de 40 hace una petición más, vacía, y ahí es donde sale hasMore=false. Nunca antes.
    // Es deliberado (vault-lists.test.ts, «sin hasMore sigue mientras la página viene llena»): coste de una petición, sin pérdida.
    assert.equal(pages, total / VAULT_MEDIA_LIMIT + 1, "250 páginas con medios y una vacía que cierra");
    assert.equal(endedAt, total, "hasMore=false solo en la última (vacía), con todos los medios ya entregados");
    assert.equal(new Set(hits.media).size, hits.media.length, "ningún offset pedido dos veces");
    assert.equal(Math.max(...hits.media.map(Number)), total);
    assert.deepEqual(hits.media.slice(0, 4), ["0", "40", "80", "120"]);
    assert.equal(hits.media.includes("2000") && hits.media.filter((x) => x === "2000").length > 1, false, "el offset 2000 ya no se repite");
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

test("una bóveda de más de 10 000 medios tampoco se corta en silencio", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  const total = 12_030;
  try {
    const deps = setup(db, vaultOf(total, hits));
    const seen = new Set<string>();
    let offset = 0;
    for (let pages = 0; pages < 400; pages += 1) {
      const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset, refresh: true }, deps);
      for (const item of view.items) seen.add(item.id);
      if (!view.hasMore) break;
      offset = view.nextOffset;
    }
    assert.equal(seen.size, total);
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});

/** Bóveda con `total` fotos en «all» y una carpeta 555 con `folder` fotos que sí respeta list/list_id. Hay hasMore solo si `flag`. */
function vaultWithFolder(total: number, folder: number, hits: { media: string[] }, flag = true): typeof fetch {
  const page = (base: number, size: number, offset: number) => {
    const count = Math.max(0, Math.min(VAULT_MEDIA_LIMIT, size - offset));
    return Response.json({
      list: Array.from({ length: count }, (_, i) => ({ id: base + offset + i + 1, type: "photo" })),
      ...(flag ? { hasMore: offset + count < size } : {}),
    });
  };
  return (async (input: RequestInfo | URL) => {
    const href = String(input);
    if (href.includes("dynamic-rules")) return Response.json(RULES);
    const url = new URL(href);
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (/\/vault\/lists\/555\/media$/.test(url.pathname)) {
      hits.media.push(`f${offset}`);
      return page(900_000, folder, offset);
    }
    if (url.pathname.endsWith("/vault/lists")) {
      return Response.json({ list: [{ id: 555, type: "custom", name: "Sub", hasMedia: true, canUpdate: true, medias: [], videosCount: 0, photosCount: folder }], hasMore: false });
    }
    if (url.pathname.endsWith("/vault/media")) {
      const inFolder = url.searchParams.get("list") === "555" || url.searchParams.get("list_id") === "555";
      hits.media.push(`${inFolder ? "f" : ""}${offset}`);
      return inFolder ? page(900_000, folder, offset) : page(0, total, offset);
    }
    return new Response("no", { status: 404 });
  }) as typeof fetch;
}

test("una página llena con hasMore=false o sin el campo pide una página más, que vuelve vacía y cierra: sin pérdida ni repetidos", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  for (const flag of [true, false]) {
    const db = await freshDb();
    const hits = { media: [] as string[] };
    try {
      const deps = setup(db, vaultWithFolder(80, 0, hits, flag));
      const ids = new Set<string>();
      let offset = 0;
      let pages = 0;
      for (;;) {
        const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset, refresh: true }, deps);
        pages += 1;
        for (const item of view.items) ids.add(item.id);
        if (!view.hasMore) break;
        offset = view.nextOffset;
        assert.ok(pages < 10);
      }
      assert.equal(ids.size, 80, `flag=${flag}: llegan los 80`);
      assert.equal(pages, 3, `flag=${flag}: 2 páginas con medios y una vacía que cierra`);
      assert.deepEqual(hits.media, ["0", "40", "80"]);
    } finally {
      await pendingVaultThumbs();
      clearVaultWalkCache();
      clearAccountChatPace();
      await db.close();
    }
  }
});

test("queryVaultForActor devuelve solo la carpeta cuando la consulta la pide; sin `query` restaura la guardada («all»)", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearAccountChatPace();
  const db = await freshDb();
  const hits = { media: [] as string[] };
  try {
    const deps = setup(db, vaultWithFolder(100, 90, hits, true));
    for (const list of ["all", "555"]) {
      let offset = 0;
      for (let pages = 0; pages < 10; pages += 1) {
        const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: list, offset, refresh: true }, deps);
        if (!view.hasMore) break;
        offset = view.nextOffset;
      }
    }
    await pendingVaultThumbs();
    const owner = { userId: "dueña", role: "owner" as const, perms: ["vault"] };
    const folder = await queryVaultForActor(asSql(db), owner, { creatorId: "3zk7kbr", query: { scope: "carpeta", folderId: "555" }, remember: false });
    assert.equal(folder.status, 200);
    assert.equal(folder.payload.items.length, 90, "solo los 90 medios de la carpeta");
    assert.ok(folder.payload.items.every((item) => Number(item.id) > 900_000));
    // Con `folderId` suelto y sin `query` (como la sonda de QA) la consulta no pide carpeta: sale todo el espejo.
    const loose = await queryVaultForActor(asSql(db), owner, { creatorId: "3zk7kbr", folderId: "555", remember: false });
    assert.equal(loose.payload.items.length, 190);
    assert.equal(loose.payload.query.scope === "carpeta", false);
  } finally {
    await pendingVaultThumbs();
    clearVaultWalkCache();
    clearAccountChatPace();
    await db.close();
  }
});
