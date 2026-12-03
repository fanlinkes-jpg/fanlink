import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTierPrices, planMass } from "./mass-plan.ts";
import type { SmartFan } from "./smart-lists.ts";

const now = new Date("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const fan = (key: string, spent: number | null, patch: Partial<SmartFan> = {}): SmartFan => ({
  fanKey: key, name: `Nom${key} Apellido`, handle: key, nickname: null, status: "active", spentCents: spent, subscribedAt: ago(300),
  renewAuto: true, expiresAt: null, lastFanMessageAt: ago(1), lastPurchaseAt: null, lastRenewalAt: null, ...patch,
});
const fans = [fan("w", 30_000, { lastFanMessageAt: ago(30) }), fan("t", 15_000), fan("l1", 2_000), fan("l2", 3_000), fan("f", 0), fan("x", null)];
const paid = [
  { fanKey: "w", priceCents: 5000 }, { fanKey: "w", priceCents: 7000 },
  { fanKey: "l1", priceCents: 1000 }, { fanKey: "l2", priceCents: 1500 },
  { fanKey: "zzz", priceCents: 9900 },
];
const options = { now };

test("el masivo general junta grupos sin repetir y da un precio sugerido por tramo con lo realmente pagado", () => {
  const plan = planMass({ mode: "general", fans, paid, groups: ["low", "whale", "recuperar"], options, body: "Hola {nombre}" });
  assert.deepEqual(plan.recipients.map((f) => f.fanKey), ["w", "l1", "l2"]);
  const whale = plan.tiers.find((t) => t.tier === "whale");
  assert.equal(whale?.suggestion?.cents, 6000);
  const low = plan.tiers.find((t) => t.tier === "low");
  assert.equal(low?.count, 2);
  assert.equal(low?.suggestion?.cents, 1300);
  assert.equal(plan.tiers.some((t) => t.tier === "top"), false);
  assert.equal(plan.samples[0]?.text, "Hola Nomw");
});

test("un tramo sin compras previas no inventa precio", () => {
  const plan = planMass({ mode: "general", fans, paid, groups: [], all: true, options, body: "x" });
  const free = plan.tiers.find((t) => t.tier === "freeloader");
  const none = plan.tiers.find((t) => t.tier === "sin-gasto");
  assert.equal(free?.suggestion, null);
  assert.equal(none?.suggestion, null);
  assert.equal(plan.tiers.find((t) => t.tier === "top")?.suggestion, null);
  assert.equal(plan.recipients.length, 6);
});

test("el apodo manda en la vista previa y sin nombre se avisa", () => {
  const plan = planMass({ mode: "general", fans: [fan("a", 100, { nickname: "Pepito Grillo" }), fan("b", 100, { name: null, handle: null })], paid: [], groups: [], all: true, options, body: "Hola {nombre}" });
  assert.equal(plan.samples[0]?.text, "Hola Pepito");
  assert.equal(plan.samples[1]?.text, "Hola {nombre}");
  assert.deepEqual(plan.samples[1]?.missing, ["nombre"]);
});

test("el masivo online solo toca a los conectados, con o sin grupo, y usa el gasto de OnlyFans si falta", () => {
  const online = [{ fanKey: "w" }, { fanKey: "f" }, { fanKey: "nuevo", spentCents: 6_000, name: "Nuevo" }];
  const all = planMass({ mode: "online", fans, paid, groups: [], options, online, body: "x" });
  assert.deepEqual(all.recipients.map((f) => f.fanKey).sort(), ["f", "nuevo", "w"]);
  assert.equal(all.onlineUnknown, 1);
  const whales = planMass({ mode: "online", fans, paid, groups: ["whale"], options, online, body: "x" });
  assert.deepEqual(whales.recipients.map((f) => f.fanKey), ["w"]);
  const spender = planMass({ mode: "online", fans, paid, groups: ["spender"], options, online, body: "x" });
  assert.deepEqual(spender.recipients.map((f) => f.fanKey), ["nuevo"]);
  assert.equal(planMass({ mode: "online", fans, paid, groups: [], options, online: [], body: "x" }).recipients.length, 0);
});

test("los precios por tramo son vacío o de 3 a 200 $", () => {
  assert.deepEqual(checkTierPrices({ whale: 6000, low: "", top: null }), { ok: true, prices: { whale: 6000, low: null, top: null } });
  assert.equal(checkTierPrices({ whale: 200 }).ok, false);
  assert.equal(checkTierPrices({ whale: 20_001 }).ok, false);
  assert.equal(checkTierPrices({ whale: 1050.5 }).ok, false);
  assert.equal(checkTierPrices({ rey: 1000 }).ok, false);
});

test("una lista de fans sirve de segmento en el masivo, con su propio precio por tramo y sin mezclar listas de otra creadora", () => {
  const lists = new Map([["l-a", { spendOverCents: 2_500 }]]);
  const plan = planMass({ mode: "general", fans, paid, groups: ["list:l-a", "list:de-otra-creadora"], options: { now, lists, paymentsSinceMs: null }, body: "Hola {nombre}" });
  assert.deepEqual(plan.recipients.map((f) => f.fanKey), ["w", "t", "l2"]);
  assert.equal(plan.tiers.find((t) => t.tier === "whale")?.suggestion?.cents, 6000);
});
