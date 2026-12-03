import assert from "node:assert/strict";
import { test } from "node:test";
import { agencyEarningsReady, agencyReport, changeRatio, chartCoversPeriod, creatorReport, readFailing, syncedKindGross } from "./creator-metrics.ts";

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
      // Un movimiento anterior al mes pasado no prueba que ese mes esté entero (regla E8): sin gráfico, no hay %.
      { occurredAt: "2026-09-15T15:00:00.000Z", grossCents: 100, netCents: null, kind: "tip" },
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
  assert.equal(report.previousGrossCents, null);
  assert.equal(report.previousNetCents, null);
  assert.equal(report.activeFans, 2);
  assert.equal(report.newFans, 1);
  assert.equal(report.expiredFans, 1);
  assert.equal(report.renewalRatio, 0.5);
  assert.equal(report.arpuCents, 500);
  assert.equal(changeRatio(report.grossCents, report.previousGrossCents), null);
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


test("D3: gráfico hasta su último día cubierto y movimientos posteriores, sin doble conteo", () => {
  const now = new Date("2026-11-29T10:00:00.000Z");
  const report = creatorReport({
    now,
    period: "month",
    earningsSynced: true,
    earningsSyncedAt: "2026-11-25T08:00:00.000Z",
    fansSynced: false,
    transactions: [{ occurredAt: "2026-11-28T12:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" }],
    earnings: [
      { day: "2026-11-10", kind: "tip", amountCents: 500 },
      { day: "2026-11-25", kind: "tip", amountCents: 300 },
    ],
    fans: [],
  });
  assert.equal(report.grossCents, 1800);
});

test("D4: earnings_synced_at de hoy no da por bueno un gráfico viejo; se usan los movimientos de hoy", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  assert.equal(
    chartCoversPeriod({
      now,
      period: "day",
      earnings: [{ day: "2026-11-20", kind: "tip", amountCents: 500 }],
      earningsSyncedAt: "2026-12-02T07:30:00.000Z",
    }),
    false,
  );
  const report = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    earningsSyncedAt: "2026-12-02T07:30:00.000Z",
    fansSynced: false,
    transactions: [{ occurredAt: "2026-12-02T07:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" }],
    earnings: [{ day: "2026-11-20", kind: "tip", amountCents: 500 }],
    fans: [],
  });
  assert.equal(report.grossCents, 1000);
});

test("D5: si el gráfico solo trae total, el desglose por tipo sale de los movimientos", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const onlyTotal = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    earningsSyncedAt: now.toISOString(),
    fansSynced: false,
    transactions: [{ occurredAt: "2026-12-02T07:00:00.000Z", grossCents: 900, netCents: 720, kind: "tip" }],
    earnings: [{ day: "2026-12-02", kind: "total", amountCents: 900 }],
    fans: [],
  });
  assert.equal(onlyTotal.grossCents, 900);
  assert.deepEqual(onlyTotal.byKind, [{ kind: "tip", grossCents: 900 }]);
  assert.equal(
    syncedKindGross({
      now,
      period: "day",
      kind: "tip",
      transactions: [{ occurredAt: "2026-12-02T07:00:00.000Z", grossCents: 900, netCents: 720, kind: "tip" }],
      earnings: [{ day: "2026-12-02", kind: "total", amountCents: 900 }],
      earningsSynced: true,
      earningsSyncedAt: now.toISOString(),
    }),
    900,
  );
  const parts = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    fansSynced: false,
    transactions: [],
    earnings: [
      { day: "2026-12-02", kind: "tip", amountCents: 600 },
      { day: "2026-12-02", kind: "subscription", amountCents: 300 },
      { day: "2026-12-02", kind: "total", amountCents: 900 },
    ],
    fans: [],
  });
  assert.deepEqual(parts.byKind, [{ kind: "tip", grossCents: 600 }, { kind: "subscription", grossCents: 300 }]);
  assert.equal(parts.grossCents, 900);
});

test("D7: una cuenta en error sin datos deja la cifra de la agencia marcada como parcial", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const report = agencyReport({
    now,
    period: "day",
    reads: [
      { earnings: [{ day: "2026-12-02", kind: "tip", amountCents: 700 }], earningsSyncedAt: now.toISOString(), lastStatus: "ok" },
      { earnings: [], transactions: [], earningsSyncedAt: null, lastStatus: "error" },
    ],
  });
  assert.equal(report.grossCents, 700);
  assert.equal(report.partial, true);
});

test("una espera por límite (429/firma) sin datos cuenta como fallo: la agencia queda «Parcial»; la pausa manual, no", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const ok = { earnings: [{ day: "2026-12-02", kind: "tip", amountCents: 700 }], earningsSyncedAt: now.toISOString(), lastStatus: "ok" };
  const waiting = agencyReport({ now, period: "day", reads: [ok, { earnings: [], transactions: [], lastStatus: "ok", paused: true, waiting: true }] });
  assert.equal(waiting.grossCents, 700);
  assert.equal(waiting.partial, true);
  assert.equal(readFailing({ paused: true, waiting: true }), true);
  const manual = agencyReport({ now, period: "day", reads: [ok, { earnings: [], transactions: [], lastStatus: "ok", paused: true }] });
  assert.equal(manual.grossCents, 700);
  assert.equal(manual.partial, false);
  assert.equal(readFailing({ archived: true, waiting: true }), false);
});

test("D9: si el mes anterior no está cubierto por completo, no se publica el %", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const zeros = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 3 + i)).toISOString().slice(0, 10),
    kind: "total",
    amountCents: 0,
  }));
  const report = creatorReport({
    now,
    period: "month",
    earningsSynced: true,
    earningsSyncedAt: now.toISOString(),
    fansSynced: false,
    transactions: [{ occurredAt: "2026-11-01T12:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" }],
    earnings: zeros,
    fans: [],
  });
  assert.equal(report.previousGrossCents, null);
  assert.equal(changeRatio(report.grossCents, report.previousGrossCents), null);
});

const txAt = (occurredAt: string, grossCents: number, kind = "tip") => ({ occurredAt, grossCents, netCents: null, kind });

test("E1: ceros hasta hoy guardados a las 00:05 y un movimiento de las 07:30 Madrid → el día suma ese movimiento", () => {
  const now = new Date("2026-12-02T07:00:00.000Z");
  const report = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    fansSynced: false,
    earnings: [
      { day: "2026-12-01", kind: "total", amountCents: 0, syncedAt: "2026-12-01T23:05:00.000Z" },
      { day: "2026-12-02", kind: "total", amountCents: 0, syncedAt: "2026-12-01T23:05:00.000Z" },
    ],
    transactions: [txAt("2026-12-02T06:30:00.000Z", 1000)],
    fans: [],
  });
  assert.equal(report.grossCents, 1000);
});

test("E2: gráfico de hoy guardado a las 09:00 Madrid (5 $) y movimientos: lo anterior no se repite, lo posterior se suma", () => {
  const now = new Date("2026-12-02T16:00:00.000Z");
  const report = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    fansSynced: false,
    earnings: [{ day: "2026-12-02", kind: "total", amountCents: 500, syncedAt: "2026-12-02T08:00:00.000Z" }],
    transactions: [txAt("2026-12-02T06:30:00.000Z", 500), txAt("2026-12-02T14:00:00.000Z", 1000)],
    fans: [],
  });
  assert.equal(report.grossCents, 1500);
});

test("E1/E2: sin hora de guardado el día del gráfico vale entero (compatibilidad)", () => {
  const now = new Date("2026-12-02T16:00:00.000Z");
  const report = creatorReport({
    now,
    period: "day",
    earningsSynced: true,
    fansSynced: false,
    earnings: [{ day: "2026-12-02", kind: "total", amountCents: 500 }],
    transactions: [txAt("2026-12-02T14:00:00.000Z", 1000)],
    fans: [],
  });
  assert.equal(report.grossCents, 500);
});

test("E1: en el mes, la agencia suma por creadora el gráfico hasta su hora y los movimientos posteriores", () => {
  const now = new Date("2026-12-02T16:00:00.000Z");
  const report = agencyReport({
    now,
    period: "month",
    reads: [{
      earnings: [
        { day: "2026-12-01", kind: "total", amountCents: 300, syncedAt: "2026-12-01T23:05:00.000Z" },
        { day: "2026-12-02", kind: "total", amountCents: 0, syncedAt: "2026-12-01T23:05:00.000Z" },
      ],
      transactions: [txAt("2026-12-02T10:00:00.000Z", 700)],
      lastStatus: "ok",
    }],
  });
  assert.equal(report.grossCents, 1000);
});

test("E5: el gráfico solo trae el total (9 $) y los tipos de los movimientos suman 3 $ → sin desglose por tipo", () => {
  const now = new Date("2026-12-02T10:00:00.000Z");
  const earnings = [{ day: "2026-12-02", kind: "total", amountCents: 900 }];
  const transactions = [txAt("2026-12-02T07:00:00.000Z", 300, "tip")];
  const report = creatorReport({ now, period: "day", earningsSynced: true, fansSynced: false, earnings, transactions, fans: [] });
  assert.equal(report.grossCents, 900);
  assert.deepEqual(report.byKind, []);
  assert.equal(syncedKindGross({ now, period: "day", kind: "tip", transactions, earnings, earningsSynced: true }), null);
  // Si cuadran, el desglose se muestra.
  const fits = creatorReport({ now, period: "day", earningsSynced: true, fansSynced: false, earnings: [{ day: "2026-12-02", kind: "total", amountCents: 300 }], transactions, fans: [] });
  assert.deepEqual(fits.byKind, [{ kind: "tip", grossCents: 300 }]);
});

test("E8: sin gráfico del mes anterior y con movimientos solo desde el 20 nov, no hay %", () => {
  const now = new Date("2026-12-02T10:00:00.000Z");
  const report = creatorReport({
    now,
    period: "month",
    earningsSynced: true,
    fansSynced: false,
    earnings: [{ day: "2026-12-01", kind: "total", amountCents: 2000 }],
    transactions: [txAt("2026-11-20T12:00:00.000Z", 1000)],
    fans: [],
  });
  assert.equal(report.previousGrossCents, null);
  assert.equal(changeRatio(report.grossCents, report.previousGrossCents), null);
  // Un movimiento anterior a noviembre no prueba que noviembre esté entero (pudo haber huecos): tampoco hay %.
  const full = creatorReport({
    now,
    period: "month",
    earningsSynced: true,
    fansSynced: false,
    earnings: [{ day: "2026-12-01", kind: "total", amountCents: 2000 }],
    transactions: [txAt("2026-11-20T12:00:00.000Z", 1000), txAt("2026-10-05T12:00:00.000Z", 50)],
    fans: [],
  });
  assert.equal(full.previousGrossCents, null);
  assert.equal(changeRatio(full.grossCents, full.previousGrossCents), null);
  // Con gráfico día a día de todo noviembre, sí hay %.
  const novDays = Array.from({ length: 30 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, kind: "total", amountCents: i === 19 ? 1000 : 0 }));
  const charted = creatorReport({
    now,
    period: "month",
    earningsSynced: true,
    fansSynced: false,
    earnings: [...novDays, { day: "2026-12-01", kind: "total", amountCents: 2000 }],
    transactions: [],
    fans: [],
  });
  assert.equal(charted.previousGrossCents, 1000);
});

test("E8: movimientos con un hueco en el mes anterior (y uno anterior a su inicio) no publican %", () => {
  const now = new Date("2026-12-02T10:00:00.000Z");
  const report = creatorReport({
    now,
    period: "month",
    earningsSynced: true,
    fansSynced: false,
    earnings: [],
    // Del 3 al 27 de noviembre no hay nada guardado: puede ser un hueco de lectura.
    transactions: [txAt("2026-10-20T12:00:00.000Z", 50), txAt("2026-11-02T12:00:00.000Z", 100), txAt("2026-11-28T12:00:00.000Z", 100), txAt("2026-12-01T12:00:00.000Z", 300)],
    fans: [],
  });
  assert.equal(report.grossCents, 300);
  assert.equal(report.previousGrossCents, null);
});

test("un movimiento con la misma hora que el guardado del gráfico no se suma dos veces; uno 1 ms después, sí", () => {
  const now = new Date("2026-12-02T18:00:00.000Z");
  const syncedAt = "2026-12-02T10:00:00.000Z";
  const earnings = [{ day: "2026-12-02", kind: "total", amountCents: 500, syncedAt }];
  const same = creatorReport({ now, period: "day", earningsSynced: true, fansSynced: false, earnings, transactions: [txAt(syncedAt, 200)], fans: [] });
  assert.equal(same.grossCents, 500);
  const after = creatorReport({ now, period: "day", earningsSynced: true, fansSynced: false, earnings, transactions: [txAt("2026-12-02T10:00:00.001Z", 200)], fans: [] });
  assert.equal(after.grossCents, 700);
});

test("sin hora de guardado, un movimiento justo a medianoche del día siguiente al gráfico sí se suma", () => {
  const now = new Date("2026-12-02T18:00:00.000Z");
  // Medianoche del 2 dic en Madrid = 23:00 UTC del 1 dic. El gráfico cubre el 1 dic entero.
  const report = creatorReport({
    now,
    period: "week",
    earningsSynced: true,
    fansSynced: false,
    earnings: [{ day: "2026-12-01", kind: "total", amountCents: 500 }],
    transactions: [txAt("2026-12-01T23:00:00.000Z", 200)],
    fans: [],
  });
  assert.equal(report.grossCents, 700);
});
