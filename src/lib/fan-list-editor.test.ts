import assert from "node:assert/strict";
import test from "node:test";
import { addableKinds, criteriaFromRows, newRow, rowsFromCriteria } from "./fan-list-editor.ts";
import { parseCriteria } from "./fan-lists.ts";

test("criterios -> filas -> criterios: los importes se editan en dólares y se guardan en céntimos", () => {
  const criteria = { spendOverCents: 30_000, spendUpToCents: 50_000, status: "active" as const, sinceBuyMinDays: 14 };
  const rows = rowsFromCriteria(criteria);
  assert.deepEqual(rows.map((row) => row.kind), ["spend", "sinceBuy", "status"]);
  assert.equal(rows[0]!.a, "300");
  assert.equal(rows[0]!.b, "500");
  assert.deepEqual(criteriaFromRows(rows), criteria);
});

test("las listas de OnlyFans y el filtro de caducidad próxima pasan por el editor", () => {
  const rows = rowsFromCriteria({ ofList: "rebill_off", renewalDays: 7 });
  assert.deepEqual(rows.map((row) => row.kind).sort(), ["expiring", "ofList"]);
  assert.deepEqual(criteriaFromRows(rows), { ofList: "rebill_off", renewalDays: 7 });
});

test("cada filtro se añade una vez y lo escrito con coma decimal vale; lo que no es número lo rechaza el servidor", () => {
  const rows = [{ ...newRow("spend"), a: "12,5" }];
  assert.equal(criteriaFromRows(rows).spendOverCents, 1250);
  assert.ok(!addableKinds(rows).includes("spend"));
  assert.ok(addableKinds([]).includes("spend"));
  const bad = criteriaFromRows([{ ...newRow("paid"), a: "abc" }]);
  assert.throws(() => parseCriteria(bad));
});
