import assert from "node:assert/strict";
import { test } from "node:test";
import {
  audienceLabel,
  claimsLabel,
  formatPromoDate,
  formatPromoMoney,
  promoTypeLabel,
  revenueLabel,
  withinLast365Days,
} from "./profile-promotions.ts";

test("el tipo no inventa el porcentaje si OnlyFans no lo mandó", () => {
  assert.equal(promoTypeLabel({ kind: "discount", discountPercent: 50, subscribeDays: 31, price: 4.99 }), "Descuento — 50% en suscripción de 31 días");
  assert.equal(promoTypeLabel({ kind: "discount", discountPercent: null, subscribeDays: 30, price: 4.99 }), "Descuento — en suscripción de 30 días");
  assert.equal(promoTypeLabel({ kind: "free_trial", discountPercent: 100, subscribeDays: 7, price: 0 }), "Prueba gratis · 7 días");
  assert.equal(promoTypeLabel({ kind: "unknown", discountPercent: null, subscribeDays: null, price: null }), "Promoción");
});

test("reclamos e ingresos solo muestran cifras reales", () => {
  assert.equal(claimsLabel(3, 10), "3/10");
  assert.equal(claimsLabel(0, 0), "0/∞");
  assert.equal(claimsLabel(null, 5), "—/5");
  assert.equal(formatPromoMoney(74.95), "$74.95");
  assert.equal(formatPromoMoney(null), null);
  assert.equal(revenueLabel({ revenue: 74.95, fans: 2, canSee: true, loaded: true }), "$74.95 de 2 fans");
  assert.equal(revenueLabel({ revenue: 0, fans: 0, canSee: true, loaded: true }), "$0.00 de 0 fans");
  assert.equal(revenueLabel({ revenue: 10, fans: 1, canSee: true, loaded: true, partial: true }), "$10.00 de 1 fan (parcial)");
  assert.equal(revenueLabel({ revenue: 10, fans: 1, canSee: false, loaded: true }), "Sin permiso");
  assert.equal(revenueLabel({ revenue: null, fans: null, canSee: true, loaded: true }), "Sin datos");
  assert.equal(revenueLabel({ revenue: null, fans: null, canSee: true, loaded: false }), "Sin leer");
});

test("fechas en la zona Europe/Madrid y ventana de 365 días", () => {
  const stamp = formatPromoDate("2026-06-15T22:30:00Z");
  assert.match(stamp, /16\/0?6\/26/);
  assert.equal(formatPromoDate(null), "Sin datos");
  assert.equal(formatPromoDate("no-es-fecha"), "Sin datos");
  const now = new Date("2026-12-01T00:00:00+01:00");
  assert.equal(withinLast365Days("2026-01-15T00:00:00Z", now), true);
  assert.equal(withinLast365Days("2024-01-01T00:00:00Z", now), false);
  assert.equal(withinLast365Days(null, now), false);
});

test("etiquetas de destinatarios", () => {
  assert.equal(audienceLabel("new"), "nuevos");
  assert.equal(audienceLabel("expired"), "caducados");
  assert.equal(audienceLabel("all"), "caducados/nuevos");
  assert.equal(audienceLabel("unknown"), "");
});
