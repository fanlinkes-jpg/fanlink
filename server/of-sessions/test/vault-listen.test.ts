import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { parseVaultPayload, readVaultFromPage, vaultReadGate, VAULT_MEDIA_CAP, VAULT_OFFSET_CAP, VAULT_READ_GAP_MS } from "../sync/vault-listen.ts";

test("el listado del vault sale del JSON que ya pidió la página", () => {
  assert.deepEqual(parseVaultPayload({ list: [{ id: 4, type: "video", name: "clip" }] }), [
    { id: "4", title: "clip", kind: "video" },
  ]);
  assert.deepEqual(parseVaultPayload({ html: "<div>" }), []);
});

/** Página falsa: solo url, goto y evaluate. Cualquier clic o locator rompe el test. */
function fakePage(fetchResult: (url: string) => { ok: boolean; body?: unknown } | "throw") {
  const asked: string[] = [];
  const page = {
    url: () => "https://onlyfans.com/my/chats/chat/9",
    goto: async () => {
      throw new Error("no debería navegar");
    },
    evaluate: async (fn: (args: unknown) => Promise<unknown>, args: unknown) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: string) => {
        asked.push(String(input));
        const result = fetchResult(String(input));
        if (result === "throw") throw new Error("red");
        return { ok: result.ok, json: async () => result.body } as Response;
      }) as typeof fetch;
      try {
        return await fn(args);
      } finally {
        globalThis.fetch = realFetch;
      }
    },
    locator: () => {
      throw new Error("clic a ciegas");
    },
    click: () => {
      throw new Error("clic a ciegas");
    },
  };
  return { page: page as never, asked };
}

test("si api2 falla, la bóveda devuelve el error y no pulsa nada", async () => {
  const { page, asked } = fakePage(() => ({ ok: false }));
  const read = await readVaultFromPage(page, "all", 0);
  assert.equal(read.failed, true);
  assert.deepEqual(read.payloads, []);
  assert.match(read.reason ?? "", /api2/);
  assert.match(read.reason ?? "", /No se ha pulsado nada/);
  assert.equal(asked.length, 2);
  const broken = fakePage(() => "throw");
  const second = await readVaultFromPage(broken.page, "all", 40);
  assert.equal(second.failed, true);
});

test("una lectura pide como mucho 100 carpetas y 40 medios, y para en el tope", async () => {
  const { page, asked } = fakePage((url) => ({ ok: true, body: url.includes("lists") ? { list: [] } : { list: [{ id: 1, type: "photo" }] } }));
  const read = await readVaultFromPage(page, "all", 0);
  assert.equal(read.failed, false);
  assert.equal(read.payloads.length, 2);
  assert.ok(asked.some((url) => url.includes("limit=100")));
  assert.ok(asked.some((url) => url.includes(`limit=${VAULT_MEDIA_CAP}`)));
  const capped = fakePage(() => ({ ok: true, body: {} }));
  const stop = await readVaultFromPage(capped.page, "all", VAULT_OFFSET_CAP);
  assert.equal(capped.asked.length, 0, "pasado el tope no se pide nada");
  assert.match(stop.reason ?? "", /Tope de la bóveda/);
});

test("el tope por clic: una lectura cada pocos segundos por cuenta", () => {
  const reads = new Map<string, number>();
  assert.equal(vaultReadGate("acc", 0, 1_000, reads), null);
  assert.match(vaultReadGate("acc", 40, 1_500, reads) ?? "", /Espera unos segundos/);
  assert.equal(vaultReadGate("otra", 0, 1_500, reads), null);
  assert.equal(vaultReadGate("acc", 40, 1_000 + VAULT_READ_GAP_MS, reads), null);
  assert.match(vaultReadGate("acc", VAULT_OFFSET_CAP, 99_999, reads) ?? "", /Tope/);
});

test("vault-listen ya no tiene clics a ciegas en el compositor", async () => {
  const source = await readFile(path.resolve(import.meta.dirname, "../sync/vault-listen.ts"), "utf8");
  for (const gone of ["clickComposerMedia", "captureVaultAt", "clickVaultButton", ".click("]) {
    assert.equal(source.includes(gone), false, `sigue ${gone}`);
  }
});
