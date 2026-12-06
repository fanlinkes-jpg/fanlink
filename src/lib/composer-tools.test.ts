import assert from "node:assert/strict";
import { test } from "node:test";
import { QUICK_EMOJIS, authorLabel, emojiRows, matchScripts, mentionToken, messagePriceCents, moneyLabel, paymentLabel, priceChartLayout, replyAuthorName, purchasedPpvSeries, slashQuery, vaultOfferFlagsAfterPrice, wrapSelection } from "./composer-tools.ts";

test("la cuadrícula rápida cabe en tres filas y el selector la incluye", () => {
  const rows = emojiRows(QUICK_EMOJIS, 12);
  assert.ok(rows.length >= 3 && rows.length <= 4);
  assert.equal(rows[0]?.[0], "🥰");
  assert.ok(QUICK_EMOJIS.includes("❤️"));
});

test("el atajo / busca guiones y no inventa uno si no hay", () => {
  assert.equal(slashQuery("hola"), null);
  assert.equal(slashQuery("hola /vip"), "vip");
  const hits = matchScripts([
    { id: "s1", title: "Saludo", keyword: "vip", steps: [{ text: "hola vip", price: 5 }] },
    { id: "s2", title: "Otro", keyword: "frio", steps: [{ text: "luego" }] },
  ], "vip");
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.text, "hola vip");
  assert.equal(hits[0]?.priceCents, 500);
  assert.deepEqual(matchScripts([], "vip"), []);
});

test("el formato, la mención y el precio no se inventan", () => {
  assert.equal(wrapSelection("hola", 0, 4, "*").value, "*hola*");
  assert.equal(mentionToken("@Ana"), "@Ana ");
  assert.equal(mentionToken(null), "@");
  assert.equal(paymentLabel({ fromFan: false, priceCents: 500, purchased: false }), "$5.00 no pagado");
  assert.equal(paymentLabel({ fromFan: false, priceCents: 500, purchased: true }), "$5.00 pagado");
  assert.equal(paymentLabel({ fromFan: false, priceCents: 500, purchased: null }), "$5.00 · Sin datos");
  assert.equal(paymentLabel({ fromFan: true, priceCents: 500, purchased: true }), null);
  assert.equal(authorLabel("Elena", false), "Elena");
  assert.equal(authorLabel("  operador local  ", false), "operador local");
  assert.equal(authorLabel(null, false), "Cuenta");
});

test("guardar precio no marca vista previa si hay varias piezas, solo si el chatter la dejó", () => {
  const unmarked = [{ id: "vault-a", free: true }, { id: "vault-b", free: true }];
  const flags = vaultOfferFlagsAfterPrice(unmarked, 999, null);
  assert.equal(flags.get("vault-a"), false);
  assert.equal(flags.get("vault-b"), false);
  const fromPaidClick = vaultOfferFlagsAfterPrice(unmarked, 999, "vault-b");
  assert.equal(fromPaidClick.get("vault-a"), false);
  assert.equal(fromPaidClick.get("vault-b"), false);
  const mixed = [{ id: "vault-a", free: true }, { id: "vault-b", free: false }];
  const kept = vaultOfferFlagsAfterPrice(mixed, 999, null);
  assert.equal(kept.get("vault-a"), true);
  assert.equal(kept.get("vault-b"), false);
  const paidKeepsPreview = vaultOfferFlagsAfterPrice(mixed, 999, "vault-b");
  assert.equal(paidKeepsPreview.get("vault-a"), true);
  assert.equal(paidKeepsPreview.get("vault-b"), false);
  const single = vaultOfferFlagsAfterPrice([{ id: "vault-a", free: true }], 999, null);
  assert.equal(single.get("vault-a"), false);
  const freeMsg = vaultOfferFlagsAfterPrice(unmarked, null, null);
  assert.equal(freeMsg.get("vault-a"), true);
  assert.equal(freeMsg.get("vault-b"), true);
});

test("el precio del mensaje es gratis o como mínimo 3 USD", () => {
  assert.deepEqual(messagePriceCents(""), { ok: true, cents: null });
  assert.deepEqual(messagePriceCents("Gratis"), { ok: true, cents: null });
  assert.deepEqual(messagePriceCents("$0"), { ok: true, cents: null });
  assert.deepEqual(messagePriceCents("2.99"), { ok: false });
  assert.deepEqual(messagePriceCents("1"), { ok: false });
  assert.deepEqual(messagePriceCents("abc"), { ok: false });
  assert.deepEqual(messagePriceCents("3"), { ok: true, cents: 300 });
  assert.deepEqual(messagePriceCents("5,50"), { ok: true, cents: 550 });
});

test("la gráfica solo pinta PPV comprados y no rellena huecos", () => {
  const empty = purchasedPpvSeries([
    { fromFan: false, purchased: false, priceCents: 9000, sentAt: "2026-11-02T00:00:00.000Z" },
    { fromFan: false, purchased: null, priceCents: 800, sentAt: "2026-11-02T00:00:00.000Z" },
    { fromFan: true, purchased: true, priceCents: 500, sentAt: "2026-11-01T00:00:00.000Z" },
  ]);
  assert.equal(empty.maxCents, null);
  assert.equal(empty.avgCents, null);
  assert.deepEqual(empty.points, []);
  assert.deepEqual(priceChartLayout(empty.points, 360, 128), []);

  const series = purchasedPpvSeries([
    { fromFan: false, purchased: true, priceCents: 1500, sentAt: "2026-11-03T00:00:00.000Z" },
    { fromFan: false, purchased: true, priceCents: 500, sentAt: "2026-11-01T00:00:00.000Z" },
    { fromFan: false, purchased: false, priceCents: 9000, sentAt: "2026-11-02T00:00:00.000Z" },
  ]);
  assert.equal(series.maxCents, 1500);
  assert.equal(series.avgCents, 1000);
  assert.deepEqual(series.points.map((point) => point.priceCents), [500, 1500]);
  const dots = priceChartLayout(series.points, 360, 128);
  assert.equal(dots[0]?.label, "$5");
  assert.equal(dots[1]?.label, "$15");
  assert.equal(dots[0]?.date, "01/11");
  assert.ok((dots[0]?.x ?? 0) < (dots[1]?.x ?? 0));
  assert.ok((dots[1]?.y ?? 0) < (dots[0]?.y ?? 0));
});

test("Alz2000 cuenta las cuatro compras aunque los PPV del hilo no estén abiertos", () => {
  const unopened = Array.from({ length: 12 }, (_, index) => ({
    fromFan: false,
    purchased: null,
    priceCents: 999,
    sentAt: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
  }));
  const buys = [
    { sentAt: "2026-05-19T12:00:00.000Z", priceCents: 2499 },
    { sentAt: "2026-07-01T12:00:00.000Z", priceCents: 3900 },
    { sentAt: "2026-10-11T08:00:00.000Z", priceCents: 1299 },
    { sentAt: "2026-10-11T18:00:00.000Z", priceCents: 2499 },
  ];
  const series = purchasedPpvSeries(unopened, [buys, buys]);
  assert.equal(series.maxCents, 3900);
  assert.equal(series.avgCents, 2549);
  assert.equal(series.points.length, 4);
  assert.equal(moneyLabel(series.maxCents), "$39.00");
  assert.equal(moneyLabel(series.avgCents), "$25.49");
});

test("el mensaje pagado y el aviso de la misma compra son una sola compra, con la fecha de la compra", () => {
  const series = purchasedPpvSeries(
    [{ fromFan: false, purchased: true, priceCents: 2499, sentAt: "2026-10-14T10:00:00.000Z" }],
    [[{ sentAt: "2026-10-16T14:00:00.000Z", priceCents: 2499 }]],
  );
  assert.deepEqual(series.points, [{ sentAt: "2026-10-16T14:00:00.000Z", priceCents: 2499 }]);
  const far = purchasedPpvSeries(
    [{ fromFan: false, purchased: true, priceCents: 2499, sentAt: "2026-05-01T10:00:00.000Z" }],
    [[{ sentAt: "2026-10-16T14:00:00.000Z", priceCents: 2499 }]],
  );
  assert.equal(far.points.length, 2);
});

test("al responder, el mensaje de fuera sin chatter se cita como «Cuenta», no «Tú»", () => {
  assert.equal(replyAuthorName({ fromFan: false, authorName: null }, "Ana"), "Cuenta");
  assert.equal(replyAuthorName({ fromFan: false, authorName: "   " }, "Ana"), "Cuenta");
  assert.equal(replyAuthorName({ fromFan: false, authorName: "Elena" }, "Ana"), "Elena");
  assert.equal(replyAuthorName({ fromFan: true, authorName: null }, "Ana"), "Ana");
});
