/** Cliente del traductor con servidor SIMULADO. Sin probar contra Google ni OnlyFans. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { anyTranslator, fanLanguageAuto, setTranslateFetcher, translateManyAuto } from "./translate-client.ts";
import { TranslateError } from "./translator.ts";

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

test("[simulada] 429 del servidor: rate-limit, aviso sin nada técnico", async () => {
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    return json(429, { error: "ritmo", message: "El traductor está ocupado. Prueba de nuevo en un momento." });
  });
  await assert.rejects(translateManyAuto(["hi"], { source: null, target: "es" }), (e: unknown) => e instanceof TranslateError && e.code === "rate-limit");
});

test("[simulada] los textos del hilo salen en una sola petición y sin duplicados", async () => {
  const bodies: Array<{ texts: string[] }> = [];
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    const body = JSON.parse(init!.body!) as { texts: string[] };
    bodies.push(body);
    return json(200, { texts: body.texts.map((text) => `es:${text}`), sources: body.texts.map(() => "en"), source: "en", same: false });
  });
  await translateManyAuto(["hi"], { source: null, target: "es" });
  bodies.length = 0;
  const done = await Promise.all([
    translateManyAuto(["hello"], { source: null, target: "es" }),
    translateManyAuto(["hello"], { source: null, target: "es" }),
    translateManyAuto(["bye", "x"], { source: null, target: "es" }),
    translateManyAuto(["hi"], { source: null, target: "es" }),
  ]);
  assert.equal(bodies.length, 1, "una sola petición");
  assert.deepEqual(bodies[0]!.texts, ["hello", "bye"], "sin repetidos, sin lo ya traducido y sin textos de 1 carácter");
  assert.deepEqual(done.map((item) => item.texts), [["es:hello"], ["es:hello"], ["es:bye", "x"], ["es:hi"]]);
});

test("[simulada] tras un 429 no sale nada hasta que acaba la pausa", async () => {
  let posts = 0;
  setTranslateFetcher(async (_url, init) => {
    if (init?.method === "GET") return json(200, { configured: true });
    posts += 1;
    return json(429, { error: "saturado" });
  });
  await assert.rejects(translateManyAuto(["hola"], { source: null, target: "en" }), (e: unknown) => e instanceof TranslateError && e.code === "rate-limit");
  await assert.rejects(translateManyAuto(["otra"], { source: null, target: "en" }), (e: unknown) => e instanceof TranslateError && e.code === "rate-limit");
  await assert.rejects(fanLanguageAuto(["hello there"]).then((value) => { if (value == null) throw new TranslateError("rate-limit"); return value; }), (e: unknown) => e instanceof TranslateError);
  assert.equal(posts, 1, "solo la primera petición llega al servidor");
  setTranslateFetcher(async () => json(200, { configured: false }));
});
