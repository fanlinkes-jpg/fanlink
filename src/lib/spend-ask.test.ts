import assert from "node:assert/strict";
import { test } from "node:test";
import { planSpendAsk, SPEND_ASK_COOLDOWN_MS } from "./spend-ask.ts";

test("un fan pedido hace poco sin respuesta no se repite hasta cumplir el plazo", () => {
  const asked = new Map([["4", 1_000]]);
  const soon = planSpendAsk(["4", "5"], asked, 1_000 + 19_250);
  assert.deepEqual(soon.ask, ["4", "5"].slice(1));
  assert.equal(soon.waitMs, SPEND_ASK_COOLDOWN_MS - 19_250);
  const later = planSpendAsk(["4", "5"], asked, 1_000 + SPEND_ASK_COOLDOWN_MS);
  assert.deepEqual(later.ask, ["4", "5"]);
  assert.equal(later.waitMs, null);
});

test("si todos están en espera no se pide nada y se dice cuánto falta", () => {
  const asked = new Map([["4", 0], ["6", 10_000]]);
  const plan = planSpendAsk(["4", "6"], asked, 5_000);
  assert.deepEqual(plan.ask, []);
  assert.equal(plan.waitMs, SPEND_ASK_COOLDOWN_MS - 5_000);
});
