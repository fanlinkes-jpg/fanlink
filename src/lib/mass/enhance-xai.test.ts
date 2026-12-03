/**
 * Pruebas de la llamada a xAI con una API SIMULADA (`fetch` falso). No se llama a api.x.ai ni se usa ninguna clave real.
 * Sin probar contra la API real de Grok ni contra OnlyFans.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRateLimiter, ENHANCE_PER_MINUTE } from "./enhance.ts";
import { runEnhance, xaiModel, XAI_RESPONSES_URL, type EnhanceDeps, type XaiFetch } from "./enhance-xai.ts";

const SIMULATED_KEY = "xai-CLAVE-FALSA-DE-PRUEBA";
const request = {
  creatorId: "creadora-interna-1",
  category: "oferta_flash",
  draft: "Oferta para {name}, escríbeme a ana@correo.com",
  variants: 3,
  language: "es",
  context: { flow: "general", include: ["Fans"], tierPrices: [{ label: "Spender", usd: 15 }], ppv: true, mediaCount: 1, pieceIndex: 0, pieceCount: 1 },
};

type Call = { url: string; headers: Record<string, string>; body: any };

function sim(responder: (call: Call, signal: AbortSignal) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) {
  const calls: Call[] = [];
  const fetchImpl: XaiFetch = (url, init) => {
    const call = { url, headers: init.headers, body: JSON.parse(init.body) };
    calls.push(call);
    return responder(call, init.signal);
  };
  return { calls, fetchImpl };
}

const good = (variants: string[]) => async () => ({ ok: true, status: 200, json: async () => ({ status: "completed", output_text: JSON.stringify({ variants }), usage: { input_tokens: 300, output_tokens: 120 } }) });

function deps(patch: Partial<EnhanceDeps> & { fetchImpl: XaiFetch }): EnhanceDeps & { logs: Array<Record<string, unknown>> } {
  const logs: Array<Record<string, unknown>> = [];
  return { apiKey: SIMULATED_KEY, userKey: "usuario-1", limiter: createRateLimiter({ limit: ENHANCE_PER_MINUTE, windowMs: 60_000 }), log: (entry) => logs.push(entry), logs, ...patch };
}

test("[simulada] sin XAI_API_KEY no se llama a xAI y se devuelve «sin-clave»", async () => {
  const { calls, fetchImpl } = sim(good(["x {name}"]));
  for (const apiKey of [undefined, "", "   "]) {
    const result = await runEnhance(request, deps({ fetchImpl, apiKey }));
    assert.equal(result.ok, false);
    assert.equal((result as { code: string }).code, "sin-clave");
  }
  assert.equal(calls.length, 0);
});

test("[simulada] camino bueno: endpoint de Responses, clave solo en la cabecera, modelo por defecto grok-4.3", async () => {
  const { calls, fetchImpl } = sim(good(["Oferta {name} 🔥", "Solo hoy {name}", "Mira {name}"]));
  const d = deps({ fetchImpl });
  const result = await runEnhance(request, d);
  assert.equal(result.ok, true);
  assert.deepEqual((result as { variants: string[] }).variants, ["Oferta {name} 🔥", "Solo hoy {name}", "Mira {name}"]);
  assert.equal((result as { scrubbed: boolean }).scrubbed, true);
  assert.equal((result as { model: string }).model, "grok-4.3");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, XAI_RESPONSES_URL);
  assert.equal(XAI_RESPONSES_URL, "https://api.x.ai/v1/responses");
  assert.equal(calls[0].headers.Authorization, `Bearer ${SIMULATED_KEY}`);
  assert.equal(calls[0].body.model, "grok-4.3");
  assert.equal(calls[0].body.store, false);
  const sent = JSON.stringify(calls[0].body);
  assert.doesNotMatch(sent, new RegExp(SIMULATED_KEY));
  assert.doesNotMatch(sent, /creadora-interna-1|ana@correo|usuario-1/);
  assert.match(sent, /Categoría: Oferta flash/);
});

test("[simulada] FANLINK_XAI_MODEL cambia el modelo; un valor raro vuelve al de por defecto", async () => {
  assert.equal(xaiModel(undefined), "grok-4.3");
  assert.equal(xaiModel("  grok-4.7 "), "grok-4.7");
  assert.equal(xaiModel("grok 4; drop"), "grok-4.3");
  const { calls, fetchImpl } = sim(good(["A {name}"]));
  await runEnhance(request, deps({ fetchImpl, model: "grok-4.7" }));
  assert.equal(calls[0].body.model, "grok-4.7");
  assert.deepEqual(calls[0].body.reasoning, { effort: "low" });
});

test("[simulada] el log lleva código, modelo, tiempos y tokens, pero nunca la clave ni los textos", async () => {
  const { fetchImpl } = sim(good(["Texto secreto de la variante {name}"]));
  const d = deps({ fetchImpl });
  await runEnhance(request, d);
  assert.equal(d.logs.length, 1);
  const line = JSON.stringify(d.logs[0]);
  assert.match(line, /"ok":true/);
  assert.match(line, /"inputTokens":300/);
  assert.doesNotMatch(line, new RegExp(SIMULATED_KEY));
  assert.doesNotMatch(line, /secreto|Oferta para|creadora-interna/);
});

test("[simulada] 401: mala configuración; 403: permiso (no siempre es la clave); 429: IA saturada; 500: error genérico; sin filtrar la clave", async () => {
  const codes: Array<[number, string]> = [[401, "clave-invalida"], [403, "permiso"], [429, "xai-limite"], [500, "red"], [503, "red"]];
  for (const [status, code] of codes) {
    const { fetchImpl } = sim(async () => ({ ok: false, status, json: async () => ({ error: `fallo con ${SIMULATED_KEY}` }) }));
    const result = await runEnhance(request, deps({ fetchImpl }));
    assert.equal(result.ok, false);
    assert.equal((result as { code: string }).code, code);
    assert.doesNotMatch((result as { message: string }).message, new RegExp(SIMULATED_KEY));
  }
});

test("[simulada] red caída, JSON roto y respuesta sin variantes dan un aviso claro", async () => {
  const down = sim(async () => { throw new Error(`ECONNRESET ${SIMULATED_KEY}`); });
  const a = await runEnhance(request, deps({ fetchImpl: down.fetchImpl }));
  assert.equal((a as { code: string }).code, "red");
  assert.doesNotMatch((a as { message: string }).message, new RegExp(SIMULATED_KEY));
  const broken = sim(async () => ({ ok: true, status: 200, json: async () => { throw new Error("json roto"); } }));
  assert.equal(((await runEnhance(request, deps({ fetchImpl: broken.fetchImpl }))) as { code: string }).code, "red");
  const empty = sim(async () => ({ ok: true, status: 200, json: async () => ({ status: "completed", output_text: "{\"variants\":[]}" }) }));
  assert.equal(((await runEnhance(request, deps({ fetchImpl: empty.fetchImpl }))) as { code: string }).code, "respuesta");
});

test("[simulada] el tiempo agotado corta la petición", async () => {
  const slow = sim((_call, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("abortado")))));
  const result = await runEnhance(request, deps({ fetchImpl: slow.fetchImpl, timeoutMs: 20 }));
  assert.equal(result.ok, false);
  assert.equal((result as { code: string }).code, "red");
});

test("[simulada] petición no válida: no se llama a xAI ni se gasta el cupo", async () => {
  const { calls, fetchImpl } = sim(good(["x {name}"]));
  const d = deps({ fetchImpl });
  const result = await runEnhance({ ...request, category: "nada" }, d);
  assert.equal((result as { code: string }).code, "no-valido");
  assert.equal(calls.length, 0);
  for (let i = 0; i < ENHANCE_PER_MINUTE; i += 1) assert.equal((await runEnhance(request, d)).ok, true);
});

test("[simulada] 10 usos por usuario y minuto: el 11.º se rechaza sin llamar a xAI; otro usuario sigue", async () => {
  const { calls, fetchImpl } = sim(good(["x {name}"]));
  const limiter = createRateLimiter({ limit: ENHANCE_PER_MINUTE, windowMs: 60_000 });
  for (let i = 0; i < 10; i += 1) assert.equal((await runEnhance(request, deps({ fetchImpl, limiter }))).ok, true);
  const eleventh = await runEnhance(request, deps({ fetchImpl, limiter }));
  assert.equal(eleventh.ok, false);
  assert.equal((eleventh as { code: string }).code, "limite");
  assert.ok(((eleventh as { retryAfterSec?: number }).retryAfterSec ?? 0) >= 1);
  assert.equal(calls.length, 10);
  assert.equal((await runEnhance(request, deps({ fetchImpl, limiter, userKey: "usuario-2" }))).ok, true);
  assert.equal(calls.length, 11);
});

test("[simulada] 403 se explica como permiso y sin tecnicismos para el chatter", async () => {
  const { fetchImpl } = sim(async () => ({ ok: false, status: 403, json: async () => ({}) }));
  const result = (await runEnhance(request, deps({ fetchImpl }))) as { ok: false; code: string; message: string };
  assert.equal(result.code, "permiso");
  assert.match(result.message, /no está disponible con esta cuenta/);
  assert.doesNotMatch(result.message, /clave|token|403|API|xAI|modelo/i);
});

test("[simulada] las variantes con enlaces o contactos que devuelva Grok no llegan al chatter", async () => {
  const { fetchImpl } = sim(good(["Hola {name} 😘", "Escríbeme a pepe@correo.com", "mira t.me/pepe"]));
  const result = await runEnhance(request, deps({ fetchImpl }));
  assert.equal(result.ok, true);
  assert.deepEqual((result as { variants: string[] }).variants, ["Hola {name} 😘"]);
  const all = sim(good(["snap: pepe"]));
  assert.equal(((await runEnhance(request, deps({ fetchImpl: all.fetchImpl }))) as { code: string }).code, "respuesta");
});

test("[simulada] si el borrador lleva {name}, se descartan las variantes que no lo conservan; con al menos una no se reintenta", async () => {
  const { calls, fetchImpl } = sim(good(["Hola {name}", "Buenas noches", "Oye {name} 🔥"]));
  const result = await runEnhance(request, deps({ fetchImpl }));
  assert.equal(result.ok, true);
  assert.deepEqual((result as { variants: string[] }).variants, ["Hola {name}", "Oye {name} 🔥"]);
  assert.equal(calls.length, 1);
});

test("[simulada] si ninguna variante conserva {name}, se reintenta una vez (sin gastar otro cupo) y se usan las del segundo intento", async () => {
  let n = 0;
  const { calls, fetchImpl } = sim(async () => {
    n += 1;
    const variants = n === 1 ? ["Hola guapo", "Qué tal"] : ["Hola {name}", "Qué tal {name}", "Ven {name}"];
    const usage = n === 1 ? { input_tokens: 100, output_tokens: 20 } : { input_tokens: 80, output_tokens: 15 };
    return { ok: true, status: 200, json: async () => ({ status: "completed", output_text: JSON.stringify({ variants }), usage }) };
  });
  const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });
  const d = deps({ fetchImpl, limiter });
  const result = await runEnhance(request, d);
  assert.equal(result.ok, true);
  assert.deepEqual((result as { variants: string[] }).variants, ["Hola {name}", "Qué tal {name}", "Ven {name}"]);
  assert.equal(calls.length, 2);
  assert.equal(d.logs[0].attempts, 2);
  assert.equal(d.logs[0].inputTokens, 180);
  assert.equal(d.logs[0].outputTokens, 35);
  // El reintento es del mismo clic: queda 1 uso del cupo de 2.
  assert.equal((await runEnhance(request, deps({ fetchImpl, limiter }))).ok, true);
});

test("[simulada] si tras el reintento sigue sin {name}, el log suma los tokens de los dos intentos", async () => {
  const { fetchImpl } = sim(async () => ({ ok: true, status: 200, json: async () => ({ status: "completed", output_text: JSON.stringify({ variants: ["Hola", "{{name}}", "Hola{name}tal"] }), usage: { input_tokens: 50, output_tokens: 7 } }) }));
  const d = deps({ fetchImpl });
  const result = (await runEnhance(request, d)) as { ok: false; code: string };
  assert.equal(result.code, "sin-nombre");
  assert.equal(d.logs[0].attempts, 2);
  assert.equal(d.logs[0].inputTokens, 100);
  assert.equal(d.logs[0].outputTokens, 14);
});

test("[simulada] si tras el reintento sigue sin {name}, el chatter ve un error claro y sencillo", async () => {
  const { calls, fetchImpl } = sim(good(["Hola", "Qué tal", "Ven"]));
  const result = (await runEnhance(request, deps({ fetchImpl }))) as { ok: false; code: string; message: string };
  assert.equal(result.ok, false);
  assert.equal(result.code, "sin-nombre");
  assert.match(result.message, /nombre del fan/);
  assert.doesNotMatch(result.message, /token|API|xAI|modelo|variante|JSON|schema|retry|reintent/i);
  assert.equal(calls.length, 2);
});

test("[simulada] si el borrador no lleva {name}, las variantes sin él se aceptan y no se reintenta", async () => {
  const { calls, fetchImpl } = sim(good(["Pack nuevo hoy", "Te lo guardo", "¿Lo quieres?"]));
  const result = await runEnhance({ ...request, draft: "Pack nuevo hoy" }, deps({ fetchImpl }));
  assert.equal(result.ok, true);
  assert.deepEqual((result as { variants: string[] }).variants, ["Pack nuevo hoy", "Te lo guardo", "¿Lo quieres?"]);
  assert.equal(calls.length, 1);
});
