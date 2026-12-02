import assert from "node:assert/strict";
import { test } from "node:test";
import { agencyEarningsReady, agencyReport, changeRatio, chartCoversPeriod, creatorReport } from "./creator-metrics.ts";

const NOW = new Date("2026-11-05T18:00:00.000Z");

test("el informe usa transacciones reales y deja el neto vacío si no viene", () => {
  const report = creatorReport({
    now: NOW,
    period: "month",
    earningsSynced: true,
    fansSynced: true,
    transactions: [
      { occurredAt: "2026-11-03T15:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" },
      { occurredAt: "2026-10-20T15:00:00.000Z", grossCents: 500, netCents: null, kind: "subscription" },
    ],
    earnings: [],
    fans: [
      { status: "active", subscribedAt: "2026-11-02T00:00:00.000Z", renewAuto: true },
      { status: "active", subscribedAt: "2026-01-01T00:00:00.000Z", renewAuto: false },
      { status: "expired", subscribedAt: "2026-01-01T00:00:00.000Z", renewAuto: null },
    ],
  });
  assert.equal(report.grossCents, 1000);
  assert.equal(report.netCents, 800);
  assert.equal(report.previousGrossCents, 500);
  assert.equal(report.previousNetCents, null);
  assert.equal(report.activeFans, 2);
  assert.equal(report.newFans, 1);
  assert.equal(report.expiredFans, 1);
  assert.equal(report.renewalRatio, 0.5);
  assert.equal(report.arpuCents, 500);
  assert.equal(changeRatio(report.grossCents, report.previousGrossCents), 1);
});

test("sin sincronizar no inventa un cero", () => {
  const report = creatorReport({
    now: NOW,
    period: "day",
    earningsSynced: false,
    fansSynced: false,
    transactions: [],
    earnings: [],
    fans: [],
  });
  assert.equal(report.grossCents, null);
  assert.equal(report.netCents, null);
  assert.equal(report.activeFans, null);
  assert.equal(report.arpuCents, null);
  assert.equal(changeRatio(null, 0), null);
});


test("10 $ de movimiento más 7 $ de gráfico de otra cuenta dan 17 $", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const report = agencyReport({
    now,
    period: "day",
    reads: [
      {
        transactions: [{ occurredAt: "2026-12-02T10:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" }],
        earnings: [],
        earningsSyncedAt: now.toISOString(),
      },
      {
        transactions: [],
        earnings: [{ day: "2026-12-02", kind: "total", amountCents: 700 }],
        earningsSyncedAt: now.toISOString(),
      },
    ],
  });
  assert.equal(report.grossCents, 1700);
});

test("un gráfico viejo no cubre el periodo de hoy", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const earnings = [{ day: "2026-11-05", kind: "total", amountCents: 900 }];
  assert.equal(
    chartCoversPeriod({ now, period: "day", earnings, earningsSyncedAt: "2026-11-05T12:00:00.000Z" }),
    false,
  );
  const report = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    earningsSyncedAt: "2026-11-05T12:00:00.000Z",
    fansSynced: false,
    transactions: [],
    earnings,
    fans: [],
  });
  assert.equal(report.grossCents, null);
});

test("el gráfico que cubre el periodo manda sobre movimientos de la misma cuenta", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const report = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    earningsSyncedAt: now.toISOString(),
    fansSynced: false,
    transactions: [{ occurredAt: "2026-12-02T10:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" }],
    earnings: [{ day: "2026-12-02", kind: "total", amountCents: 700 }],
    fans: [],
  });
  assert.equal(report.grossCents, 700);
  assert.equal(report.netCents, null);
});

test("una creadora archivada o borrada sin datos no deja la agencia en Sin datos", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const reads = [
    {
      transactions: [],
      earnings: [{ day: "2026-12-02", kind: "total", amountCents: 0 }],
      earningsSyncedAt: now.toISOString(),
    },
    { transactions: [], earnings: [], earningsSyncedAt: null, archived: true },
  ];
  assert.equal(agencyEarningsReady(now, "day", reads), true);
  assert.equal(agencyReport({ now, period: "day", reads }).grossCents, 0);
});

test("una cuenta pausada o que siempre falla no deja la agencia en Sin datos", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const base = {
    transactions: [],
    earnings: [{ day: "2026-12-02", kind: "total", amountCents: 400 }],
    earningsSyncedAt: now.toISOString(),
  };
  const paused = { transactions: [], earnings: [], earningsSyncedAt: null, paused: true };
  const failing = { transactions: [], earnings: [], earningsSyncedAt: null, lastStatus: "error" };
  const expired = { transactions: [], earnings: [], earningsSyncedAt: null, unavailable: true };
  assert.equal(agencyEarningsReady(now, "day", [base, paused]), true);
  assert.equal(agencyEarningsReady(now, "day", [base, failing]), true);
  assert.equal(agencyEarningsReady(now, "day", [base, expired]), true);
  assert.equal(agencyReport({ now, period: "day", reads: [base, paused, failing] }).grossCents, 400);
  // Una cuenta activa sin datos sí bloquea.
  assert.equal(agencyEarningsReady(now, "day", [base, { transactions: [], earnings: [], earningsSyncedAt: null }]), false);
});
