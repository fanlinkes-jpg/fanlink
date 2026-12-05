/** Pruebas con Google SIMULADO (fetch falso). Sin probar contra Google ni OnlyFans. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRateLimiter } from "./mass/enhance.ts";
import { detectWithGoogle, hashText, MAX_CHARS, MAX_TEXTS, translateWithGoogle, validTexts, type CacheRow, type GoogleFetch, type TranslateDeps } from "./translate-google.ts";
import { handleTranslate, resolveTranslateLimit, TRANSLATE_BUSY_MESSAGE, TRANSLATE_PER_MINUTE_DEFAULT, TRANSLATE_PER_MINUTE_MAX } from "./translate-http.ts";

const KEY = "AIzaSy-CLAVE-SECRETA-DE-PRUEBA-XYZ";

function setup(apiKey: string | undefined = KEY) {
  const store = new Map<string, CacheRow>();
  const logs: string[] = [];
  const calls: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const fetch: GoogleFetch = async (url, init) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ url, body, headers: init.headers });
    const q = body.q as string[];
    if (url.includes("/detect")) return { ok: true, status: 200, json: async () => ({ data: { detections: q.map(() => [{ language: "en", confidence: 0.9 }]) } }) };
    return { ok: true, status: 200, json: async () => ({ data: { translations: q.map((t) => ({ translatedText: t === "hola" ? "hola" : `ES:${t}&#39;`, detectedSourceLanguage: t === "hola" ? "es" : "en" })) } }) };
  };
  const deps: TranslateDeps = {
    apiKey,
    fetch,
    sleep: async () => {},
    log: (line) => logs.push(line),
    cache: {
      get: async (hashes, target) => hashes.map((h) => store.get(`${h}|${target}`)).filter((r): r is CacheRow => Boolean(r)),
      put: async (rows) => { for (const r of rows) store.set(`${r.text_hash}|${r.target}`, r); },
    },
  };
  return { deps, calls, store, logs };
}

function assertNoSecret(value: string, label: string): void {
  assert.doesNotMatch(value, new RegExp(KEY, "i"), `${label} no debe llevar la clave`);
}

const post = (body: unknown) => new Request("http://x/api/translate", { method: "POST", body: JSON.stringify(body) });
const member = (userId = "usuario-1") => async () => ({ role: "member" as const, perms: ["mensajes"], userId });

test("[simulada] traduce, detecta idioma y guarda en caché", async () => {
  const { deps, calls, logs } = setup();
  const r = await translateWithGoogle(deps, { texts: ["hi", "", "hi"], target: "es" });
  assert.ok(r.ok);
  assert.deepEqual(r.texts, ["ES:hi'", "", "ES:hi'"]);
  assert.equal(r.source, "en");
  assert.equal(r.same, false);
  assert.equal(calls[0]!.headers["x-goog-api-key"], KEY);
  assert.doesNotMatch(calls[0]!.url, /key=/);
  assertNoSecret(calls[0]!.url, "url");
  for (const line of logs) assertNoSecret(line, "log");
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

test("[simulada] 429 de Google: saturado, sin caché, sin clave en el log", async () => {
  const { deps, store, logs } = setup();
  deps.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: { message: `quota ${KEY}` } }) });
  assert.deepEqual(await translateWithGoogle(deps, { texts: ["hi"], target: "es" }), { ok: false, error: "saturado" });
  assert.equal(store.size, 0);
  assert.deepEqual(logs, Array(3).fill("[fanlink:translate] google status=429"), "1 intento y 2 reintentos");
  for (const line of logs) assertNoSecret(line, "log");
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

test("[simulada] tope de 50 textos y 5000 caracteres", () => {
  assert.equal(validTexts(Array.from({ length: MAX_TEXTS }, () => "ok"))?.length, MAX_TEXTS);
  assert.equal(validTexts(Array.from({ length: MAX_TEXTS + 1 }, () => "ok")), null);
  assert.equal(validTexts(["x".repeat(MAX_CHARS)])?.[0]?.length, MAX_CHARS);
  assert.equal(validTexts(["x".repeat(MAX_CHARS + 1)]), null);
  assert.equal(validTexts([]), null);
});

test("[simulada] endpoint: permisos, estado, 401 y errores", async () => {
  const { deps, logs } = setup();
  const limiter = createRateLimiter({ limit: 50, windowMs: 60_000 });
  const ctx = { session: member(), deps: async () => deps, limiter };
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: async () => null, deps: async () => deps, limiter })).status, 401);
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: async () => ({ role: "member", perms: [], userId: "u" }), deps: async () => deps, limiter })).status, 403);
  const status = await handleTranslate(new Request("http://x/api/translate"), ctx);
  assert.deepEqual(await status.json(), { configured: true });
  const ok = await handleTranslate(post({ texts: ["hi"], target: "es" }), ctx);
  const body = await ok.json() as Record<string, unknown>;
  assert.deepEqual(body, { texts: ["ES:hi'"], sources: ["en"], source: "en", same: false });
  assertNoSecret(JSON.stringify(body), "respuesta");
  assert.equal((await handleTranslate(post({ texts: [], target: "es" }), ctx)).status, 400);
  assert.equal((await handleTranslate(post({ texts: Array.from({ length: 51 }, () => "hi"), target: "es" }), ctx)).status, 400);
  assert.equal((await handleTranslate(post({ texts: ["x".repeat(5001)], target: "es" }), ctx)).status, 400);
  const noKey = setup("").deps;
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: member(), deps: async () => noKey, limiter })).status, 503);
  for (const line of logs) assertNoSecret(line, "log");
});

test("[simulada] endpoint: 429 de Google, sin clave en la respuesta ni en el log", async () => {
  const { deps, logs } = setup();
  deps.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: KEY }) });
  const limiter = createRateLimiter({ limit: 10, windowMs: 60_000 });
  const response = await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: member(), deps: async () => deps, limiter });
  assert.equal(response.status, 429);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(body.message, TRANSLATE_BUSY_MESSAGE);
  assert.equal(body.error, "saturado");
  assertNoSecret(JSON.stringify(body), "respuesta");
  for (const line of logs) assertNoSecret(line, "log");
  assert.doesNotMatch(String(body.message), /Google|API|clave|429|HTTP/i);
});

test("[simulada] límite por usuario: 429 con aviso para el chatter; otro usuario no cuenta", async () => {
  const { deps } = setup();
  const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });
  const one = { session: member("ana"), deps: async () => deps, limiter };
  const two = { session: member("bruno"), deps: async () => deps, limiter };
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), one)).status, 200);
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), one)).status, 200);
  const blocked = await handleTranslate(post({ texts: ["hi"], target: "es" }), one);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("Retry-After"), "60");
  const body = await blocked.json() as Record<string, unknown>;
  assert.equal(body.message, TRANSLATE_BUSY_MESSAGE);
  assert.equal(body.error, "ritmo");
  assert.doesNotMatch(JSON.stringify(body), /Google|API|clave|limite|FANLINK|minuto/i);
  assertNoSecret(JSON.stringify(body), "respuesta");
  assert.equal((await handleTranslate(new Request("http://x/api/translate"), one)).status, 200, "GET no cuenta para el ritmo");
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), two)).status, 200);
});

test("FANLINK_TRANSLATE_PER_MINUTE: por defecto 120, tope 300", () => {
  assert.equal(resolveTranslateLimit(undefined), TRANSLATE_PER_MINUTE_DEFAULT);
  assert.equal(resolveTranslateLimit(""), TRANSLATE_PER_MINUTE_DEFAULT);
  assert.equal(resolveTranslateLimit("no"), TRANSLATE_PER_MINUTE_DEFAULT);
  assert.equal(resolveTranslateLimit("10"), 10);
  assert.equal(resolveTranslateLimit("9999"), TRANSLATE_PER_MINUTE_MAX);
  assert.equal(resolveTranslateLimit("0"), TRANSLATE_PER_MINUTE_DEFAULT);
  assert.equal(resolveTranslateLimit("-5"), TRANSLATE_PER_MINUTE_DEFAULT);
  assert.equal(resolveTranslateLimit("1e3"), TRANSLATE_PER_MINUTE_MAX);
  assert.equal(resolveTranslateLimit("301"), TRANSLATE_PER_MINUTE_MAX);
});

test("[simulada] un 400 no consume cuota", async () => {
  const { deps } = setup();
  const limiter = createRateLimiter({ limit: 1, windowMs: 60_000 });
  const ctx = { session: member("ana"), deps: async () => deps, limiter };
  assert.equal((await handleTranslate(post({ texts: [], target: "es" }), ctx)).status, 400);
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), ctx)).status, 200);
});

test("[simulada] el dueño traduce aunque no tenga el permiso mensajes", async () => {
  const { deps } = setup();
  const limiter = createRateLimiter({ limit: 5, windowMs: 60_000 });
  const owner = async () => ({ role: "owner" as const, perms: [], userId: "dueña" });
  assert.equal((await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: owner, deps: async () => deps, limiter })).status, 200);
});

test("[simulada] si el fetch lanza un error con la clave, 502 y la clave no sale", async () => {
  const { deps, logs } = setup();
  deps.fetch = async () => { throw new Error(`falló la petición con ${KEY}`); };
  const limiter = createRateLimiter({ limit: 5, windowMs: 60_000 });
  const response = await handleTranslate(post({ texts: ["hi"], target: "es" }), { session: member(), deps: async () => deps, limiter });
  assert.equal(response.status, 502);
  const body = await response.json() as Record<string, unknown>;
  assertNoSecret(JSON.stringify(body), "respuesta");
  for (const line of logs) assertNoSecret(line, "log");
  assert.deepEqual(logs, Array(3).fill("[fanlink:translate] google error=Error"));
});

test("[simulada] Google da 429 o 503 un momento: se repite con espera y el chatter recibe la traducción", async () => {
  const { deps, store, logs } = setup();
  const waits: number[] = [];
  deps.sleep = async (ms) => void waits.push(ms);
  const good = deps.fetch;
  let tries = 0;
  deps.fetch = async (url, init) => {
    tries += 1;
    if (tries === 1) return { ok: false, status: 429, json: async () => ({}) };
    if (tries === 2) return { ok: false, status: 503, json: async () => ({}) };
    return good(url, init);
  };
  const result = await translateWithGoogle(deps, { texts: ["hi"], target: "es" });
  assert.equal(result.ok, true);
  assert.equal(tries, 3);
  assert.deepEqual(waits, [300, 1000]);
  assert.equal(store.size, 1, "la traducción se guarda en la caché");
  assert.deepEqual(logs.slice(0, 2), ["[fanlink:translate] google status=429", "[fanlink:translate] google status=503"]);
});

test("[simulada] un 400 o 403 de Google no se repite", async () => {
  for (const status of [400, 403]) {
    const { deps } = setup();
    let tries = 0;
    deps.fetch = async () => { tries += 1; return { ok: false, status, json: async () => ({}) }; };
    assert.deepEqual(await translateWithGoogle(deps, { texts: ["hi"], target: "es" }), { ok: false, error: "fallo" });
    assert.equal(tries, 1);
  }
});

test("[simulada] un lote de 50 textos va en UNA petición a Google", async () => {
  const { deps, calls } = setup();
  const texts = Array.from({ length: MAX_TEXTS }, (_, index) => `Hello number ${index}`);
  const result = await translateWithGoogle(deps, { texts, target: "es" });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal((calls[0]!.body.q as string[]).length, MAX_TEXTS);
});

test("el límite por defecto sube a 120 por minuto, que con lotes sobra", () => {
  assert.equal(TRANSLATE_PER_MINUTE_DEFAULT, 120);
});
