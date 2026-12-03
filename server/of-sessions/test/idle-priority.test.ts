import assert from "node:assert/strict";
import { test } from "node:test";
import { clearAccountChatPace, withAccountApi, withAccountApiUi } from "../sync/api-list-pace.ts";
import { clearFanSpendCache } from "../sync/fan-spend.ts";
import { clearIdleRefresh, lastChatterActivity, runIdleRefreshTick } from "../sync/idle-refresh.ts";
import { idleListGet, refreshIdleSpend } from "../sync/idle-refresh-run.ts";
import { timedServerFn } from "../sync/server-fn-log.ts";
import type { ReadSql } from "../sync/store.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";

test("withAccountApi es de fondo por defecto (no marca actividad); solo withAccountApiUi marca que un humano espera", async () => {
  clearIdleRefresh();
  clearAccountChatPace();
  await withAccountApi("acc-p1", async () => 1);
  assert.equal(lastChatterActivity("acc-p1"), null);
  await withAccountApi("acc-p1", async () => 1, "background");
  assert.equal(lastChatterActivity("acc-p1"), null);
  await withAccountApiUi("acc-p1", async () => 1);
  assert.notEqual(lastChatterActivity("acc-p1"), null);
  clearIdleRefresh();
  clearAccountChatPace();
});

test("las peticiones de UI pasan delante de las de fondo en cola", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = withAccountApi("acc-p2", async () => { await gate; order.push("primera"); });
  const background = withAccountApi("acc-p2", async () => { order.push("fondo"); });
  const ui = withAccountApiUi("acc-p2", async () => { order.push("ui"); });
  release();
  await Promise.all([first, background, ui]);
  assert.deepEqual(order, ["primera", "ui", "fondo"]);
  clearAccountChatPace();
});

test("timedServerFn solo mide: no marca actividad del chatter", async () => {
  clearIdleRefresh();
  const lines: string[] = [];
  const original = console.info;
  console.info = (line: unknown) => { lines.push(String(line)); };
  try {
    await timedServerFn("readVisibleFanSpend", "acc-p3", async () => 1);
  } finally {
    console.info = original;
  }
  assert.equal(lastChatterActivity("acc-p3"), null);
  assert.ok(lines.some((line) => line.includes("[fanlink:serverfn] fn=readVisibleFanSpend")));
});

type Tick = Parameters<typeof runIdleRefreshTick>[0];
const baseTick = (extra: Pick<Tick, "refresh"> & { paused: () => boolean }): Tick => ({
  accountId: "acc-p4",
  now: 10 * 60_000,
  startedAt: 0,
  enabled: true,
  idleMs: 5 * 60_000,
  dailyLimit: 80,
  gapMs: 0,
  jitterMs: 0,
  urgentWaiting: () => false,
  busy: () => false,
  sleep: async () => undefined,
  ...extra,
});

test("con la cuenta en pausa (429/400) el reposo no pide nada", async () => {
  clearIdleRefresh();
  const calls: string[] = [];
  const refresh = {
    spend: async () => { calls.push("spend"); return 1; },
    lists: async () => { calls.push("lists"); return 1; },
    vault: async () => { calls.push("vault"); return 1; },
    history: async () => { calls.push("history"); return 1; },
  };
  const paused = await runIdleRefreshTick(baseTick({ paused: () => true, refresh }));
  assert.equal(paused.reason, "paused");
  assert.deepEqual(calls, []);
  const free = await runIdleRefreshTick(baseTick({ paused: () => false, refresh }));
  assert.equal(free.reason, "ok");
  assert.equal(calls.length, 1);
  clearIdleRefresh();
});

test("el gasto en reposo: un 429 pausa la cuenta y un 401 marca la sesión rechazada", async () => {
  const sql = { query: async (text: string) => (text.startsWith("select") ? [{ fan_key: "101" }] : []) } as unknown as ReadSql;
  const events: string[] = [];
  const handlers = { onRateLimit: (reason: string) => { events.push(`pausa:${reason}`); }, onSessionRejected: async () => { events.push("401"); } };
  const run = (status: number, accountId: string) => refreshIdleSpend({
    ...handlers,
    onRateLimit: handlers.onRateLimit as never,
    accountId,
    creatorId: "c1",
    sql,
    now: 1_700_000_000_000,
    cap: 10,
    request: async () => ({ ok: false, status, body: null, retryAfterMs: status === 429 ? 15_000 : 0, sessionRejected: status === 401 }),
  });
  await run(429, "acc-p5a");
  await run(401, "acc-p5b");
  assert.deepEqual(events, ["pausa:429", "401"]);
});

test("el recorrido de listas en reposo avisa del 401 y del 429", async () => {
  const events: string[] = [];
  const mk = (status: number, accountId: string) => idleListGet({
    accountId,
    get: async () => ({ ok: false, status, body: null, reason: "x", stop: true }),
    urgentWaiting: () => false,
    cap: 5,
    pages: { count: 0 },
    onRateLimit: ((reason: string) => { events.push(`pausa:${reason}`); }) as never,
    onSessionRejected: async () => { events.push("401"); },
  });
  await mk(429, "acc-p6a")("/x");
  await mk(401, "acc-p6b")("/x");
  await mk(404, "acc-p6c")("/x");
  assert.deepEqual(events, ["pausa:429", "401"]);
});

test("el gasto en reposo mira la pausa antes de CADA petición: si llega a mitad de lote, el lote se corta", async () => {
  clearFanSpendCache();
  const sql = { query: async (text: string) => (text.startsWith("select") ? ["101", "102", "103", "104"].map((fan_key) => ({ fan_key })) : []) } as unknown as ReadSql;
  let paused = false;
  const paths: string[] = [];
  await refreshIdleSpend({
    accountId: "acc-p7",
    creatorId: "c7",
    sql,
    now: 1_700_000_000_000,
    cap: 10,
    paused: () => paused,
    request: async (path) => {
      paths.push(path);
      paused = true;
      return { ok: true, status: 200, body: { id: 1 }, retryAfterMs: 0, sessionRejected: false };
    },
  });
  assert.equal(paths.length, 1);
});

test("el recorrido de listas en reposo no pide nada con la cuenta en pausa, aunque la pausa llegue entre dos páginas", async () => {
  let paused = false;
  let calls = 0;
  const get = idleListGet({
    accountId: "acc-p8",
    get: async () => {
      calls += 1;
      paused = true;
      return { ok: true, status: 200, body: [], reason: null, stop: false };
    },
    urgentWaiting: () => false,
    cap: 10,
    pages: { count: 0 },
    paused: () => paused,
  });
  assert.equal((await get("/api2/v2/lists")).ok, true);
  const second = await get("/api2/v2/lists?offset=10");
  assert.equal(second.ok, false);
  assert.equal(second.reason, "pausa");
  assert.equal(calls, 1);
});

test("un 400 de una lista o de un fan es el fallo de esa lectura: no pausa la cuenta como «firma rechazada»", async () => {
  const events: string[] = [];
  const handlers = { onRateLimit: ((reason: string) => { events.push(`pausa:${reason}`); }) as never, onSessionRejected: async () => { events.push("401"); } };
  await idleListGet({ ...handlers, accountId: "acc-p9a", get: async () => ({ ok: false, status: 400, body: null, reason: "x", stop: true }), urgentWaiting: () => false, cap: 5, pages: { count: 0 } })("/x");
  const sql = { query: async (text: string) => (text.startsWith("select") ? [{ fan_key: "101" }] : []) } as unknown as ReadSql;
  await refreshIdleSpend({ ...handlers, accountId: "acc-p9b", creatorId: "c9", sql, now: 1_700_000_000_000, cap: 5, request: async () => ({ ok: false, status: 400, body: null, retryAfterMs: 0, sessionRejected: false }) });
  assert.deepEqual(events, []);
});

test("si la cuenta se pausa mientras el gasto espera la cola, el GET no sale", async () => {
  clearAccountChatPace();
  const accountId = "acc-spend-cola";
  let releaseHeld!: () => void;
  const held = withAccountApi(accountId, () => new Promise<void>((resolve) => { releaseHeld = resolve; }));
  let paused = false;
  let calls = 0;
  const queued = withAccountApi(accountId, async () => {
    if (paused) return "pausa";
    calls += 1;
    return "pedido";
  }, "background");
  paused = true;
  releaseHeld();
  await held;
  assert.equal(await queued, "pausa");
  assert.equal(calls, 0);
});

test("idleRefreshSpend vuelve a mirar paused() dentro del callback de la cola", async () => {
  const source = await readFile(path.join(import.meta.dirname, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  const start = source.indexOf("async function idleRefreshSpend(");
  const end = source.indexOf("async function idleRefreshLists(");
  assert.ok(start > 0 && end > start);
  const body = source.slice(start, end);
  const queueAt = body.indexOf("withAccountApi(accountId,");
  const pauseAt = body.indexOf("accountPause(accountId)", queueAt);
  const getAt = body.indexOf("get(path)", pauseAt);
  assert.ok(queueAt > 0 && pauseAt > queueAt && getAt > pauseAt, "paused() se mira dentro de withAccountApi, antes del GET");
});
