import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMassMessagePost, massTestLaunchBlock, massTestMaxFans, postMassMessage } from "../send/mass-transport.ts";

test("el cuerpo gratis sin PPV usa la ruta de mensaje ya presente en el repo", () => {
  const built = buildMassMessagePost({ fanKey: "12345", text: "Hola baby", mediaIds: [], ppvVaultIds: [], priceCents: null });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.path, "/api2/v2/chats/12345/messages");
  assert.equal(built.body.price, 0);
  assert.deepEqual(built.body.mediaFiles, []);
  assert.equal(buildMassMessagePost({ fanKey: "u-no", text: "Hola", mediaIds: [], ppvVaultIds: [], priceCents: null }).ok, false);
  const paid = buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: [], ppvVaultIds: [], priceCents: 500 });
  assert.equal(paid.ok, false);
});

test("solo un HTTP 200 con id cuenta como enviado; 401 y 429 paran el lote", async () => {
  const ok = await postMassMessage({
    path: "/api2/v2/chats/1/messages",
    body: { text: "Hola", lockedText: false, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false },
    dryRun: false,
    request: async () => ({ status: 200, json: { id: 99 }, retryAfterMs: 0 }),
  });
  assert.deepEqual(ok, { delivered: true, messageId: "99", reason: null, stop: null, dryRun: false });

  const noId = await postMassMessage({
    path: "/x",
    body: { text: "Hola", lockedText: false, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false },
    dryRun: false,
    request: async () => ({ status: 200, json: {}, retryAfterMs: 0 }),
  });
  assert.equal(noId.delivered, false);
  assert.equal(noId.reason, "Pendiente de confirmar");

  const unauthorized = await postMassMessage({
    path: "/x",
    body: { text: "Hola", lockedText: false, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false },
    dryRun: false,
    request: async () => ({ status: 401, json: null, retryAfterMs: 0 }),
  });
  assert.equal(unauthorized.delivered, false);
  assert.equal(unauthorized.stop, "401");

  const limited = await postMassMessage({
    path: "/x",
    body: { text: "Hola", lockedText: false, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false },
    dryRun: false,
    request: async () => ({ status: 429, json: null, retryAfterMs: 1500 }),
  });
  assert.equal(limited.delivered, false);
  assert.equal(limited.stop, "429");

  const down = await postMassMessage({
    path: "/x",
    body: { text: "Hola", lockedText: false, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false },
    dryRun: false,
    request: async () => { throw new Error("red"); },
  });
  assert.equal(down.delivered, false);
  assert.equal(down.stop, "red");
});

test("la prueba real capa a 3 fans, rechaza Todos los fans y el PPV; 0 quita el tope", () => {
  assert.equal(massTestMaxFans(undefined), 3);
  assert.equal(massTestMaxFans(""), 3);
  assert.equal(massTestMaxFans("0"), null);
  assert.equal(massTestLaunchBlock({ audienceAll: true, recipients: 2, priced: false, hasPpv: false, maxFans: 3 })?.includes("Todos los fans"), true);
  assert.equal(massTestLaunchBlock({ audienceAll: false, recipients: 4, priced: false, hasPpv: false, maxFans: 3 })?.includes("4"), true);
  assert.equal(massTestLaunchBlock({ audienceAll: false, recipients: 2, priced: true, hasPpv: false, maxFans: 3 })?.includes("gratis"), true);
  assert.equal(massTestLaunchBlock({ audienceAll: false, recipients: 2, priced: false, hasPpv: false, maxFans: 3 }), null);
  assert.equal(massTestLaunchBlock({ audienceAll: true, recipients: 80, priced: true, hasPpv: true, maxFans: null }), null);
});
