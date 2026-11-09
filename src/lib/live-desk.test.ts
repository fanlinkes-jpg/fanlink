import assert from "node:assert/strict";
import { test } from "node:test";
import { deskNotices, deskThreadFor, liveOffReason, pickLiveCreator, ppvAverageCents } from "./live-desk.ts";

const accounts = [
  { creatorId: "9ikis52", enabled: true, reason: null },
  { creatorId: "otra", enabled: false, reason: "Esta cuenta no tiene la vista en directo." },
];

test("la pantalla nativa sale de la cuenta del menú si tiene la vista", () => {
  assert.equal(pickLiveCreator(accounts, "all", null), "9ikis52");
  assert.equal(pickLiveCreator(accounts, "9ikis52", null), "9ikis52");
  assert.equal(pickLiveCreator(accounts, "otra", null), null);
  assert.equal(liveOffReason(accounts, "otra"), "Esta cuenta no tiene la vista en directo.");
  assert.equal(liveOffReason([], "all"), "Vista en directo desactivada");
  assert.equal(liveOffReason(accounts, "all"), null);
});

test("la capa sigue al chat abierto en OnlyFans", () => {
  const threads = [
    { creatorId: "9ikis52", threadKey: "77", fanKey: "77", fanName: "Leo" },
    { creatorId: "otra", threadKey: "77", fanKey: "77", fanName: "Otro" },
  ];
  assert.equal(deskThreadFor(threads, "9ikis52", "77")?.fanName, "Leo");
  assert.equal(deskThreadFor(threads, "9ikis52", null), null);
  assert.equal(deskThreadFor(threads, "9ikis52", "88"), null);
});

test("los avisos enseñan «Pendiente de confirmar» y solo los errores propios", () => {
  const thread = { creatorId: "9ikis52", threadKey: "77" };
  const pending = [
    { creatorId: "9ikis52", threadKey: "77", status: "pending" as const, errorReason: "Pendiente de confirmar", authorId: "bea" },
    { creatorId: "9ikis52", threadKey: "77", status: "error" as const, errorReason: "no enviado", authorId: "ana" },
    { creatorId: "9ikis52", threadKey: "77", status: "error" as const, errorReason: "no enviado", authorId: "bea" },
    { creatorId: "9ikis52", threadKey: "88", status: "pending" as const, errorReason: "Pendiente de confirmar", authorId: "ana" },
  ];
  assert.deepEqual(deskNotices(pending, thread, "ana"), [
    "1 envío pendiente de confirmar: mira el chat antes de repetirlo.",
    "1 envío tuyo no salió.",
  ]);
  assert.deepEqual(deskNotices(pending, null, "ana"), []);
});

test("PPV medio solo de lo comprado", () => {
  assert.equal(ppvAverageCents([
    { fromFan: false, purchased: true, priceCents: 1000 },
    { fromFan: false, purchased: true, priceCents: 2000 },
    { fromFan: false, purchased: false, priceCents: 9000 },
    { fromFan: true, purchased: null, priceCents: null },
  ]), 1500);
  assert.equal(ppvAverageCents([]), null);
});
