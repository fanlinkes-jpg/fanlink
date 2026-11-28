import assert from "node:assert/strict";
import { test } from "node:test";
import { audienceOf, countGroups, fansInGroup, inactiveState, priceTierOf, recoverState, renewalRiskState, type SmartFan } from "./smart-lists.ts";

const now = new Date("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

function fan(key: string, patch: Partial<SmartFan> = {}): SmartFan {
  return {
    fanKey: key, name: key, handle: null, nickname: null, status: "active", spentCents: 0, subscribedAt: ago(200),
    renewAuto: true, expiresAt: null, lastFanMessageAt: null, lastPurchaseAt: null, lastRenewalAt: null, ...patch,
  };
}

test("A recuperar: solo Whale y Top con N días sin escribir ni comprar; sin historial es Sin datos", () => {
  const fans = [
    fan("whale-viejo", { spentCents: 30_000, lastFanMessageAt: ago(20), lastPurchaseAt: ago(30) }),
    fan("whale-reciente", { spentCents: 30_000, lastFanMessageAt: ago(3) }),
    fan("whale-compro", { spentCents: 30_000, lastFanMessageAt: ago(40), lastPurchaseAt: ago(2) }),
    fan("top-viejo", { spentCents: 15_000, lastPurchaseAt: ago(14) }),
    fan("spender", { spentCents: 8_000, lastPurchaseAt: ago(90) }),
    fan("whale-sin-historial", { spentCents: 25_000 }),
    fan("sin-gasto", { spentCents: null, lastPurchaseAt: ago(90) }),
  ];
  const result = fansInGroup(fans, "recuperar", { now });
  assert.deepEqual(result.fans.map((f) => f.fanKey), ["whale-viejo", "top-viejo"]);
  assert.equal(result.sinDatos, 2);
  assert.equal(fansInGroup(fans, "recuperar", { now, recoverDays: 20 }).fans.length, 1);
  assert.equal(recoverState(fans[1]!, { now }), "no");
});

test("la renovación no cuenta para A recuperar pero sí para Inactivos", () => {
  const f = fan("f", { spentCents: 30_000, lastFanMessageAt: ago(100), lastRenewalAt: ago(5) });
  assert.equal(recoverState(f, { now }), "si");
  assert.equal(inactiveState(f, { now }), "no");
});

test("Inactivos: 60 días o más sin mensajes, compras ni renovaciones", () => {
  const fans = [
    fan("a", { lastFanMessageAt: ago(61) }),
    fan("b", { lastFanMessageAt: ago(59) }),
    fan("c", { lastPurchaseAt: ago(200), lastRenewalAt: ago(10) }),
    fan("d", {}),
    fan("e", { lastFanMessageAt: ago(60), status: "expired" }),
  ];
  assert.deepEqual(fansInGroup(fans, "inactivos", { now }).fans.map((f) => f.fanKey), ["a", "e"]);
  assert.equal(fansInGroup(fans, "inactivos", { now }).sinDatos, 1);
  assert.deepEqual(fansInGroup(fans, "inactivos", { now, onlyActive: true }).fans.map((f) => f.fanKey), ["a"]);
});

test("Renovación en riesgo solo si OnlyFans da el dato", () => {
  assert.equal(renewalRiskState(fan("a", { renewAuto: false }), { now }), "si");
  assert.equal(renewalRiskState(fan("b", { renewAuto: null, expiresAt: ago(-3) }), { now }), "si");
  assert.equal(renewalRiskState(fan("c", { renewAuto: true, expiresAt: ago(-3) }), { now }), "no");
  assert.equal(renewalRiskState(fan("d", { renewAuto: true, expiresAt: ago(-30) }), { now }), "no");
  assert.equal(renewalRiskState(fan("e", { renewAuto: null, expiresAt: null }), { now }), "sin-datos");
  assert.equal(renewalRiskState(fan("f", { status: "expired", renewAuto: false }), { now }), "no");
});

test("los segmentos de gasto y New siguen los cortes acordados y la audiencia no repite fans", () => {
  const fans = [
    fan("free", { spentCents: 0 }),
    fan("low", { spentCents: 5_000, subscribedAt: ago(5) }),
    fan("spender", { spentCents: 5_100 }),
    fan("top", { spentCents: 20_000 }),
    fan("whale", { spentCents: 20_001 }),
    fan("nodata", { spentCents: null }),
  ];
  const counts = countGroups(fans, { now });
  assert.equal(counts.freeloader.count, 1);
  assert.equal(counts.low.count, 1);
  assert.equal(counts.spender.count, 1);
  assert.equal(counts.top.count, 1);
  assert.equal(counts.whale.count, 1);
  assert.equal(counts.new.count, 1);
  assert.equal(counts.low.sinDatos, 1);
  const audience = audienceOf(fans, ["low", "new", "whale"], { now });
  assert.deepEqual(audience.map((f) => f.fanKey), ["low", "whale"]);
  assert.equal(new Set(audience.map((f) => f.fanKey)).size, audience.length);
  assert.equal(priceTierOf(fans[5]!), "sin-gasto");
  assert.equal(priceTierOf(fans[4]!), "whale");
});
