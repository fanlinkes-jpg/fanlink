import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { accountApiUrgentWaiting, clearAccountChatPace, REQUEST_GAP_MS, withAccountApi, withAccountApiVault } from "../sync/api-list-pace.ts";
import { clearAccountPauses } from "../sync/backoff.ts";
import { loadMediaDetail } from "../sync/vault-detail.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { ReadSql } from "../sync/store.ts";
import { clearVaultPace } from "../sync/vault-pace.ts";
import { clearVaultWalkCache, walkVault } from "../sync/vault-walk.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
// Los temporizadores de la cola no mantienen vivo el proceso: sin esto, en un proceso solo el test se cancela.
function keepLoopAlive(): () => void {
  const timer = setInterval(() => undefined, 100);
  return () => clearInterval(timer);
}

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

test("abrir una carpeta de un vídeo no recorre Toda la bóveda ni se queda más de unos segundos", async () => {
  clearSignRulesCache();
  clearVaultWalkCache();
  clearVaultPace();
  clearAccountChatPace();
  clearAccountPauses();
  const db = new PGlite();
  let clock = 0;
  const allOffsets: number[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const href = String(input);
    if (href.includes("dynamic-rules")) return Response.json(RULES);
    const url = new URL(href);
    if (url.pathname.endsWith("/vault/lists")) {
      return Response.json({
        list: [{ id: "cosquillas", type: "custom", name: "B/G VIDEO COSQUILLAS", photosCount: 0, videosCount: 1, gifsCount: 0, audiosCount: 0, hasMedia: true }],
        hasMore: false,
      });
    }
    if ((url.searchParams.get("list") || url.searchParams.get("list_id")) === "cosquillas") {
      return Response.json({ list: [], hasMore: false });
    }
    if (url.pathname.includes("/vault/media") || url.searchParams.get("list") === "all") {
      const offset = Number(url.searchParams.get("offset") ?? "0");
      allOffsets.push(offset);
      const list = offset >= 800 ? [{ id: 9001, type: "video", listStates: [{ id: "cosquillas" }] }] : Array.from({ length: 40 }, (_, i) => ({ id: offset + i + 1, type: "photo" }));
      return Response.json({ list, hasMore: offset < 800 });
    }
    return Response.json({ list: [], hasMore: false });
  }) as typeof fetch;
  try {
    for (const file of ["0037_vault_mirror.sql", "0050_vault_list_counts.sql", "0051_vault_list_media.sql"]) {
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
    // La carpeta ya se conoce (conteos guardados por la lectura de listas), como en producción.
    await walkVault({ ...deps, listId: "all", offset: 0, singlePage: true, follow: false, background: false });
    allOffsets.length = 0;
    clock = 0;
    const opened = await walkVault({ ...deps, listId: "cosquillas", offset: 0, singlePage: true, follow: false, background: false });
    console.info(`[medida] carpeta abierta: ${clock} ms virtuales, páginas de Todas pedidas=${allOffsets.length}`);
    assert.equal(allOffsets.length, 0, `no debe pedir Todas al abrir: ${allOffsets.length} p\u00e1ginas, ${clock} ms virtuales`);
    assert.ok(clock < 8_000, `abrir carpeta tardó ${clock} ms (objetivo: pocos segundos)`);
    assert.equal(opened.status ?? 200, 200);
  } finally {
    clearSignRulesCache();
    clearVaultWalkCache();
    clearVaultPace();
    clearAccountChatPace();
    clearAccountPauses();
    await db.close();
  }
});

test("el detalle del vídeo (loadMediaDetail) va en la cola de persona y no en la de fondo", async () => {
  const stopAlive = keepLoopAlive();
  try {
  clearSignRulesCache();
  clearAccountChatPace();
  clearAccountPauses();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const href = String(input);
    if (href.includes("dynamic-rules")) return Response.json(RULES);
    order.push("detalle");
    return Response.json({ id: 9, type: "video", files: { full: { url: "https://cdn.example/v.mp4" } } });
  }) as typeof fetch;
  const accounts = async () => [{ id: "acc-video", creatorId: "3zk7kbr", status: "active", hasStorageState: true }];
  const deps = { listAccounts: accounts, readStorageState: async () => storedState(), fetchImpl };
  // Calienta las reglas de firma para que el detalle encole sin esperar a la descarga de reglas.
  await loadMediaDetail("3zk7kbr", "9", "http://localhost", deps).catch(() => undefined);
  order.length = 0;
  clearAccountChatPace();
  const hold = withAccountApi("acc-video", async () => {
    await gate;
  });
  const background = withAccountApi("acc-video", async () => {
    order.push("fondo");
  });
  const detail = loadMediaDetail("3zk7kbr", "9", "http://localhost", deps).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Antes el detalle iba en el carril de fondo: esperaba tras el fondo y el freno de la bóveda abierta (hasta 15 s).
  assert.equal(accountApiUrgentWaiting("acc-video"), true, "el detalle debe ir en cola de persona, no de fondo");
  release();
  await Promise.all([hold, background, detail]);
  assert.ok(order.indexOf("detalle") < order.indexOf("fondo"), order.join(" "));
  } finally {
    stopAlive();
    clearSignRulesCache();
    clearAccountChatPace();
    clearAccountPauses();
  }
});

test("un trabajo de bóveda de UI se cuela delante de un fondo ya en cola", async () => {
  const stopAlive = keepLoopAlive();
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const hold = withAccountApi("acc-cola", async () => {
    await gate;
  });
  const background = withAccountApi("acc-cola", async () => {
    order.push("fondo");
  });
  const ui = withAccountApiVault("acc-cola", async () => {
    order.push("ui");
  });
  release();
  await Promise.all([hold, background, ui]);
  stopAlive();
  assert.deepEqual(order, ["ui", "fondo"]);
  clearAccountChatPace();
});
