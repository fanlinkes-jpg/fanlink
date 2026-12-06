import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMassMessagePost, MASS_UNSUPPORTED, massLaunchBlock, massTestMaxFans, postMassMessage } from "../send/mass-transport.ts";
import { CONSENT_REASON } from "../send/reject-body.ts";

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
  assert.deepEqual(ok, { delivered: true, messageId: "99", reason: null, stop: null, check: false, retryAfterMs: 0, dryRun: false, consent: false });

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

const SHAPE = { recipients: 2, messages: 1, unsend: false, tagged: 0, maxFans: 3 as number | null, alreadyUsed: 0 };

test("el tope numérico por defecto es 3 y 0/off lo quita", () => {
  assert.equal(massTestMaxFans(undefined), 3);
  assert.equal(massTestMaxFans(""), 3);
  assert.equal(massTestMaxFans("0"), null);
  assert.equal(massTestMaxFans("off"), null);
  assert.equal(massTestMaxFans("basura"), 3);
  assert.equal(massLaunchBlock({ ...SHAPE, recipients: 4 })?.includes("4"), true);
  assert.equal(massLaunchBlock(SHAPE), null);
});

test("sin tope (producción) salen 80 fans y ya no bloquean Todos los fans, PPV, medios ni «Parar si responde»", () => {
  const off = { ...SHAPE, maxFans: null };
  assert.equal(massLaunchBlock({ ...off, recipients: 80 }), null);
  assert.equal(massLaunchBlock({ ...off, recipients: 5000 }), null);
  // La forma del lanzamiento ya no lleva audiencia, precio, PPV, medios ni «parar si responde»: no pueden bloquear.
  assert.deepEqual(Object.keys(off).sort(), ["alreadyUsed", "maxFans", "messages", "recipients", "tagged", "unsend"]);
});

test("lo que el transporte no hace (varios mensajes, desenvío automático, etiquetas) sigue bloqueado con texto claro", () => {
  const off = { ...SHAPE, maxFans: null };
  assert.equal(massLaunchBlock({ ...off, messages: 2 }), MASS_UNSUPPORTED.messages);
  assert.equal(massLaunchBlock({ ...off, unsend: true }), MASS_UNSUPPORTED.unsend);
  assert.equal(massLaunchBlock({ ...off, tagged: 1 }), MASS_UNSUPPORTED.tags);
  assert.equal(massLaunchBlock({ ...off, recipients: 0 }), "No queda nadie por enviar.");
  for (const text of Object.values(MASS_UNSUPPORTED)) assert.match(text, /todavía/i);
});

test("el tope es por cuenta y suma todos los masivos", () => {
  assert.equal(massLaunchBlock({ ...SHAPE, recipients: 1, alreadyUsed: 2 }), null);
  assert.match(massLaunchBlock({ ...SHAPE, recipients: 2, alreadyUsed: 2 }) ?? "", /ya van 2/);
  assert.match(massLaunchBlock({ ...SHAPE, recipients: 1, alreadyUsed: 3 }) ?? "", /ya van 3/);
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

test("con precio y medios el cuerpo es el del 1:1: price en dólares, mediaFiles numéricos, previews y rf* vacíos", () => {
  const built = buildMassMessagePost({ fanKey: "12345", text: "  Hola   baby ", mediaIds: ["111", "222", "333"], ppvVaultIds: ["222", "333"], priceCents: 2_500 });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.path, "/api2/v2/chats/12345/messages");
  assert.deepEqual(built.body, {
    text: "Hola baby",
    lockedText: false,
    mediaFiles: [111, 222, 333],
    price: 25,
    previews: [111],
    rfTag: [],
    rfGuest: [],
    rfPartner: [],
    isForward: false,
  });
});

test("un PPV con todos los medios de pago sale sin vistas previas", () => {
  const built = buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: ["111", "222"], ppvVaultIds: ["111", "222"], priceCents: 1_000 });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(built.body.previews, []);
  assert.equal(built.body.price, 10);
});

test("medios gratis sin precio: price 0 y sin vistas previas (como el 1:1)", () => {
  const built = buildMassMessagePost({ fanKey: "12345", text: "Mira", mediaIds: ["111"], ppvVaultIds: [], priceCents: null });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.body.price, 0);
  assert.deepEqual(built.body.mediaFiles, [111]);
  assert.deepEqual(built.body.previews, []);
});

test("con precio pero sin ningún medio marcado de pago no se envía (saldría todo gratis)", () => {
  const none = buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: ["111"], ppvVaultIds: [], priceCents: 1_000 });
  assert.equal(none.ok, false);
  // Un PPV que no está entre los medios del mensaje no cuenta como medio de pago.
  const stray = buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: ["111"], ppvVaultIds: ["999"], priceCents: 1_000 });
  assert.equal(stray.ok, false);
});

test("precio por debajo del mínimo o medios no numéricos no se envían", () => {
  assert.equal(buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: ["111"], ppvVaultIds: ["111"], priceCents: 100 }).ok, false);
  assert.equal(buildMassMessagePost({ fanKey: "12345", text: "Hola", mediaIds: ["abc"], ppvVaultIds: [], priceCents: null }).ok, false);
});

const BODY = { text: "Hola", lockedText: false as const, mediaFiles: [], price: 0, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false as const };

test("«Consent not accepted» sale en español, marca consent y no filtra el cuerpo crudo", async () => {
  const logs: string[] = [];
  const raw = JSON.stringify({ error: { code: 0, message: "Consent not accepted" }, sess: "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0" });
  const result = await postMassMessage({
    path: "/x",
    body: BODY,
    dryRun: false,
    request: async () => ({ status: 400, json: null, retryAfterMs: 0, errorText: raw }),
    log: (line) => logs.push(line),
  });
  assert.equal(result.delivered, false);
  assert.equal(result.consent, true);
  assert.equal(result.reason, CONSENT_REASON);
  assert.equal(result.check, false);
  assert.equal(result.stop, null);
  assert.deepEqual(logs, ["[fanlink:masivo] rechazado status=400 code=0 mensaje=Consent not accepted"]);
});

test("otro rechazo 400 conserva el texto de OnlyFans y no marca consent; sin cuerpo, «No se envió»", async () => {
  const wrong = await postMassMessage({
    path: "/x",
    body: BODY,
    dryRun: false,
    request: async () => ({ status: 400, json: null, retryAfterMs: 0, errorText: JSON.stringify({ error: { code: 0, message: "Wrong price" } }) }),
    log: () => undefined,
  });
  assert.equal(wrong.reason, "OnlyFans dice: Wrong price");
  assert.equal(wrong.consent, false);
  const bare = await postMassMessage({ path: "/x", body: BODY, dryRun: false, request: async () => ({ status: 403, json: null, retryAfterMs: 0 }), log: () => undefined });
  assert.equal(bare.reason, "No se envió");
  assert.equal(bare.consent, false);
});

test("en seco no hace el POST aunque haya medios", async () => {
  let called = false;
  const dry = await postMassMessage({ path: "/x", body: BODY, dryRun: true, request: async () => { called = true; return { status: 200, json: { id: 1 }, retryAfterMs: 0 }; } });
  assert.equal(called, false);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.delivered, false);
});
