import assert from "node:assert/strict";
import { test } from "node:test";
import { SUPERVISOR_STOPPED_LABEL } from "../sessions/browser-supervisor.ts";
import { dashboardAlerts, dashboardViewFor, type DashboardCreatorRead } from "./dashboard.ts";

test("el chatter ve los fans activos y ninguna cifra en euros", () => {
  const now = new Date("2026-11-06T12:00:00.000Z");
  const reads = [
    {
      ...read("c-alba", "Ana", 50_000, false, "ok"),
      earningsSyncedAt: "2026-11-06T12:00:00.000Z",
      earnings: [{ day: "2026-11-05", kind: "total", amountCents: 80_000 }],
      fans: [
        fan("Ana", 50_000, false),
        fan("Luis", 100, true),
      ],
      transactions: [{ occurredAt: "2026-11-05T10:00:00.000Z", grossCents: 80_000, netCents: 70_000, kind: "tip" }],
    },
    {
      ...read("c-nora", "Ballena", 90_000, false, "ok"),
      earningsSyncedAt: "2026-11-06T12:00:00.000Z",
      earnings: [{ day: "2026-11-05", kind: "total", amountCents: 900_000 }],
      transactions: [{ occurredAt: "2026-11-05T10:00:00.000Z", grossCents: 900_000, netCents: 800_000, kind: "tip" }],
    },
  ];
  const accounts = [
    { id: "acc-alba", creatorId: "c-alba", label: "Alba", status: "active", connection: "live" },
    { id: "acc-nora", creatorId: "c-nora", label: "Nora", status: "active", connection: "live" },
  ];
  const chatter = dashboardViewFor({
    access: { role: "member", creatorIds: ["c-alba"] },
    accounts,
    reads,
    pauses: [],
    now,
  });
  assert.equal(chatter.activeFans, 2);
  assert.equal(chatter.dayGrossCents, null);
  assert.equal(chatter.monthGrossCents, null);
  assert.equal(chatter.alerts.some((alert) => alert.kind === "whale" || alert.kind === "drop"), false);
  assert.equal(JSON.stringify(chatter).includes("80000"), false);
  assert.equal(JSON.stringify(chatter).includes("900000"), false);
  const owner = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts,
    reads,
    pauses: [],
    now,
  });
  assert.equal(owner.activeFans, 3);
  assert.equal(owner.monthGrossCents, 980_000);
});

test("las alertas salen de sesión, sincronización, ballenas y caída", () => {
  const alerts = dashboardAlerts({
    sessions: [{ name: "Alba", status: "expired", connection: "login_required" }],
    syncs: [{ name: "Alba", status: "error", reason: "OnlyFans pide iniciar sesión: pulsa Reconectar" }],
    whalesAtRisk: ["Fan Uno"],
    drops: [{ name: "Alba" }],
  });
  assert.equal(alerts.length, 4);
  assert.equal(dashboardAlerts({ sessions: [], syncs: [], whalesAtRisk: [], drops: [] }).length, 0);
});

test("listDashboardView no incluye una cuenta ajena", () => {
  const reads = [
    read("c-alba", "Ana", 1_500, true, "error"),
    read("c-nora", "Ballena", 50_000, false, "ok"),
  ];
  const accounts = [
    { id: "acc-alba", creatorId: "c-alba", label: "Alba", status: "active", connection: "live" },
    { id: "acc-nora", creatorId: "c-nora", label: "Nora", status: "expired", connection: "login_required" },
  ];
  const chatter = dashboardViewFor({
    access: { role: "member", creatorIds: ["c-alba"] },
    accounts,
    reads,
    pauses: [{ accountId: "acc-nora", reason: "pausa ajena" }],
    now: new Date("2026-11-06T12:00:00.000Z"),
  });
  assert.equal(chatter.role, "member");
  assert.equal(chatter.dayGrossCents, null);
  assert.equal(chatter.monthGrossCents, null);
  assert.equal(chatter.activeFans, 1);
  assert.equal(chatter.alerts.some((alert) => alert.text.includes("Nora") || alert.text.includes("Ballena") || alert.text.includes("pausa ajena")), false);
  assert.equal(chatter.alerts.some((alert) => alert.text.includes("Alba")), true);
  const owner = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts,
    reads,
    pauses: [{ accountId: "acc-nora", reason: "pausa ajena" }],
    now: new Date("2026-11-06T12:00:00.000Z"),
  });
  assert.equal(owner.alerts.some((alert) => alert.text.includes("Nora")), true);
  assert.equal(owner.alerts.some((alert) => alert.text.includes("Ballena")), true);
  assert.equal(owner.activeFans, 2);
});

function fan(name: string, spentCents: number, renewAuto: boolean): DashboardCreatorRead["fans"][number] {
  return {
    fanKey: name,
    handle: null,
    displayName: name,
    spentCents,
    renewAuto,
    status: "active",
    subscribedAt: null,
  };
}

function read(creatorId: string, name: string, spentCents: number, renewAuto: boolean, lastStatus: string): DashboardCreatorRead {
  return {
    creatorId,
    earningsSyncedAt: null,
    fansSyncedAt: "2026-11-06T12:00:00.000Z",
    lastStatus,
    lastReason: "página cambiada",
    earnings: [],
    fans: [
      {
        fanKey: name,
        handle: null,
        displayName: name,
        spentCents,
        renewAuto,
        status: "active",
        subscribedAt: null,
      },
    ],
    transactions: [],
  };
}

test("sin proxy de una cuenta sale el aviso en el dashboard", () => {
  const alerts = dashboardAlerts({
    sessions: [{ name: "Alba", status: "active", connection: "live", lastError: "Falta el proxy de esta cuenta. No se ha abierto el navegador." }],
    syncs: [],
    whalesAtRisk: [],
    drops: [],
  });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.kind, "proxy");
  assert.match(alerts[0]?.text ?? "", /Falta el proxy de esta cuenta/);
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [{ id: "acc-alba", creatorId: "c-alba", label: "Alba", status: "active", connection: "live", lastError: "Falta el proxy de esta cuenta. No se ha abierto el navegador." }],
    reads: [],
    pauses: [],
    now: new Date("2026-11-06T12:00:00.000Z"),
  });
  assert.equal(view.alerts.some((alert) => alert.kind === "proxy"), true);
});

test("el chatter no ve avisos de sesión ni de proxy; la dueña sí", () => {
  const hidden = dashboardAlerts({
    sessions: [
      { name: "Alba", status: "expired", connection: "login_required", lastError: "Falta el proxy de esta cuenta. No se ha abierto el navegador." },
    ],
    syncs: [],
    whalesAtRisk: [],
    drops: [],
    includeSessionAlerts: false,
  });
  assert.equal(hidden.some((alert) => alert.kind === "session" || alert.kind === "proxy"), false);
  const chatter = dashboardViewFor({
    access: { role: "member", creatorIds: ["c-alba"], level: "chatter", roles: ["chatter"] },
    accounts: [{ id: "acc-alba", creatorId: "c-alba", label: "Alba", status: "expired", connection: "login_required", lastError: "Falta el proxy de esta cuenta. No se ha abierto el navegador." }],
    reads: [],
    pauses: [],
    now: new Date("2026-11-06T12:00:00.000Z"),
  });
  assert.equal(chatter.alerts.some((alert) => alert.kind === "session" || alert.kind === "proxy"), false);
  const owner = dashboardViewFor({
    access: { role: "owner", creatorIds: [], level: "owner", roles: ["owner"] },
    accounts: [{ id: "acc-alba", creatorId: "c-alba", label: "Alba", status: "expired", connection: "login_required" }],
    reads: [],
    pauses: [],
    now: new Date("2026-11-06T12:00:00.000Z"),
  });
  assert.equal(owner.alerts.some((alert) => alert.kind === "session"), true);
});

test("una cuenta con el navegador parado tras el tope sale como alerta de sesión con Reconectar", () => {
  const alerts = dashboardAlerts({
    sessions: [{ name: "Alba", status: "active", connection: "live", lastError: SUPERVISOR_STOPPED_LABEL }],
    syncs: [],
    whalesAtRisk: [],
    drops: [],
  });
  assert.deepEqual(alerts, [{ kind: "session", text: `Alba: ${SUPERVISOR_STOPPED_LABEL}` }]);
  assert.match(alerts[0]!.text, /Reconectar/);
});

test("el día de la agencia es Sin datos si alguna cuenta no tiene gráfico ni movimientos hoy (los ceros de otra no tapan)", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const zeros = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 3 + i)).toISOString().slice(0, 10),
    kind: "total",
    amountCents: 0,
  }));
  const accounts = [
    { id: "a", creatorId: "jose", label: "J", status: "active", connection: "live" },
    { id: "b", creatorId: "fact", label: "F", status: "active", connection: "live" },
  ];
  const baseRead = { fansSyncedAt: null, lastStatus: "ok" as const, lastReason: null, fans: [] };
  const mixed = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts,
    reads: [
      { creatorId: "jose", earningsSyncedAt: now.toISOString(), earnings: zeros, transactions: [], ...baseRead },
      { creatorId: "fact", earningsSyncedAt: now.toISOString(), earnings: [], transactions: [{ occurredAt: "2026-11-21T15:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" }], ...baseRead },
    ],
    pauses: [],
    now,
  });
  assert.equal(mixed.dayGrossCents, null);
  const onlyJose = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [accounts[0]!],
    reads: [{ creatorId: "jose", earningsSyncedAt: now.toISOString(), earnings: zeros, transactions: [], ...baseRead }],
    pauses: [],
    now,
  });
  assert.equal(onlyJose.dayGrossCents, 0);
});


test("10 $ de movimiento más 7 $ de gráfico de otra cuenta salen 17 $ en el día de la agencia", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const accounts = [
    { id: "a", creatorId: "txs", label: "T", status: "active", connection: "live" },
    { id: "b", creatorId: "chart", label: "C", status: "active", connection: "live" },
  ];
  const baseRead = { fansSyncedAt: null, lastStatus: "ok" as const, lastReason: null, fans: [] };
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts,
    reads: [
      {
        creatorId: "txs",
        earningsSyncedAt: now.toISOString(),
        earnings: [],
        transactions: [{ occurredAt: "2026-12-02T10:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" }],
        ...baseRead,
      },
      {
        creatorId: "chart",
        earningsSyncedAt: now.toISOString(),
        earnings: [{ day: "2026-12-02", kind: "total", amountCents: 700 }],
        transactions: [],
        ...baseRead,
      },
    ],
    pauses: [],
    now,
  });
  assert.equal(view.dayGrossCents, 1700);
});

test("una creadora archivada sin gráfico de hoy no deja el día de la agencia en Sin datos", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const zeros = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 3 + i)).toISOString().slice(0, 10),
    kind: "total",
    amountCents: 0,
  }));
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [{ id: "a", creatorId: "jose", label: "J", status: "active", connection: "live" }],
    reads: [
      {
        creatorId: "jose",
        earningsSyncedAt: now.toISOString(),
        earnings: zeros,
        transactions: [],
        fansSyncedAt: null,
        lastStatus: "ok",
        lastReason: null,
        fans: [],
      },
      {
        creatorId: "archivada",
        earningsSyncedAt: "2026-11-01T12:00:00.000Z",
        earnings: [{ day: "2026-10-01", kind: "total", amountCents: 5000 }],
        transactions: [],
        fansSyncedAt: null,
        lastStatus: "ok",
        lastReason: null,
        fans: [],
      },
    ],
    pauses: [],
    now,
    archivedCreatorIds: ["archivada"],
  });
  assert.equal(view.dayGrossCents, 0);
});

test("una cuenta pausada o en error no deja el día de la agencia en Sin datos", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const zeros = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 3 + i)).toISOString().slice(0, 10),
    kind: "total",
    amountCents: 0,
  }));
  const baseRead = { fansSyncedAt: null, lastReason: null, fans: [], transactions: [] };
  const paused = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [
      { id: "a", creatorId: "jose", label: "J", status: "active", connection: "live" },
      { id: "b", creatorId: "pausa", label: "P", status: "pausa", connection: "live" },
    ],
    reads: [
      { creatorId: "jose", earningsSyncedAt: now.toISOString(), earnings: zeros, lastStatus: "ok", ...baseRead },
      { creatorId: "pausa", earningsSyncedAt: null, earnings: [], lastStatus: "ok", ...baseRead },
    ],
    pauses: [{ accountId: "b", reason: "pausa" }],
    now,
  });
  assert.equal(paused.dayGrossCents, 0);
  const failing = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [
      { id: "a", creatorId: "jose", label: "J", status: "active", connection: "live" },
      { id: "c", creatorId: "caida", label: "X", status: "active", connection: "login_required" },
    ],
    reads: [
      { creatorId: "jose", earningsSyncedAt: now.toISOString(), earnings: zeros, lastStatus: "ok", ...baseRead },
      { creatorId: "caida", earningsSyncedAt: null, earnings: [], lastStatus: "error", ...baseRead },
    ],
    pauses: [],
    now,
  });
  assert.equal(failing.dayGrossCents, 0);
});

test("un gráfico viejo no cuenta como visto hoy: la agencia sigue en Sin datos", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [{ id: "a", creatorId: "vieja", label: "V", status: "active", connection: "live" }],
    reads: [
      {
        creatorId: "vieja",
        earningsSyncedAt: "2026-11-05T12:00:00.000Z",
        earnings: [{ day: "2026-11-05", kind: "total", amountCents: 9000 }],
        transactions: [],
        fansSyncedAt: null,
        lastStatus: "ok",
        lastReason: null,
        fans: [],
      },
    ],
    pauses: [],
    now,
  });
  assert.equal(view.dayGrossCents, null);
});


test("C8b: una creadora desactivada (account.paused=true, sin entrada en pauses) no deja la agencia en Sin datos", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const zeros = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 3 + i)).toISOString().slice(0, 10),
    kind: "total",
    amountCents: 0,
  }));
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [
      { id: "a-jose", creatorId: "jose", label: "J", status: "active", connection: "live" },
      { id: "a-p", creatorId: "desact", label: "D", status: "active", connection: "live", paused: true },
    ],
    reads: [
      { creatorId: "jose", earningsSyncedAt: now.toISOString(), earnings: zeros, transactions: [], fansSyncedAt: null, lastStatus: "ok", lastReason: null, fans: [] },
      { creatorId: "desact", earningsSyncedAt: null, earnings: [], transactions: [], fansSyncedAt: null, lastStatus: "idle", lastReason: null, fans: [] },
    ],
    pauses: [],
    now,
  });
  assert.equal(view.dayGrossCents, 0);
  assert.equal(view.dayGrossPartial, false);
});

test("D7: cuenta en error sin datos avisa Parcial junto a la cifra de la agencia", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [
      { id: "a", creatorId: "ok", label: "O", status: "active", connection: "live" },
      { id: "b", creatorId: "caida", label: "X", status: "active", connection: "live" },
    ],
    reads: [
      {
        creatorId: "ok",
        earningsSyncedAt: now.toISOString(),
        earnings: [{ day: "2026-12-02", kind: "tip", amountCents: 700 }],
        transactions: [],
        fansSyncedAt: null,
        lastStatus: "ok",
        lastReason: null,
        fans: [],
      },
      {
        creatorId: "caida",
        earningsSyncedAt: null,
        earnings: [],
        transactions: [],
        fansSyncedAt: null,
        lastStatus: "error",
        lastReason: null,
        fans: [],
      },
    ],
    pauses: [],
    now,
  });
  assert.equal(view.dayGrossCents, 700);
  assert.equal(view.dayGrossPartial, true);
  assert.equal(view.alerts.some((alert) => alert.text === "Cifra parcial: falta alguna cuenta"), true);
});

test("#6: un estado de cuenta «pausa» suelto no cuenta como pausada; solo la pausa real o paused=true", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");
  const zeros = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 3 + i)).toISOString().slice(0, 10),
    kind: "total",
    amountCents: 0,
  }));
  const baseRead = { fansSyncedAt: null, lastReason: null, fans: [], transactions: [] };
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [
      { id: "a", creatorId: "jose", label: "J", status: "active", connection: "live" },
      { id: "b", creatorId: "rara", label: "R", status: "pausa", connection: "live" },
    ],
    reads: [
      { creatorId: "jose", earningsSyncedAt: now.toISOString(), earnings: zeros, lastStatus: "ok", ...baseRead },
      { creatorId: "rara", earningsSyncedAt: null, earnings: [], lastStatus: "ok", ...baseRead },
    ],
    pauses: [],
    now,
  });
  assert.equal(view.dayGrossCents, null);
});

test("una cuenta en espera por límite (lista de pausas) y sin datos deja la cifra «Parcial»; en pausa manual, no", () => {
  const now = new Date("2026-11-06T12:00:00.000Z");
  const reads = [
    { ...read("c-alba", "Ana", 100, true, "ok"), earnings: [{ day: "2026-11-06", kind: "total", amountCents: 7_000 }] },
    read("c-nora", "Nora", 100, true, "ok"),
  ];
  const accounts = [
    { id: "acc-alba", creatorId: "c-alba", label: "Alba", status: "active", connection: "live" },
    { id: "acc-nora", creatorId: "c-nora", label: "Nora", status: "active", connection: "live" },
  ];
  const access = { role: "owner" as const, creatorIds: [] };
  const waiting = dashboardViewFor({ access, accounts, reads, pauses: [{ accountId: "acc-nora", reason: "429" }], now });
  assert.equal(waiting.dayGrossCents, 7_000);
  assert.equal(waiting.dayGrossPartial, true);
  const manual = dashboardViewFor({
    access,
    accounts: accounts.map((row) => (row.id === "acc-nora" ? { ...row, paused: true } : row)),
    reads,
    pauses: [{ accountId: "acc-nora", reason: "429" }],
    now,
  });
  assert.equal(manual.dayGrossCents, 7_000);
  assert.equal(manual.dayGrossPartial, false);
});
