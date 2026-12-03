import assert from "node:assert/strict";
import test from "node:test";
import { creatorReportOf, defaultReportPrefs, groupedMetrics, moveMetric, normalizeReportPrefs, REPORT_METRICS } from "./creator-report.ts";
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

test("cabeceras cortas en una línea y grupos Ingresos, Fans y Chat", () => {
  assert.ok(REPORT_METRICS.every((metric) => metric.short.length > 0 && !metric.short.includes("\n")));
  const groups = groupedMetrics(defaultReportPrefs().on);
  assert.deepEqual(groups.map((group) => group.id), ["ingresos", "fans", "chat"]);
  assert.ok(groups[0]?.metrics.some((metric) => metric.id === "total"));
  assert.ok(groups[1]?.metrics.some((metric) => metric.id === "visitors"));
  assert.ok(groups[2]?.metrics.some((metric) => metric.id === "ppvsSent"));
});

test("si el periodo exacto no está, el informe usa la última cifra de OnlyFans (como el panel)", () => {
  const data = fixture();
  data.statValues = [
    { creatorId: "c-alba", key: "earn.net.total", startDay: "2026-10-30", endDay: "2026-11-28", value: 90_593, capturedAt: "2026-11-28T23:00:00Z", payload: null },
    { creatorId: "c-alba", key: "earn.net.subscribes", startDay: "2026-10-30", endDay: "2026-11-28", value: 37_573, capturedAt: "2026-11-28T23:00:00Z", payload: null },
    { creatorId: "c-alba", key: "visitors.total", startDay: "2026-10-30", endDay: "2026-11-28", value: 9257, capturedAt: "2026-11-28T23:00:00Z", payload: null },
  ];
  const row = creatorReportOf(data, QUERY, CUT, NOW).find((item) => item.creatorId === "c-alba")!;
  assert.equal(row.values.total, 90_593);
  assert.equal(row.values.totalSubs, 37_573);
  assert.equal(row.values.visitors, 9257);
});
