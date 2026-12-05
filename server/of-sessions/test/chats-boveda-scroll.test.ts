import assert from "node:assert/strict";
import test from "node:test";
import { accountApiUrgentWaiting, clearAccountChatPace, withAccountApi, withAccountApiVault } from "../sync/api-list-pace.ts";
import { clearAccountPauses } from "../sync/backoff.ts";
import { loadMediaDetail } from "../sync/vault-detail.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";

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

function storedState(): StorageStateFile {
  return {
    cookies: [
      { name: "auth_id", value: "42", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
      { name: "sess", value: "ok", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
    ],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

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
