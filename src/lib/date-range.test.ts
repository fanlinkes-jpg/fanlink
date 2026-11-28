import assert from "node:assert/strict";
import test from "node:test";
import { monthGrid, pickDay, rangeShortcuts, shortcutFor, shortDayLabel } from "./date-range.ts";

const TODAY = "2026-11-28";

test("atajos como Infloww y OnlyFans", () => {
  const list = rangeShortcuts(TODAY);
  assert.deepEqual(list.slice(0, 5).map((item) => item.label), ["Últimos 7 días", "Últimos 30 días", "Últimos 90 días", "Últimos 365 días", "2026"]);
  assert.deepEqual(list.find((item) => item.id === "30"), { id: "30", label: "Últimos 30 días", from: "2026-10-29", to: TODAY });
  assert.equal(list[5]?.label, "Noviembre");
  assert.equal(list[5]?.to, TODAY, "el mes en curso no pasa de hoy");
  assert.deepEqual(list.find((item) => item.label === "Octubre"), { id: "m2026-10", label: "Octubre", from: "2026-10-01", to: "2026-10-31" });
  assert.equal(list.at(-1)?.label, "Diciembre 2025");
  assert.equal(shortcutFor("2026-10-29", TODAY, TODAY), "30");
  assert.equal(shortcutFor("2026-10-02", "2026-10-09", TODAY), "custom");
});

test("rejilla con lunes primero", () => {
  const weeks = monthGrid(2026, 10); // noviembre 2026: el 1 es domingo
  assert.deepEqual(weeks[0], [null, null, null, null, null, null, "2026-11-01"]);
  assert.equal(weeks.at(-1)?.[0], "2026-11-30");
  assert.equal(shortDayLabel("2026-10-29"), "29 oct 2026");
});

test("dos clics cierran el rango en orden", () => {
  const first = pickDay(null, "2026-11-10");
  assert.equal(first.range, null);
  assert.deepEqual(pickDay(first.pending, "2026-11-02").range, { from: "2026-11-02", to: "2026-11-10" });
});
