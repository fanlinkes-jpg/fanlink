import assert from "node:assert/strict";
import { test } from "node:test";
import {
  forgetSpendAsks,
  planCreatorSpendAsk,
  planSpendAsk,
  rememberSpendAsks,
  resetSpendAsksOnCreatorChange,
  spendAskKey,
  SPEND_ASK_COOLDOWN_MS,
} from "./spend-ask.ts";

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

test("M2b: el plazo de 30 s va por creadora:fan, no solo por id", () => {
  assert.equal(spendAskKey("c1", "4"), "c1:4");
  const asked = new Map<string, number>();
  rememberSpendAsks(asked, "c1", ["4"], 1_000);
  assert.equal(asked.get("4"), undefined);
  assert.equal(asked.get("c1:4"), 1_000);
  const same = planCreatorSpendAsk("c1", ["4", "5"], asked, 1_000 + 10_000);
  assert.deepEqual(same.ask, ["5"]);
  assert.equal(same.waitMs, SPEND_ASK_COOLDOWN_MS - 10_000);
  // La misma fan en otra creadora no hereda la espera.
  const other = planCreatorSpendAsk("c2", ["4"], asked, 1_000 + 10_000);
  assert.deepEqual(other.ask, ["4"]);
  assert.equal(other.waitMs, null);
  forgetSpendAsks(asked, "c1", ["4"]);
  assert.equal(asked.has("c1:4"), false);
  const after = planCreatorSpendAsk("c1", ["4"], asked, 1_000 + 10_000);
  assert.deepEqual(after.ask, ["4"]);
});

test("M2b: al cambiar de creadora se olvida el plazo; no se toca si es la misma", () => {
  const asked = new Map<string, number>();
  rememberSpendAsks(asked, "c1", ["4"], 1_000);
  resetSpendAsksOnCreatorChange(asked, "c1", "c1");
  assert.equal(asked.get("c1:4"), 1_000);
  resetSpendAsksOnCreatorChange(asked, "c1", "c2");
  assert.equal(asked.size, 0);
});
