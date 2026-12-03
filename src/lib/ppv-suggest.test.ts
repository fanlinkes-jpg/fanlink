import assert from "node:assert/strict";
import { test } from "node:test";
import { dollars, suggestForFan, suggestForGroup, suggestWithFallback, type PaidPpv } from "./ppv-suggest.ts";

const paid: PaidPpv[] = [
  { fanKey: "a", priceCents: 1000 },
  { fanKey: "a", priceCents: 2000 },
  { fanKey: "b", priceCents: 1999 },
  { fanKey: "c", priceCents: 9_000_000 },
  { fanKey: "d", priceCents: 0 },
  { fanKey: "e", priceCents: 100 },
];

test("el sugerido del grupo es la mediana de lo pagado por sus fans, al dólar", () => {
  const s = suggestForGroup(paid, new Set(["a", "b"]));
  assert.equal(s?.cents, 2000);
  assert.equal(s?.sample, 3);
  assert.equal(s?.buyers, 2);
  assert.equal(s?.minCents, 1000);
  assert.equal(s?.maxCents, 2000);
});

test("sin compras del grupo es null (Sin datos) y no se mezclan otros fans", () => {
  assert.equal(suggestForGroup(paid, new Set(["zzz"])), null);
  assert.equal(suggestForGroup(paid, new Set(["d"])), null);
  assert.equal(suggestForGroup([], null), null);
});

test("el sugerido nunca sale de 3 a 200 $", () => {
  assert.equal(suggestForGroup(paid, new Set(["c"]))?.cents, 20_000);
  assert.equal(suggestForGroup(paid, new Set(["e"]))?.cents, 300);
});

test("por fan: media y máximo reales pagados", () => {
  const s = suggestForFan(paid, "a");
  assert.equal(s?.meanCents, 1500);
  assert.equal(s?.maxCents, 2000);
  assert.equal(s?.cents, 1500);
  assert.equal(suggestForFan(paid, "nadie"), null);
  assert.equal(dollars(1999), "$19.99");
  assert.equal(dollars(2000), "$20");
});

test("sugerencia con respaldo: fan, luego su segmento, luego la creadora, luego nada", () => {
  const paid: PaidPpv[] = [
    { fanKey: "a", priceCents: 1000 },
    { fanKey: "b", priceCents: 3000 },
    { fanKey: "c", priceCents: 5000 },
  ];
  const own = suggestWithFallback(paid, "a", new Set(["a", "b"]));
  assert.equal(own.origin, "fan");
  assert.equal(own.suggestion?.cents, 1000);
  const seg = suggestWithFallback(paid, "z", new Set(["z", "b", "c"]));
  assert.equal(seg.origin, "segmento");
  assert.equal(seg.suggestion?.cents, 4000);
  const creator = suggestWithFallback(paid, "z", new Set(["z", "y"]));
  assert.equal(creator.origin, "creadora");
  assert.equal(creator.suggestion?.cents, 3000);
  assert.equal(suggestWithFallback(paid, "z", null).origin, "creadora");
  assert.deepEqual(suggestWithFallback([], "z", new Set(["z"])), { suggestion: null, origin: null });
});
