import assert from "node:assert/strict";
import test from "node:test";
import {
  accountIsIdle,
  addIdlePages,
  canStartIdleRefresh,
  clearIdleRefresh,
  idlePageGapMs,
  idleRefreshDailyPages,
  idleRefreshEnabled,
  idleRefreshIdleMs,
  madridDay,
  nextIdleKind,
  noteChatterActivity,
  remainingDailyPages,
  runIdleRefreshTick,
  shouldYieldIdleRefresh,
} from "../sync/idle-refresh.ts";
import { idleListGet } from "../sync/idle-refresh-run.ts";

const START = Date.parse("2026-12-01T20:00:00+01:00");

test("el refresco de reposo se apaga con FANLINK_IDLE_REFRESH=false o con el sync apagado", () => {
  assert.equal(idleRefreshEnabled({}), true);
  assert.equal(idleRefreshEnabled({ FANLINK_IDLE_REFRESH: "false" }), false);
  assert.equal(idleRefreshEnabled({ FANLINK_IDLE_REFRESH: "0" }), false);
  assert.equal(idleRefreshEnabled({ FANLINK_SYNC_ENABLED: "false" }), false);
  assert.equal(idleRefreshIdleMs({ FANLINK_IDLE_REFRESH_IDLE_MIN: "8" }), 8 * 60_000);
  assert.equal(idleRefreshDailyPages({ FANLINK_IDLE_REFRESH_DAILY_PAGES: "40" }), 40);
});

test("la cuenta no está en reposo si el chatter la ha tocado hace menos de X minutos", () => {
  clearIdleRefresh();
  noteChatterActivity("acc-a", START);
  assert.equal(accountIsIdle("acc-a", START + 4 * 60_000, 5 * 60_000, START - 60_000), false);
  assert.equal(accountIsIdle("acc-a", START + 5 * 60_000, 5 * 60_000, START - 60_000), true);
  assert.equal(accountIsIdle("acc-b", START + 4 * 60_000, 5 * 60_000, START), false, "sin actividad, se espera el reposo desde el arranque");
  assert.equal(accountIsIdle("acc-b", START + 5 * 60_000, 5 * 60_000, START), true);
});

test("no arranca si hay una petición urgente en cola o la cuenta está ocupada", () => {
  clearIdleRefresh();
  const base = { enabled: true, accountId: "acc", now: START + 6 * 60_000, idleMs: 5 * 60_000, startedAt: START };
  assert.equal(canStartIdleRefresh({ ...base, urgentWaiting: true, busy: false }), false);
  assert.equal(canStartIdleRefresh({ ...base, urgentWaiting: false, busy: true }), false);
  assert.equal(canStartIdleRefresh({ ...base, urgentWaiting: false, busy: false }), true);
  assert.equal(shouldYieldIdleRefresh(true), true);
});

test("el cupo diario de páginas se cuenta por día en Europe/Madrid y al agotarse no corre", async () => {
  clearIdleRefresh();
  const day = madridDay(START);
  const first = addIdlePages(undefined, 80, START, "spend");
  assert.equal(first.day, day);
  assert.equal(remainingDailyPages(first, START, 80), 0);
  const calls: string[] = [];
  const tick = await runIdleRefreshTick({
    accountId: "acc-cupo",
    now: START,
    startedAt: START - 10 * 60_000,
    enabled: true,
    idleMs: 5 * 60_000,
    dailyLimit: 80,
    gapMs: 0,
    jitterMs: 0,
    urgentWaiting: () => false,
    busy: () => false,
    refresh: {
      spend: async () => { calls.push("spend"); return 1; },
      lists: async () => { calls.push("lists"); return 1; },
      vault: async () => { calls.push("vault"); return 1; },
      history: async () => { calls.push("history"); return 1; },
    },
    sleep: async () => undefined,
  });
  // budget no se ha remember-ado en el mapa de acc-cupo: el tick parte de 0
  assert.equal(tick.reason, "ok");
  clearIdleRefresh();
  const limited = await runIdleRefreshTick({
    accountId: "acc-fin",
    now: START,
    startedAt: START - 10 * 60_000,
    enabled: true,
    idleMs: 5 * 60_000,
    dailyLimit: 2,
    gapMs: 0,
    jitterMs: 0,
    urgentWaiting: () => false,
    busy: () => false,
    refresh: {
      spend: async () => 2,
      lists: async () => 1,
      vault: async () => 1,
      history: async () => 1,
    },
    sleep: async () => undefined,
  });
  assert.equal(limited.reason, "ok");
  assert.equal(limited.pages, 2);
  const again = await runIdleRefreshTick({
    accountId: "acc-fin",
    now: START + 1_000,
    startedAt: START - 10 * 60_000,
    enabled: true,
    idleMs: 5 * 60_000,
    dailyLimit: 2,
    gapMs: 0,
    jitterMs: 0,
    urgentWaiting: () => false,
    busy: () => false,
    refresh: {
      spend: async () => 1,
      lists: async () => 1,
      vault: async () => 1,
      history: async () => 1,
    },
    sleep: async () => undefined,
  });
  assert.equal(again.reason, "budget");
  assert.equal(again.ran, null);
});

test("rota gasto, listas, bóveda e histórico y cede si aparece una petición urgente", async () => {
  clearIdleRefresh();
  const kinds: string[] = [];
  const sleepMs: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const tick = await runIdleRefreshTick({
      accountId: "acc-rota",
      now: START + 10 * 60_000,
      startedAt: START,
      enabled: true,
      idleMs: 5 * 60_000,
      dailyLimit: 80,
      gapMs: 2_000,
      jitterMs: 500,
      urgentWaiting: () => false,
      busy: () => false,
      refresh: {
        spend: async () => { kinds.push("spend"); return 1; },
        lists: async () => { kinds.push("lists"); return 1; },
        vault: async () => { kinds.push("vault"); return 1; },
        history: async () => { kinds.push("history"); return 1; },
      },
      sleep: async (ms) => { sleepMs.push(ms); },
      random: () => 0.5,
    });
    assert.equal(tick.reason, "ok");
  }
  assert.deepEqual(kinds, ["spend", "lists", "vault", "history"]);
  assert.equal(nextIdleKind("history"), "spend");
  assert.deepEqual(sleepMs, [2_250, 2_250, 2_250, 2_250]);
  assert.equal(idlePageGapMs(2_000, 500, () => 1), 2_500);

  clearIdleRefresh();
  const yielded = await runIdleRefreshTick({
    accountId: "acc-cede",
    now: START + 10 * 60_000,
    startedAt: START,
    enabled: true,
    idleMs: 5 * 60_000,
    dailyLimit: 80,
    gapMs: 0,
    jitterMs: 0,
    urgentWaiting: () => true,
    busy: () => false,
    refresh: {
      spend: async () => 1,
      lists: async () => 1,
      vault: async () => 1,
      history: async () => 1,
    },
    sleep: async () => undefined,
  });
  assert.equal(yielded.reason, "urgent");
  assert.equal(yielded.ran, null);
});

test("el recorrido de listas para si aparece una petición urgente o se acaba el cupo", async () => {
  const pages = { count: 0 };
  const urgent = { yes: false };
  const get = idleListGet({
    accountId: "acc-list",
    get: async () => ({ ok: true, status: 200, body: [], reason: null, stop: false }),
    urgentWaiting: () => urgent.yes,
    cap: 2,
    pages,
  });
  const first = await get("/api2/v2/lists");
  assert.equal(first.ok, true);
  assert.equal(pages.count, 1);
  urgent.yes = true;
  const stopped = await get("/api2/v2/lists?offset=10");
  assert.equal(stopped.ok, false);
  assert.equal(stopped.reason, "urgente");
  assert.equal(pages.count, 1);
  urgent.yes = false;
  const second = await get("/api2/v2/lists?offset=10");
  assert.equal(second.ok, true);
  const cupo = await get("/api2/v2/lists?offset=20");
  assert.equal(cupo.ok, false);
  assert.equal(cupo.reason, "cupo");
  assert.equal(pages.count, 2);
});
