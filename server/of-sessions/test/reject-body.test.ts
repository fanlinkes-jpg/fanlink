import assert from "node:assert/strict";
import { test } from "node:test";
import { CONSENT_REASON, isConsentReason, rejectLogLine, rejectReason, safeText } from "../send/reject-body.ts";
import { deliverPpvPost } from "../send/ppv-api.ts";
import { deliverTextReplyPost } from "../send/online-broadcast.ts";

const secret = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const body = JSON.stringify({
  error: { code: 0, message: "Wrong price" },
  sess: secret,
  headers: { cookie: `sess=${secret}; auth_id=42`, sign: "51:abc:def", "x-bc": secret },
  note: `token=${secret} Bearer abc.def-ghi`,
});

function jsonError(message: string, extra: Record<string, unknown> = {}, code: unknown = 0): string {
  return JSON.stringify({ error: { code, message }, ...extra });
}

function assertClean(line: string, reason: string | null, leaked: string): void {
  assert.doesNotMatch(line, new RegExp(leaked.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  if (reason) assert.doesNotMatch(reason, new RegExp(leaked.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
}

test("al log solo van status, code y el message saneado; un cuerpo que no es JSON no sale", () => {
  const line = rejectLogLine(400, body);
  assert.equal(line, "status=400 code=0 mensaje=Wrong price");
  assert.doesNotMatch(line, /sess|cookie|token|Bearer|x-bc/i);
  assert.equal(rejectReason(body), "OnlyFans dice: Wrong price");
  assert.equal(rejectLogLine(400, "<html>no</html>"), "status=400 code=- mensaje=-");
  assert.equal(rejectReason("<html>no</html>"), null);
  assert.equal(rejectLogLine(400, undefined), "status=400 code=- mensaje=-");
});

test("fuga auth_hash no sale en el log ni en el motivo", () => {
  const raw = jsonError("Wrong price", { auth_hash: secret });
  const line = rejectLogLine(400, raw);
  const reason = rejectReason(raw);
  assert.match(line, /status=400 code=0 mensaje=Wrong price/);
  assertClean(line, reason, "auth_hash");
  assertClean(line, reason, secret);
});

test("fuga user_agent no sale en el log ni en el motivo", () => {
  const agent = "Mozilla/5.0 SecretBuild/12345";
  const raw = jsonError("Wrong price", { user_agent: agent, "user-agent": agent });
  const line = rejectLogLine(400, raw);
  const reason = rejectReason(raw);
  assertClean(line, reason, "Mozilla");
  assertClean(line, reason, "SecretBuild");
  assert.equal(reason, "OnlyFans dice: Wrong price");
});

test("fuga xbc no sale en el log ni en el motivo", () => {
  const xbc = "xbc_9f8e7d6c5b4a3210";
  const raw = jsonError("Wrong price", { xbc, "x-bc": xbc });
  const line = rejectLogLine(400, raw);
  const reason = rejectReason(raw);
  assertClean(line, reason, xbc);
  assertClean(line, reason, "xbc_");
});

test("fuga email no sale en el log ni en el motivo", () => {
  const raw = jsonError("Wrong price", { email: "fan@example.com" });
  const line = rejectLogLine(400, raw);
  const reason = rejectReason(raw);
  assertClean(line, reason, "fan@example.com");
  assertClean(line, reason, "example.com");
  assert.equal(reason, "OnlyFans dice: Wrong price");
});

test("fuga sess no sale en el log ni en el motivo", () => {
  const raw = jsonError("Wrong price", { sess: secret, session: secret });
  const line = rejectLogLine(400, raw);
  const reason = rejectReason(raw);
  assertClean(line, reason, secret);
  assertClean(line, reason, "sess=");
});

test("fuga sess%3D en un cuerpo que no es JSON no va ni al log ni al chatter", () => {
  const raw = `<html>cookie sess%3D${secret}; auth_id=42</html>`;
  const line = rejectLogLine(403, raw);
  assert.equal(line, "status=403 code=- mensaje=-");
  assert.equal(rejectReason(raw), null);
  assert.doesNotMatch(line, /sess/i);
  assert.doesNotMatch(line, new RegExp(secret));
});

test("fuga de tokens cortos (8 o más, letras y dígitos) se sustituye", () => {
  const raw = jsonError("Error ab12cd34 invalid");
  const reason = rejectReason(raw);
  assert.equal(reason, "OnlyFans dice: Error … invalid");
  assert.doesNotMatch(rejectLogLine(400, raw), /ab12cd34/);
});

test("fuga de números de 9 o 16 dígitos se sustituye", () => {
  const raw = jsonError("id 123456789 card 1234567890123456 failed");
  const reason = rejectReason(raw);
  assert.equal(reason, "OnlyFans dice: id … card … failed");
  const line = rejectLogLine(400, raw);
  assert.doesNotMatch(line, /123456789/);
  assert.doesNotMatch(line, /1234567890123456/);
});

test("fuga de emails dentro de error.message se sustituye", () => {
  const raw = jsonError("Contact support@onlyfans.com please");
  const reason = rejectReason(raw);
  assert.equal(reason, "OnlyFans dice: Contact … please");
  assert.doesNotMatch(rejectLogLine(400, raw), /@onlyfans/);
  assert.doesNotMatch(rejectLogLine(400, raw), /support@/);
});

test("PPV y texto rechazados anotan status, code y el motivo de OnlyFans", async () => {
  const lines: string[] = [];
  const ppv = await deliverPpvPost({
    fanId: "7", text: "desbloquea", priceCents: 4000, mediaIds: ["501"], previewIds: [], dryRun: false,
    log: (line) => lines.push(line),
    request: async () => ({ status: 400, json: null, retryAfterMs: 0, errorText: body }),
  });
  assert.equal(ppv.reason, "OnlyFans dice: Wrong price");
  const text = await deliverTextReplyPost({
    fanId: "7", text: "hola", priceCents: null, replyToMessageId: "123", dryRun: false,
    log: (line) => lines.push(line),
    request: async () => ({ status: 403, json: null, retryAfterMs: 0, errorText: "" }),
  });
  assert.equal(text.reason, "No se envió");
  assert.match(lines[0] ?? "", /ppv rechazado status=400 code=0 mensaje=Wrong price/);
  assert.match(lines[1] ?? "", /texto rechazado status=403 code=- mensaje=-/);
  assert.ok(lines.every((line) => !line.includes(secret) && !line.includes("cuerpo=")));
});

test("un 5xx queda pendiente y no se reintenta, en PPV y en texto", async () => {
  const lines: string[] = [];
  let posts = 0;
  const ppv = await deliverPpvPost({
    fanId: "7", text: "x", priceCents: 4000, mediaIds: ["501"], previewIds: [], dryRun: false,
    log: (line) => lines.push(line),
    request: async () => { posts += 1; return { status: 502, json: null, retryAfterMs: 0, errorText: jsonError("upstream") }; },
  });
  assert.equal(ppv.reason, "Pendiente de confirmar");
  const text = await deliverTextReplyPost({
    fanId: "7", text: "x", priceCents: null, replyToMessageId: "123", dryRun: false,
    log: (line) => lines.push(line),
    request: async () => { posts += 1; return { status: 500, json: null, retryAfterMs: 0, errorText: "" }; },
  });
  assert.equal(text.reason, "Pendiente de confirmar");
  assert.equal(posts, 2);
  assert.match(lines[0] ?? "", /ppv rechazado status=502/);
  assert.match(lines[1] ?? "", /texto rechazado status=500/);
});

test("un 429 anota también la línea de log con status", async () => {
  const lines: string[] = [];
  const ppv = await deliverPpvPost({
    fanId: "7", text: "x", priceCents: 4000, mediaIds: ["501"], previewIds: [], dryRun: false,
    log: (line) => lines.push(line),
    request: async () => ({ status: 429, json: null, retryAfterMs: 1500, errorText: jsonError("slow down") }),
  });
  assert.equal(ppv.reason, "OnlyFans respondió 429");
  const text = await deliverTextReplyPost({
    fanId: "7", text: "x", priceCents: null, replyToMessageId: "123", dryRun: false,
    log: (line) => lines.push(line),
    request: async () => ({ status: 429, json: null, retryAfterMs: 0, errorText: "" }),
  });
  assert.equal(text.reason, "OnlyFans respondió 429");
  assert.match(lines[0] ?? "", /ppv rechazado status=429 code=0 mensaje=slow down/);
  assert.match(lines[1] ?? "", /texto rechazado status=429 code=- mensaje=-/);
});

test("un PPV cuyo POST se corta queda pendiente; el texto igual", async () => {
  const ppv = await deliverPpvPost({
    fanId: "7", text: "x", priceCents: 4000, mediaIds: ["501"], previewIds: [], dryRun: false,
    request: async () => { throw new Error("socket hang up"); },
  });
  assert.equal(ppv.reason, "Pendiente de confirmar");
  const text = await deliverTextReplyPost({
    fanId: "7", text: "x", priceCents: null, replyToMessageId: "123", dryRun: false,
    request: async () => { throw new Error("socket hang up"); },
  });
  assert.equal(text.reason, "Pendiente de confirmar");
});

test("safeText deja $ y € y recorta a 150", () => {
  assert.equal(safeText("Precio $40 o 20€ inválido"), "Precio $40 o 20€ inválido");
  const long = Array.from({ length: 80 }, () => "hola").join(" ");
  assert.equal(safeText(long).length, 150);
});

test("safeText mira @ = % : / en la palabra entera, antes de quitar signos", () => {
  assert.equal(safeText("Hola @brianfan"), "Hola …");
  assert.equal(safeText("clave =abc123 mal"), "clave … mal");
  assert.doesNotMatch(safeText("Hola @brianfan"), /brianfan/);
  assert.doesNotMatch(safeText("clave =abc123 mal"), /abc123/);
});

test("safeText sustituye desde 20 letras sin dígitos, no desde 24", () => {
  assert.equal(safeText("abcdefghijklmnopqrs"), "abcdefghijklmnopqrs");
  assert.equal(safeText("abcdefghijklmnopqrst"), "…");
  assert.equal(safeText("abcdefghijklmnopqrstuvwx"), "…");
  assert.doesNotMatch(safeText("abcdefghijklmnopqrstuvwx"), /abcdefghijklmnopqrstuvwx/);
});

test("el tope de 5 dígitos suma todos los de la palabra, también con separadores", () => {
  assert.equal(safeText("tarjeta 1234-5678-9012-3456"), "tarjeta …");
  assert.equal(safeText("tel 600.123.456"), "tel …");
  assert.doesNotMatch(safeText("tarjeta 1234-5678-9012-3456"), /1234/);
  assert.doesNotMatch(safeText("tel 600.123.456"), /600/);
  assert.equal(safeText("ok 1234 bien"), "ok 1234 bien");
});

test("el code del log solo es numérico o un guion", () => {
  assert.match(rejectLogLine(400, JSON.stringify({ error: { code: 0, message: "Wrong price" } })), /code=0 /);
  assert.match(rejectLogLine(400, JSON.stringify({ error: { code: "409", message: "Wrong price" } })), /code=409 /);
  const secret = "abcdefSECRETtoken123";
  const line = rejectLogLine(400, JSON.stringify({ error: { code: secret, message: "Wrong price" } }));
  assert.match(line, /code=- /);
  assert.doesNotMatch(line, /SECRET/);
  assert.doesNotMatch(line, /abcdef/);
});

test("«Consent not accepted» se traduce al texto para el chatter y el log conserva el original", () => {
  const raw = jsonError("Consent not accepted");
  assert.equal(
    CONSENT_REASON,
    "OnlyFans no deja enviar contenido de pago en esta cuenta hasta que la creadora acepte el consentimiento (Release forms) en OnlyFans.",
  );
  assert.equal(rejectReason(raw), CONSENT_REASON);
  assert.equal(isConsentReason(rejectReason(raw)), true);
  assert.equal(rejectReason(jsonError("consent not accepted.")), CONSENT_REASON);
  assert.equal(rejectLogLine(400, raw), "status=400 code=0 mensaje=Consent not accepted");
  assert.equal(isConsentReason(rejectReason(jsonError("Wrong price"))), false);
  assert.equal(isConsentReason(null), false);
});

test("1:1 con medios y texto: un 400 «Consent not accepted» devuelve el texto en español", async () => {
  const lines: string[] = [];
  const raw = jsonError("Consent not accepted");
  const ppv = await deliverPpvPost({
    fanId: "12345",
    text: "Desbloquea bb",
    priceCents: 5_900,
    mediaIds: ["4782319944"],
    previewIds: [],
    dryRun: false,
    request: async () => ({ status: 400, json: null, retryAfterMs: 0, errorText: raw }),
    log: (line) => lines.push(line),
  });
  assert.equal(ppv.messageId, null);
  assert.equal(ppv.reason, CONSENT_REASON);
  assert.match(lines[0] ?? "", /mensaje=Consent not accepted/);
  const text = await deliverTextReplyPost({
    fanId: "12345",
    text: "Hola",
    priceCents: null,
    dryRun: false,
    request: async () => ({ status: 400, json: null, retryAfterMs: 0, errorText: raw }),
    log: () => undefined,
  });
  assert.equal(text.reason, CONSENT_REASON);
});
