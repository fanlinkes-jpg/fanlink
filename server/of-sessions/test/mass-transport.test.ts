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
  assert.deepEqual(ok, { delivered: true, messageId: "99", reason: null, stop: null, check: false, retryAfterMs: 0, dryRun: false });

  const noId = await postMassMessage({
    path: "/x",
    body: { text: "Hola", lockedText: false, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false },
    dryRun: false,
    request: async () => ({ status: 200, json: {}, retryAfterMs: 0 }),
  });
  assert.equal(noId.delivered, false);
  assert.equal(noId.reason, "Pendiente de confirmar");
  assert.equal(noId.check, true);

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
  assert.equal(limited.retryAfterMs, 1500);

  const down = await postMassMessage({
    path: "/x",
    body: { text: "Hola", lockedText: false, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false },
    dryRun: false,
    request: async () => { throw new Error("red"); },
  });
  assert.equal(down.delivered, false);
  assert.equal(down.stop, "red");
  assert.equal(down.check, true);
});

const SHAPE = {
  audienceAll: false, recipients: 2, priced: false, hasPpv: false, hasMedia: false, messages: 1,
  unsend: false, stopOnReply: false, tagged: 0, maxFans: 3 as number | null, alreadyUsed: 0,
};

test("la prueba real capa a 3 fans y rechaza Todos los fans y el PPV", () => {
  assert.equal(massTestMaxFans(undefined), 3);
  assert.equal(massTestMaxFans(""), 3);
  assert.equal(massTestMaxFans("0"), null);
  assert.equal(massTestMaxFans("off"), null);
  assert.equal(massTestLaunchBlock({ ...SHAPE, audienceAll: true })?.includes("Todos los fans"), true);
  assert.equal(massTestLaunchBlock({ ...SHAPE, recipients: 4 })?.includes("4"), true);
  assert.equal(massTestLaunchBlock({ ...SHAPE, priced: true })?.includes("gratis"), true);
  assert.equal(massTestLaunchBlock(SHAPE), null);
});

test("MAX_FANS=0/off solo quita el tope numérico: Todos, PPV y lo demás siguen bloqueados", () => {
  const off = { ...SHAPE, maxFans: null };
  assert.equal(massTestLaunchBlock({ ...off, recipients: 80 }), null);
  assert.match(massTestLaunchBlock({ ...off, audienceAll: true }) ?? "", /Todos los fans/);
  assert.match(massTestLaunchBlock({ ...off, priced: true }) ?? "", /gratis/);
  assert.match(massTestLaunchBlock({ ...off, hasPpv: true }) ?? "", /PPV/);
  assert.match(massTestLaunchBlock({ ...off, hasMedia: true }) ?? "", /solo texto/);
  assert.match(massTestLaunchBlock({ ...off, messages: 2 }) ?? "", /un solo mensaje/);
  assert.match(massTestLaunchBlock({ ...off, unsend: true }) ?? "", /desenvío/);
  assert.match(massTestLaunchBlock({ ...off, stopOnReply: true }) ?? "", /Parar si responde/);
  assert.match(massTestLaunchBlock({ ...off, tagged: 1 }) ?? "", /etiquetar/);
});

test("el tope es por cuenta y suma todos los masivos", () => {
  assert.equal(massTestLaunchBlock({ ...SHAPE, recipients: 1, alreadyUsed: 2 }), null);
  assert.match(massTestLaunchBlock({ ...SHAPE, recipients: 2, alreadyUsed: 2 }) ?? "", /ya van 2/);
  assert.match(massTestLaunchBlock({ ...SHAPE, recipients: 1, alreadyUsed: 3 }) ?? "", /ya van 3/);
});

test("un medio gratis y otro de pago: el gratis sale como vista previa y el precio es el del fan", () => {
  const priced = buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: ["111", "222"], ppvVaultIds: ["222"], priceCents: 1_000 });
  assert.equal(priced.ok, true);
  if (!priced.ok) return;
  assert.equal(priced.body.price, 10);
  assert.deepEqual(priced.body.mediaFiles, [111, 222]);
  assert.deepEqual(priced.body.previews, [111]);
  // Un fan de un tipo sin precio no se envía a 0 $ (los medios de pago no se regalan).
  const unpriced = buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: ["111", "222"], ppvVaultIds: ["222"], priceCents: null });
  assert.equal(unpriced.ok, false);
  if (unpriced.ok) return;
  assert.match(unpriced.reason, /No se envía a 0/);
});
