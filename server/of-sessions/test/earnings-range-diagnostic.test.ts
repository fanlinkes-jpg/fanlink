import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { earningsRangeAmountCents, explicitEarningsRange, readSignedEarnings } from "../sync/earnings-signed.ts";

test("el rango manual acepta hasta 90 días y rechaza uno más largo o invertido", () => {
  assert.equal(explicitEarningsRange({ start: "2026-11-01", end: "2026-11-30" }).ok, true);
  assert.equal(explicitEarningsRange({ start: "2026-09-01", end: "2026-11-29" }).ok, true);
  const long = explicitEarningsRange({ start: "2026-08-01", end: "2026-11-30" });
  assert.equal(long.ok, false);
  const inverted = explicitEarningsRange({ start: "2026-11-30", end: "2026-11-01" });
  assert.equal(inverted.ok, false);
});

test("readSignedEarnings usa el rango explícito y, si no viene, sigue con los últimos días", async () => {
  const seen: string[] = [];
  const get = async (path: string) => {
    seen.push(path);
    return { ok: true, status: 200, body: { chartAmount: [] }, reason: null, stop: false };
  };
  const manual = await readSignedEarnings({ get, now: new Date("2026-12-03T12:00:00Z"), range: { start: "2026-10-01", end: "2026-10-10" } });
  assert.deepEqual(manual.range, { start: "2026-10-01", end: "2026-10-10" });
  assert.match(seen[0] ?? "", /startDate=2026-10-01/);
  assert.match(seen[0] ?? "", /endDate=2026-10-10/);
  const automatic = await readSignedEarnings({ get, now: new Date("2026-12-03T12:00:00Z"), days: 7 });
  assert.equal(automatic.range.end, "2026-12-03");
  assert.notEqual(automatic.range.start, "2026-10-01");
});

test("el importe del rango usa las filas total y no suma el desglose", () => {
  assert.equal(earningsRangeAmountCents([
    { kind: "total", amountCents: 1500 },
    { kind: "tip", amountCents: 400 },
    { kind: "subscription", amountCents: 1100 },
  ], "ok"), 1500);
  assert.equal(earningsRangeAmountCents([
    { kind: "tip", amountCents: 400 },
    { kind: "subscription", amountCents: 1100 },
  ], "ok"), 1500);
  assert.equal(earningsRangeAmountCents([], "empty"), 0);
  assert.equal(earningsRangeAmountCents([{ kind: "total", amountCents: 900 }], "pending"), null);
});

test("el diagnóstico del rango corta sin permiso de ingresos de agencia y si la lectura firmada está apagada", () => {
  const runtime = readFileSync(new URL("../../../src/lib/of-sessions-runtime.server.ts", import.meta.url), "utf8");
  const start = runtime.indexOf("export async function diagnosticReadEarningsRange");
  const end = runtime.indexOf("export async function kickOfListsRead");
  const body = runtime.slice(start, end);
  assert.ok(start >= 0 && end > start);
  const permission = body.indexOf("if (!canSeeAgencyEarnings(access))");
  const flag = body.indexOf('if (process.env.FANLINK_EARNINGS_SIGNED === "false")');
  const fetchAt = body.indexOf("readSignedEarnings(");
  assert.ok(permission >= 0 && flag > permission && fetchAt > flag);
  assert.equal(body.includes("saveSignedEarnings("), false);
});

test("el botón «Leer este rango» solo se pinta con permiso de ingresos de agencia", () => {
  const ui = readFileSync(new URL("../../../src/features/dashboard-insights.tsx", import.meta.url), "utf8");
  assert.match(ui, /\{agency \? <EarningsRangeReadButton /);
  assert.match(ui, /"Leído"/);
  assert.match(ui, /formatCents\(result\.amountCents\)/);
});

test("el rango manual rechaza un día que no existe en el calendario", () => {
  assert.equal(explicitEarningsRange({ start: "2026-02-31", end: "2026-03-01" }).ok, false);
  assert.equal(explicitEarningsRange({ start: "2026-02-01", end: "2026-02-31" }).ok, false);
  assert.equal(explicitEarningsRange({ start: "2024-02-29", end: "2024-03-01" }).ok, true);
  assert.equal(explicitEarningsRange({ start: "2026-02-29", end: "2026-03-01" }).ok, false);
});
