import assert from "node:assert/strict";
import test from "node:test";
import { countriesOf, extractStats, periodOf, sanitizeStats, statsLogLine, statsPagesFromEnv } from "./stats-capture.ts";
import { exactMoneyFor, exactMoneyOf, ofStatsOf, summaryOf, type InsightData, type InsightStatValue } from "../../../src/lib/dashboard-insights.ts";

const NOW = new Date("2026-11-28T21:00:00Z");
// Forma de Estado de cuenta > Ganancias, con las cifras de la captura de FANLINK (Últimos 30 días, 29/10–28/11).
const EARNINGS_URL = "https://onlyfans.com/api2/v2/earnings/chart?startDate=2026-10-29%2000:00:00&endDate=2026-11-28%2023:59:59&withTotal=true&filter[total_amount]=total_amount";
const EARNINGS = {
  total: { total: 924.31, gross: 1155.51, chartAmount: [{ date: "2026-11-01T00:00:00+00:00", count: 10 }] },
  subscribes: { total: 395.71, gross: 494.64, chartAmount: [] },
  tips: { total: 31.2, gross: 39, chartAmount: [] },
  tips_chat: { total: 20, gross: 25, chartAmount: [] },
  chat_messages: { total: 497.4, gross: 621.75, chartAmount: [] },
  stream: { total: 0, gross: 0, chartAmount: [] },
  sessionToken: "no-debe-guardarse",
};

test("periodo de la pantalla y apagado por variable", () => {
  assert.deepEqual(periodOf(EARNINGS_URL, NOW), { startDay: "2026-10-29", endDay: "2026-11-28", byHint: null });
  assert.equal(statsPagesFromEnv("off").length, 0);
  assert.equal(statsPagesFromEnv(undefined).length, 0);
  assert.equal(statsPagesFromEnv("").length, 0);
  assert.equal(statsPagesFromEnv("on").length, 5);
  assert.deepEqual(statsPagesFromEnv("https://evil.com/x,https://onlyfans.com/my/statistics/reach"), ["https://onlyfans.com/my/statistics/reach"]);
});

test("Estado de cuenta: neto y bruto por tipo tal cual, sin secretos", () => {
  const rows = extractStats(EARNINGS_URL, EARNINGS, NOW);
  const get = (key: string) => rows.find((row) => row.key === key)?.value;
  assert.equal(get("earn.net.total"), 92431);
  assert.equal(get("earn.gross.total"), 115551);
  assert.equal(get("earn.net.subscribes"), 39571);
  assert.equal(get("earn.net.chat_messages"), 49740);
  assert.equal(get("earn.net.tips"), 3120);
  const raw = rows.find((row) => row.key.startsWith("raw:"));
  assert.ok(raw);
  assert.ok(!JSON.stringify(raw.payload).includes("no-debe-guardarse"));
  assert.ok(!statsLogLine("u1", EARNINGS_URL, EARNINGS, NOW).includes("sessionToken"));
  assert.deepEqual(sanitizeStats({ email: "a@b", ok: 1 }), { ok: 1 });
});

test("saldos, ranking y visitantes de perfil con países", () => {
  const balance = extractStats("https://onlyfans.com/api2/v2/payouts/balances", { currentBalance: 809.03, pendingBalance: 280.68 }, NOW);
  assert.equal(balance.find((row) => row.key === "balance.current")?.value, 80903);
  assert.equal(balance.find((row) => row.key === "balance.pending")?.value, 28068);
  const me = extractStats("https://onlyfans.com/api2/v2/users/me", { id: 1, performerTop: 13 }, NOW);
  assert.equal(me.find((row) => row.key === "of_ranking")?.value, 13);
  const visitors = extractStats(
    "https://onlyfans.com/api2/v2/users/me/profile/stats/visitors?startDate=2026-10-29&endDate=2026-11-28",
    { guests: 4665, users: 4592, total: 9257, duration: { guestsTime: 42540, usersTime: 48360, totalTime: 90900 }, countries: [{ name: "Spain", guests: 1021, users: 1418, total: 2439 }, { name: "Germany", guests: 1024, users: 798, total: 1822 }] },
    NOW,
  );
  const v = (key: string) => visitors.find((row) => row.key === key)?.value;
  assert.equal(v("visitors.guest"), 4665);
  assert.equal(v("visitors.user"), 4592);
  assert.equal(v("visitors.total"), 9257);
  assert.equal(v("visitors.duration.total"), 90900);
  assert.deepEqual(countriesOf({ list: [{ country: "France", guests: 1439, users: 9 }] }), [{ country: "France", guest: 1439, user: 9, total: 1448 }]);
});

function dataWith(stats: InsightStatValue[]): InsightData {
  return {
    creators: [{ id: "u1", name: "Allison", tag: null }, { id: "j1", name: "Jose", tag: null }] as InsightData["creators"],
    transactions: [], earnings: [], fans: [], fansSyncedCreatorIds: [], earningsSyncedCreatorIds: ["u1", "j1"],
    messages: [], attributions: [], staff: [], snapshots: [], statValues: stats,
  };
}

const stat = (creatorId: string, key: string, value: number, startDay = "2026-10-29", endDay = "2026-11-28"): InsightStatValue =>
  ({ creatorId, key, startDay, endDay, value, capturedAt: "2026-11-28T20:00:00.000Z" });

test("el Dashboard enseña lo que dice OnlyFans para el rango exacto (sin sumar subtipos dos veces)", () => {
  const stats = [
    ...extractStats(EARNINGS_URL, EARNINGS, NOW).filter((row) => row.value != null && !row.key.startsWith("num:")).map((row) => stat("u1", row.key, row.value!)),
    stat("j1", "earn.net.total", 10000), stat("j1", "earn.net.subscribes", 10000),
  ];
  const data = dataWith(stats);
  const one = exactMoneyFor(data, "u1", "2026-10-29", "2026-11-28", "net");
  assert.equal(one?.total, 92431);
  assert.equal(one?.byChannel.tips, 3120);
  assert.equal(one?.byChannel.subs, 39571);
  assert.equal(one?.byChannel.messages, 49740);
  assert.equal(exactMoneyOf(data, "2026-10-29", "2026-11-28", "net")?.total, 102431);
  assert.equal(exactMoneyOf(data, "2026-10-30", "2026-11-28", "net"), null);
  const query = { from: "2026-10-29", to: "2026-11-28", basis: "net" as const, granularity: "day" as const };
  const summary = summaryOf(data, query, new Date("2026-11-28T15:00:00Z"), NOW);
  assert.equal(summary.kpis.total.value, 102431);
  assert.equal(summary.kpis.subs.value, 49571);
  assert.equal(summary.exactFromOnlyFans, true);
  const gross = summaryOf(data, { ...query, basis: "gross" }, new Date("2026-11-28T15:00:00Z"), NOW);
  assert.equal(gross.exactFromOnlyFans, false, "Jose no tiene bruto: no se mezcla");
  const rows = ofStatsOf(data, query);
  assert.equal(rows[0]?.period?.exact, true);
  assert.equal(rows[0]?.gross?.total, 115551);
  const other = ofStatsOf(data, { ...query, from: "2026-11-01" });
  assert.deepEqual(other[0]?.period, { startDay: "2026-10-29", endDay: "2026-11-28", exact: false });
});
