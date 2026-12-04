/** Pruebas con Google SIMULADO (fetch falso). Sin probar contra Google ni OnlyFans. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { detectWithGoogle, hashText, translateWithGoogle, type CacheRow, type GoogleFetch, type TranslateDeps } from "./translate-google.ts";
import { handleTranslate } from "./translate-http.ts";

function setup(apiKey: string | undefined = "CLAVE-FALSA") {
  const store = new Map<string, CacheRow>();
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetch: GoogleFetch = async (url, init) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ url, body });
    const q = body.q as string[];
    if (url.includes("/detect")) return { ok: true, status: 200, json: async () => ({ data: { detections: q.map(() => [{ language: "en", confidence: 0.9 }]) } }) };
    return { ok: true, status: 200, json: async () => ({ data: { translations: q.map((t) => ({ translatedText: t === "hola" ? "hola" : `ES:${t}&#39;`, detectedSourceLanguage: t === "hola" ? "es" : "en" })) } }) };
  };
  const deps: TranslateDeps = {
    apiKey,
    fetch,
    cache: {
      get: async (hashes, target) => hashes.map((h) => store.get(`${h}|${target}`)).filter((r): r is CacheRow => Boolean(r)),
      put: async (rows) => { for (const r of rows) store.set(`${r.text_hash}|${r.target}`, r); },
    },
  };
  return { deps, calls, store };
}

test("[simulada] traduce, detecta idioma y guarda en caché", async () => {
  const { deps, calls } = setup();
  const r = await translateWithGoogle(deps, { texts: ["hi", "", "hi"], target: "es" });
  assert.ok(r.ok);
  assert.deepEqual(r.texts, ["ES:hi'", "", "ES:hi'"]);
  assert.equal(r.source, "en");
  assert.equal(r.same, false);
  assert.match(calls[0]!.url, /key=CLAVE-FALSA/);
  assert.equal(calls[0]!.body.format, "text");
  const again = await translateWithGoogle(deps, { texts: ["hi"], target: "es" });
  assert.ok(again.ok && again.cached === 1);
  assert.equal(calls.length, 1, "la segunda vez no se paga");
});

test("[simulada] mismo idioma que el destino: devuelve el original y same", async () => {
  const { deps } = setup();
  const r = await translateWithGoogle(deps, { texts: ["hola"], target: "es" });
  assert.ok(r.ok && r.same && r.texts[0] === "hola");
});

test("[simulada] sin clave no llama a Google", async () => {
  const { deps, calls } = setup("");
  assert.deepEqual(await translateWithGoogle(deps, { texts: ["hi"], target: "es" }), { ok: false, error: "sin-clave" });
  assert.equal(calls.length, 0);
});

test("[simulada] error de Google: fallo, sin caché", async () => {
  const { deps, store } = setup();
  deps.fetch = async () => ({ ok: false, status: 403, json: async () => ({}) });
  assert.deepEqual(await translateWithGoogle(deps, { texts: ["hi"], target: "es" }), { ok: false, error: "fallo" });
  assert.equal(store.size, 0);
});

test("[simulada] zh-Hant se pide como zh-TW", async () => {
  const { deps, calls } = setup();
  await translateWithGoogle(deps, { texts: ["hi"], target: "zh-Hant" });
  assert.equal(calls[0]!.body.target, "zh-TW");
});

test("[simulada] detección con caché", async () => {
  const { deps, calls, store } = setup();
  const r = await detectWithGoogle(deps, ["hello there"]);
  assert.ok(r.ok && r.languages[0]!.language === "en");
  await detectWithGoogle(deps, ["hello there"]);
  assert.equal(calls.length, 1);
  assert.ok(store.has(`${hashText("hello there")}|_detect`));
});

const post = (body: unknown) => new Request("http://x/api/translate", { method: "POST", body: JSON.stringify(body) });

test("[simulada] endpoint: permisos, estado y errores", async () => {
  const { deps } = setup();
  const member = async () => ({ role: "member", perms: ["mensajes"] });
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: async () => ({ role: "member", perms: [] }), deps: async () => deps })).status, 403);
  const status = await handleTranslate(new Request("http://x/api/translate"), { session: member, deps: async () => deps });
  assert.deepEqual(await status.json(), { configured: true });
  const ok = await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: member, deps: async () => deps });
  assert.deepEqual(await ok.json(), { texts: ["ES:hi'"], sources: ["en"], source: "en", same: false });
  assert.equal((await handleTranslate(post({ texts: [], target: "es" }), { session: member, deps: async () => deps })).status, 400);
  const noKey = setup("").deps;
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: member, deps: async () => noKey })).status, 503);
});
