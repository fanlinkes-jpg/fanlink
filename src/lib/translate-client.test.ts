/** Cliente del traductor con servidor SIMULADO. Sin probar contra Google ni OnlyFans. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { anyTranslator, fanLanguageAuto, setTranslateFetcher, setTranslateTiming, translateManyAuto } from "./translate-client.ts";
import { TranslateError } from "./translator.ts";
import { createRateLimiter } from "./mass/enhance.ts";
import { handleTranslate } from "./translate-http.ts";
import type { TranslateDeps } from "./translate-google.ts";

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

test("[simulada] con clave usa siempre el servidor", async () => {
  let posts = 0;
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    posts += 1;
    const body = JSON.parse(init!.body!) as { mode?: string };
    if (body.mode === "detect") return json(200, { languages: [{ language: "en", confidence: 1 }] });
    return json(200, { texts: ["hola"], sources: ["en"], source: "en", same: false });
  });
  assert.deepEqual(await translateManyAuto(["hi"], { source: null, target: "es" }), { texts: ["hola"], source: "en", same: false });
  await translateManyAuto(["hi"], { source: null, target: "es" });
  assert.equal(posts, 1, "segunda vez desde la caché del navegador");
  assert.equal(anyTranslator(), true);
  assert.equal(await fanLanguageAuto(["hello"]), "en");
});

test("[simulada] sin clave ni Chrome: unsupported (aviso para el chatter)", async () => {
  setTranslateFetcher(async () => json(200, { configured: false }));
  await assert.rejects(translateManyAuto(["hi"], { source: null, target: "es" }), (e: unknown) => e instanceof TranslateError && e.code === "unsupported");
  assert.equal(anyTranslator(), false);
});

test("[simulada] 429 que no se quita: tras todos los reintentos, rate-limit con aviso sin nada técnico", async () => {
  const waits: number[] = [];
  setTranslateTiming({ sleep: async (ms) => void waits.push(ms), windowMs: 1 });
  let posts = 0;
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    posts += 1;
    return json(429, { error: "ritmo", message: "El traductor está ocupado. Prueba de nuevo en un momento." });
  });
  await assert.rejects(translateManyAuto(["hi"], { source: null, target: "es" }), (e: unknown) => e instanceof TranslateError && e.code === "rate-limit");
  assert.equal(posts, 5, "1 intento + 4 reintentos");
  assert.deepEqual(waits, [800, 1600, 3200, 6400], "espera creciente");
  setTranslateTiming({});
});

type Post = { texts: string[]; target: string; source: string | null; mode?: string };

/** Servidor simulado: traduce «X» como «ES:X» y apunta las peticiones. */
function fakeServer(options: { onPost?: (post: Post, call: number) => ReturnType<typeof json> | null } = {}) {
  const posts: Post[] = [];
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    const post = JSON.parse(init!.body!) as Post;
    posts.push(post);
    const forced = options.onPost?.(post, posts.length);
    if (forced) return forced;
    return json(200, { texts: post.texts.map((text) => `ES:${text}`), sources: post.texts.map(() => "en"), source: "en", same: false });
  });
  return posts;
}

test("[simulada] 80 mensajes que piden traducción a la vez van en 2 peticiones, no en 80", async () => {
  setTranslateTiming({ sleep: async () => {}, windowMs: 5 });
  const posts = fakeServer();
  const messages = Array.from({ length: 80 }, (_, index) => `Hello honey ${index}`);
  const done = await Promise.all(messages.map((text) => translateManyAuto([text], { source: null, target: "es" })));
  assert.equal(done.length, 80);
  assert.deepEqual(done.map((item) => item.texts[0]), messages.map((text) => `ES:${text}`), "cada mensaje recibe SU traducción");
  assert.equal(posts.length, 2, "50 + 30");
  assert.deepEqual(posts.map((post) => post.texts.length).sort((a, b) => a - b), [30, 50]);
  setTranslateTiming({});
});

test("[simulada] con el límite real del servidor (60/min) 80 mensajes ya no dan «ocupado»", async () => {
  setTranslateTiming({ sleep: async () => {}, windowMs: 5 });
  const limiter = createRateLimiter({ limit: 60, windowMs: 60_000 });
  const deps = { apiKey: "k", fetch: async (_url: string, init: { body: string }) => {
    const q = (JSON.parse(init.body) as { q: string[] }).q;
    return { ok: true, status: 200, json: async () => ({ data: { translations: q.map((t) => ({ translatedText: `ES:${t}`, detectedSourceLanguage: "en" })) } }) };
  }, cache: { get: async () => [], put: async () => {} } } as unknown as TranslateDeps;
  let posts = 0;
  let busy = 0;
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    posts += 1;
    const response = await handleTranslate(new Request("http://x/api/translate", { method: "POST", body: init!.body }), { session: async () => ({ role: "owner", perms: [], userId: "u" }), deps: async () => deps, limiter });
    if (response.status === 429) busy += 1;
    return { ok: response.ok, status: response.status, json: () => response.json() };
  });
  const done = await Promise.all(Array.from({ length: 80 }, (_, index) => translateManyAuto([`Hi ${index}`], { source: null, target: "es" })));
  assert.equal(done.every((item, index) => item.texts[0] === `ES:Hi ${index}`), true);
  assert.equal(busy, 0);
  assert.ok(posts <= 3, `peticiones: ${posts}`);
  setTranslateTiming({});
});

test("[simulada] el mismo texto pedido varias veces a la vez se manda una sola vez, y luego sale de la caché", async () => {
  setTranslateTiming({ sleep: async () => {}, windowMs: 5 });
  const posts = fakeServer();
  await Promise.all([1, 2, 3].map(() => translateManyAuto(["Hello"], { source: null, target: "es" })));
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0]!.texts, ["Hello"]);
  await translateManyAuto(["Hello"], { source: null, target: "es" });
  assert.equal(posts.length, 1);
  setTranslateTiming({});
});

test("[simulada] un 429 pasajero se reintenta solo y no llega error al chatter", async () => {
  const waits: number[] = [];
  setTranslateTiming({ sleep: async (ms) => void waits.push(ms), windowMs: 5 });
  const posts = fakeServer({ onPost: (_post, call) => (call <= 2 ? json(429, { error: "ritmo" }) : null) });
  const done = await translateManyAuto(["Hello"], { source: null, target: "es" });
  assert.deepEqual(done.texts, ["ES:Hello"]);
  assert.equal(done.same, false);
  assert.equal(posts.length, 3);
  assert.deepEqual(waits, [800, 1600]);
  setTranslateTiming({});
});

test("[simulada] Retry-After del servidor alarga la espera, con tope de 10 s", async () => {
  const waits: number[] = [];
  setTranslateTiming({ sleep: async (ms) => void waits.push(ms), windowMs: 5 });
  let n = 0;
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    n += 1;
    if (n === 1) return { ok: false, status: 429, headers: { get: () => "4" }, json: async () => ({}) };
    if (n === 2) return { ok: false, status: 429, headers: { get: () => "60" }, json: async () => ({}) };
    return json(200, { texts: ["ES:Hello"], sources: ["en"], source: "en", same: false });
  });
  await translateManyAuto(["Hello"], { source: null, target: "es" });
  assert.deepEqual(waits, [4000, 10_000]);
  setTranslateTiming({});
});

test("[simulada] un 502 o un corte de red también se reintentan; un 400 no", async () => {
  setTranslateTiming({ sleep: async () => {}, windowMs: 5 });
  let n = 0;
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    n += 1;
    if (n === 1) return json(502, {});
    if (n === 2) throw new Error("red caída");
    return json(200, { texts: ["ES:Hello"], sources: ["en"], source: "en", same: false });
  });
  assert.deepEqual((await translateManyAuto(["Hello"], { source: null, target: "es" })).texts, ["ES:Hello"]);
  assert.equal(n, 3);
  n = 0;
  setTranslateFetcher(async (_url, init) => (init?.method === "GET" ? json(200, { configured: true }) : (n += 1, json(400, {}))));
  await assert.rejects(translateManyAuto(["Hello"], { source: null, target: "es" }), (e: unknown) => e instanceof TranslateError && e.code === "failed");
  assert.equal(n, 1, "una petición mala no se repite");
  setTranslateTiming({});
});

test("[simulada] la pregunta «¿hay clave?» también se reintenta si el servidor falla un momento", async () => {
  setTranslateTiming({ sleep: async () => {}, windowMs: 5 });
  let gets = 0;
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") {
      gets += 1;
      return gets === 1 ? json(502, {}) : json(200, { configured: true });
    }
    return json(200, { texts: ["ES:Hello"], sources: ["en"], source: "en", same: false });
  });
  assert.deepEqual((await translateManyAuto(["Hello"], { source: null, target: "es" })).texts, ["ES:Hello"]);
  assert.equal(gets, 2);
  setTranslateTiming({});
});

test("[simulada] textos de varios idiomas destino van en lotes separados y vacíos no se mandan", async () => {
  setTranslateTiming({ sleep: async () => {}, windowMs: 5 });
  const posts = fakeServer();
  const [a, b] = await Promise.all([
    translateManyAuto(["Hello", "  ", "Bye"], { source: null, target: "es" }),
    translateManyAuto(["Hello"], { source: null, target: "fr" }),
  ]);
  assert.deepEqual(a.texts, ["ES:Hello", "  ", "ES:Bye"]);
  assert.deepEqual(b.texts, ["ES:Hello"]);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts.map((post) => post.target).sort(), ["es", "fr"]);
  assert.deepEqual(posts.find((post) => post.target === "es")!.texts, ["Hello", "Bye"]);
  setTranslateTiming({});
});

test("[simulada] más de 50 textos de una sola llamada se parten en lotes de 50", async () => {
  setTranslateTiming({ sleep: async () => {}, windowMs: 5 });
  const posts = fakeServer();
  const texts = Array.from({ length: 120 }, (_, index) => `t${index}`);
  const done = await translateManyAuto(texts, { source: null, target: "es" });
  assert.deepEqual(done.texts, texts.map((text) => `ES:${text}`));
  assert.deepEqual(posts.map((post) => post.texts.length), [50, 50, 20]);
  setTranslateTiming({});
});
