import assert from "node:assert/strict";
import { test } from "node:test";
import { redactRejectBody, rejectReason, REJECT_BODY_MAX } from "../send/reject-body.ts";
import { deliverPpvPost } from "../send/ppv-api.ts";
import { deliverTextReplyPost } from "../send/online-broadcast.ts";

const secret = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const body = JSON.stringify({
  error: { code: 0, message: "Wrong price" },
  sess: secret,
  headers: { cookie: `sess=${secret}; auth_id=42`, sign: "51:abc:def", "x-bc": secret },
  note: `token=${secret} Bearer abc.def-ghi`,
});

test("el cuerpo del rechazo se guarda sin cookies, tokens ni firmas y recortado", () => {
  const clean = redactRejectBody(body);
  assert.match(clean, /Wrong price/);
  assert.doesNotMatch(clean, new RegExp(secret));
  assert.doesNotMatch(clean, /51:abc:def/);
  assert.doesNotMatch(clean, /auth_id=42/);
  assert.doesNotMatch(clean, /abc\.def-ghi/);
  const plain = redactRejectBody(`<html>sess=${secret}; ${"x".repeat(3000)}</html>`);
  assert.doesNotMatch(plain, new RegExp(secret));
  assert.ok(plain.length <= REJECT_BODY_MAX + 1);
  assert.equal(redactRejectBody(undefined), "");
  assert.equal(rejectReason(body), "OnlyFans dice: Wrong price");
  assert.equal(rejectReason("<html>no</html>"), null);
  assert.equal(rejectReason(JSON.stringify({ error: { message: `sess=${secret}` } }))?.includes(secret), false);
});

test("PPV y texto rechazados anotan el cuerpo limpio y el motivo de OnlyFans", async () => {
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
  assert.match(lines[0] ?? "", /ppv rechazado status=400 cuerpo=.*Wrong price/);
  assert.match(lines[1] ?? "", /texto rechazado status=403 cuerpo=-/);
  assert.ok(lines.every((line) => !line.includes(secret)));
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
