import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { clearAccountChatPace } from "../sync/api-list-pace.ts";
import { clearAccountPauses } from "../sync/backoff.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import type { Account } from "../types.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { ReadSql } from "../sync/store.ts";
import { clearVaultPace } from "../sync/vault-pace.ts";
import { readChatVaultView } from "../sync/vault-read.ts";
import { clearVaultWalkCache, FOLDER_FILL_BASE, walkVault } from "../sync/vault-walk.ts";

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

function asSql(db: PGlite): ReadSql {
  return {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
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

type Measure = {
  /** Reloj virtual (ms) al llegar el primer medio; null si no llegó ninguno. */
  firstItemMs: number | null;
  /** Reloj virtual al terminar de paginar. */
  doneMs: number;
  /** Lo que más tardó una sola respuesta al cliente. */
  longestCallMs: number;
  calls: number;
  ids: string[];
  allPages: number;
  reasons: Array<string | null>;
  endedWithMore: boolean;
};

/**
 * Abre la carpeta como el cliente: offset 0 y, mientras haya más, el offset que devolvió el servidor.
 * Reloj virtual: cada espera de la cola suma al reloj, no se espera de verdad. Solo lectura.
 */
async function openFolder(opts: { videosCount: number; videoAtAllOffset: number | null }): Promise<Measure> {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearVaultPace();
  clearAccountChatPace();
  clearAccountPauses();
  const db = new PGlite();
  let clock = 0;
  let allPages = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const href = String(input);
    if (href.includes("dynamic-rules")) return Response.json(RULES);
    const url = new URL(href);
    if (url.pathname.endsWith("/vault/lists")) {
      return Response.json({
        list: [{ id: 2905, type: "custom", name: "B/G VIDEO COSQUILLAS", photosCount: 0, videosCount: opts.videosCount, gifsCount: 0, audiosCount: 0, hasMedia: opts.videosCount > 0 }],
        hasMore: false,
      });
    }
    if ((url.searchParams.get("list") || url.searchParams.get("list_id")) === "2905") {
      return Response.json({ list: [], hasMore: false });
    }
    if (url.pathname.includes("/vault/media") || url.searchParams.get("list") === "all") {
      const offset = Number(url.searchParams.get("offset") ?? "0");
      allPages += 1;
      if (offset > 800) return Response.json({ list: [], hasMore: false });
      const hit = opts.videoAtAllOffset != null && offset === opts.videoAtAllOffset;
      const list = hit
        ? [{ id: 9001, type: "video", listStates: [{ id: 2905, hasMedia: true }] }, ...Array.from({ length: 39 }, (_, i) => ({ id: offset + i + 1, type: "photo" }))]
        : Array.from({ length: 40 }, (_, i) => ({ id: offset + i + 1, type: "photo" }));
      return Response.json({ list, hasMore: offset < 800 });
    }
    return Response.json({ list: [], hasMore: false });
  }) as typeof fetch;
  try {
    for (const file of ["0037_vault_mirror.sql", "0050_vault_list_counts.sql", "0051_vault_list_media.sql", "0054_vault_list_members.sql"]) {
      await db.exec(await readFile(path.join(root, "migrations", file), "utf8"));
    }
    const deps = {
      creatorId: "3zk7kbr",
      state: storedState(),
      fetch: fetchImpl,
      now: () => clock,
      sql: asSql(db),
      accountId: "acc-folder",
      sleep: async (ms: number) => {
        clock += ms;
      },
    };
    // Los conteos de la carpeta ya se conocen por la lectura de listas, como en producción.
    await walkVault({ ...deps, listId: "all", offset: 0, singlePage: true, follow: false, background: false });
    allPages = 0;
    // El reloj no se reinicia (la cola de la cuenta recuerda su última petición): se mide desde aquí.
    const origin = clock;
    const out: Measure = { firstItemMs: null, doneMs: 0, longestCallMs: 0, calls: 0, ids: [], allPages: 0, reasons: [], endedWithMore: false };
    let offset = 0;
    for (let guard = 0; guard < 80; guard += 1) {
      const before = clock;
      const page = await walkVault({ ...deps, listId: "2905", offset, singlePage: true, follow: false, background: false });
      out.calls += 1;
      out.longestCallMs = Math.max(out.longestCallMs, clock - before);
      out.reasons.push(page.reason);
      for (const item of page.items) if (!out.ids.includes(item.id)) out.ids.push(item.id);
      if (page.items.length > 0 && out.firstItemMs == null) out.firstItemMs = clock - origin;
      out.endedWithMore = page.hasMore;
      if (!page.hasMore) break;
      assert.ok(page.nextOffset > offset, `el offset debe avanzar: ${offset} -> ${page.nextOffset}`);
      offset = page.nextOffset;
    }
    out.doneMs = clock - origin;
    out.allPages = allPages;
    return out;
  } finally {
    clearSignRulesCache();
    clearVaultWalkCache();
    clearVaultPace();
    clearAccountChatPace();
    clearAccountPauses();
    await db.close();
  }
}

function show(label: string, m: Measure): void {
  console.info(`[medida] ${label}: primer medio=${m.firstItemMs ?? "nunca"} ms, fin=${m.doneMs} ms, respuesta más larga=${m.longestCallMs} ms, respuestas=${m.calls}, páginas de Todos=${m.allPages}, medios=${m.ids.length}`);
}

test("vídeo en la 2.ª página de Todos: sale en pocos segundos", async () => {
  const m = await openFolder({ videosCount: 1, videoAtAllOffset: 40 });
  show("vídeo en offset 40", m);
  assert.deepEqual(m.ids, ["9001"]);
  assert.equal(m.endedWithMore, false);
  assert.ok(m.firstItemMs != null && m.firstItemMs <= 10_000, `primer medio a los ${m.firstItemMs} ms`);
});

test("vídeo al final de Todos: ninguna respuesta se queda colgada y el medio llega", async () => {
  const m = await openFolder({ videosCount: 1, videoAtAllOffset: 800 });
  show("vídeo en offset 800", m);
  assert.deepEqual(m.ids, ["9001"]);
  assert.equal(m.endedWithMore, false);
  // Antes una sola respuesta tardaba más de 80 s virtuales; ahora cada una devuelve en pocos segundos.
  assert.ok(m.longestCallMs <= 10_500, `una respuesta tardó ${m.longestCallMs} ms`);
  assert.ok(m.calls > 1, "se devuelve por trozos");
});

test("carpeta que de verdad no tiene medios en Todos: termina con aviso, sin «Cargando» eterno", async () => {
  const m = await openFolder({ videosCount: 1, videoAtAllOffset: null });
  show("sin medios en Todos", m);
  assert.deepEqual(m.ids, []);
  assert.equal(m.endedWithMore, false);
  assert.ok(m.longestCallMs <= 10_500, `una respuesta tardó ${m.longestCallMs} ms`);
  assert.ok(m.reasons.at(-1), "el último trozo explica que no se ha podido leer la carpeta");
});

test("carpeta con cero medios por sus conteos: vacía al instante, sin recorrer Todos", async () => {
  const m = await openFolder({ videosCount: 0, videoAtAllOffset: null });
  show("carpeta vacía", m);
  assert.deepEqual(m.ids, []);
  assert.equal(m.allPages, 0);
  assert.equal(m.calls, 1);
  assert.equal(m.endedWithMore, false);
});

test("la vista de la carpeta: un trozo sin medios con más páginas no es error ni carpeta vacía", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearVaultPace();
  clearAccountChatPace();
  clearAccountPauses();
  const db = new PGlite();
  let clock = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const href = String(input);
    if (href.includes("dynamic-rules")) return Response.json(RULES);
    const url = new URL(href);
    if (url.pathname.endsWith("/vault/lists")) {
      return Response.json({ list: [{ id: 2905, type: "custom", name: "Tarde", photosCount: 0, videosCount: 1, gifsCount: 0, audiosCount: 0, hasMedia: true }], hasMore: false });
    }
    if (url.searchParams.get("list") === "2905" || url.pathname.includes("/lists/2905/")) return Response.json({ list: [], hasMore: false });
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (offset > 800) return Response.json({ list: [], hasMore: false });
    const list = offset === 800 ? [{ id: 9001, type: "video", listStates: [{ id: 2905, hasMedia: true }] }] : Array.from({ length: 40 }, (_, i) => ({ id: offset + i + 1, type: "photo" }));
    return Response.json({ list, hasMore: offset < 800 });
  }) as typeof fetch;
  try {
    for (const file of ["0037_vault_mirror.sql", "0050_vault_list_counts.sql", "0051_vault_list_media.sql", "0054_vault_list_members.sql"]) {
      await db.exec(await readFile(path.join(root, "migrations", file), "utf8"));
    }
    const deps = {
      fetch: fetchImpl,
      now: () => clock,
      sql: asSql(db),
      sleep: async (ms: number) => {
        clock += ms;
      },
      access: { role: "owner" as const, perms: ["vault"] },
      sessions: {
        listAccounts: async () => [{
          id: "acc-vista",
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
      },
    };
    // Los conteos de la carpeta llegan por la lectura de listas, como en producción.
    await readChatVaultView({ creatorId: "3zk7kbr", listId: "all", offset: 0, refresh: true }, deps);
    let offset = 0;
    let first: Awaited<ReturnType<typeof readChatVaultView>> | null = null;
    const ids: string[] = [];
    for (let guard = 0; guard < 40; guard += 1) {
      const view = await readChatVaultView({ creatorId: "3zk7kbr", listId: "2905", offset, refresh: true }, deps);
      first ??= view;
      ids.push(...view.items.map((item) => item.id));
      if (!view.hasMore) break;
      assert.ok(view.nextOffset > offset);
      offset = view.nextOffset;
    }
    assert.ok(first);
    assert.deepEqual(first.items, []);
    assert.equal(first.reason, null, "un trozo vacío con más páginas no es un error");
    assert.equal(first.hasMore, true);
    assert.ok(first.nextOffset >= FOLDER_FILL_BASE);
    assert.deepEqual(ids, ["9001"]);
  } finally {
    clearSignRulesCache();
    clearVaultWalkCache();
    clearVaultPace();
    clearAccountChatPace();
    clearAccountPauses();
    await db.close();
  }
});
