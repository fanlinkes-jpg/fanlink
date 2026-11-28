import assert from "node:assert/strict";
import test from "node:test";
import { creatorReportOf, defaultReportPrefs, moveMetric, normalizeReportPrefs, REPORT_METRICS } from "./creator-report.ts";
import { CUT, NOW, QUERY, fixture } from "./dashboard-insights.test-fixture.ts";

test("las 35 métricas de Infloww, en su orden, con las mismas activadas por defecto", () => {
  assert.equal(REPORT_METRICS.length, 35);
  assert.equal(REPORT_METRICS[0]?.id, "totalSubs");
  assert.equal(REPORT_METRICS.at(-1)?.id, "ppvsSent");
  assert.equal(defaultReportPrefs().on.length, 21);
});

test("preferencias: limpia ids raros, conserva orden y añade métricas nuevas", () => {
  const prefs = normalizeReportPrefs({ order: ["tips", "x", "total", "tips"], on: ["total", "hack"] });
  assert.equal(prefs.order[0], "tips");
  assert.equal(prefs.order[1], "total");
  assert.equal(prefs.order.length, 35);
  assert.ok(prefs.on.includes("total"));
  assert.ok(!prefs.on.includes("tips"), "la desactivada se respeta");
  assert.deepEqual(normalizeReportPrefs("basura"), defaultReportPrefs());
  assert.deepEqual(moveMetric(["tips", "total", "posts"], 2, 0), ["posts", "tips", "total"]);
});

test("una fila por creadora y contribución que suma 100 %", () => {
  const data = fixture();
  const rows = creatorReportOf(data, QUERY, CUT, NOW);
  assert.equal(rows.length, data.creators.length);
  const contribution = rows.reduce((sum, row) => sum + (row.values.contribution ?? 0), 0);
  if (rows.some((row) => row.values.total)) assert.ok(Math.abs(contribution - 1) < 1e-9);
  for (const row of rows) {
    assert.equal(row.values.refunds, null);
    assert.equal(row.values.following, null);
  }
});
