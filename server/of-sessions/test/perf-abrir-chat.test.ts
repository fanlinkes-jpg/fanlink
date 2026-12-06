import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountNet, canRetryRead, readKeepAliveMs, READ_KEEPALIVE_MS_DEFAULT } from "../net/account-net.ts";
import { accountApiUiWaiting, clearAccountChatPace, queueWaitLine, withAccountApiChat, withAccountApiSend, withAccountApiUi, withAccountApiVault, withAccountApi } from "../sync/api-list-pace.ts";
import { clearFanSpendCache, peekFanSpend, SPEND_NULL_TTL_MS } from "../sync/fan-spend.ts";
import { OPEN_THREAD_MAX_PAGES, openThreadMaxPages, refreshOpenThread, type OpenThreadGap, type OpenThreadPage, type OpenThreadRefreshDeps } from "../sync/open-thread-refresh.ts";
import { createPhaseTimer } from "../sync/phase-timer.ts";
import { parseSignRules } from "../sync/of-sign.ts";
import { createSingleFlight } from "../sync/single-flight.ts";
import type { ChatMessage } from "../sync/chats.ts";
import type { ReadSql } from "../sync/store.ts";
import { runVisibleFanSpend, SPEND_NO_RESPONSE_RETRY_MS } from "../sync/visible-spend.ts";

const NOW = 1_700_000_000_000;
const rules = parseSignRules({
  static_param: "param",
  format: "1:{}:{:x}:2",
  checksum_indexes: [0, 1],
  checksum_constants: [4, 6],
  checksum_constant: 10,
  app_token: "token",
  remove_headers: ["user-id"],
});
const auth = { cookie: "auth_id=42; sess=ok", userId: "42", xBc: "huella" };
const sql: ReadSql = { async query() { return []; } };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("tiempos por tramos: suma, cuenta y no deja ids ni rutas en la línea", async () => {
  let now = 1_000;
  const timer = createPhaseTimer(() => now);
  timer.add("cola", 120.4);
  await timer.wrap("db", async () => { now += 35; });
  await assert.rejects(timer.wrap("red", async () => { now += 10; throw new Error("x"); }));
  timer.count("paginas");
  timer.count("paginas");
  const line = timer.line("refreshOpenThread", "creadora-secreta", { primera: "si", ruta: "/api2/v2/chats/123?x=1" });
  assert.match(line, /^\[fanlink:fases\] fn=refreshOpenThread cuenta=[0-9a-f]{8} total=45 /);
  assert.match(line, /cola_ms=120 db_ms=35 red_ms=10 paginas=2/);
  assert.equal(line.includes("creadora-secreta"), false);
  assert.equal(line.includes("/"), false);
  assert.deepEqual(timer.snapshot().counts, { paginas: 2 });
});

test("single-flight: dos llamadas iguales a la vez hacen una sola; al terminar (o fallar) se vuelve a trabajar", async () => {
  const flights = createSingleFlight<number>();
  let runs = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const work = async () => { runs += 1; const mine = runs; await gate; return mine; };
  const a = flights.run("k", work);
  const b = flights.run("k", work);
  const c = flights.run("otra", work);
  assert.equal(flights.size(), 2);
  release();
  assert.deepEqual(await Promise.all([a, b, c]), [1, 1, 2]);
  assert.equal(flights.size(), 0);
  await assert.rejects(flights.run("k", async () => { throw new Error("falla"); }));
  assert.equal(flights.size(), 0);
  assert.equal(await flights.run("k", async () => 7), 7);
});

test("la apertura del hilo pide una página; el refresco de fondo, hasta el tope; FANLINK_OPEN_THREAD_UI_PAGES lo ajusta", () => {
  assert.equal(openThreadMaxPages(true, {}), 1);
  assert.equal(openThreadMaxPages(false, {}), OPEN_THREAD_MAX_PAGES);
  assert.equal(openThreadMaxPages(undefined, {}), OPEN_THREAD_MAX_PAGES);
  assert.equal(openThreadMaxPages(true, { FANLINK_OPEN_THREAD_UI_PAGES: "3" }), 3);
  assert.equal(openThreadMaxPages(true, { FANLINK_OPEN_THREAD_UI_PAGES: "99" }), OPEN_THREAD_MAX_PAGES);
  assert.equal(openThreadMaxPages(true, { FANLINK_OPEN_THREAD_UI_PAGES: "x" }), 1);
});

function msg(key: string, fromFan = true): ChatMessage {
  return { creatorId: "c1", threadKey: "602036073", messageKey: key, fanKey: "602036073", fromFan, body: `m${key}`, sentAt: "2026-12-03T20:00:00.000Z" } as unknown as ChatMessage;
}

test("con tope de 1 página una apertura no recorre el hueco: guarda lo reciente y deja el hueco para el fondo", async () => {
  const db = new Map<string, string>([["10", "x"]]);
  const calls: Array<string | null> = [];
  const gapBox = { value: null as OpenThreadGap | null };
  const full = (start: number): ChatMessage[] => Array.from({ length: 10 }, (_, i) => msg(String(start - i)));
  const deps = (maxPages: number): OpenThreadRefreshDeps => ({
    now: () => NOW,
    lastAt: new Map(),
    maxPages,
    fetchPage: async (cursor): Promise<OpenThreadPage> => {
      calls.push(cursor);
      const start = 100 - (calls.length - 1) * 10;
      return { messages: full(start), retryAfterMs: 0, status: 200, reason: null, hasMore: true, cursor: String(start - 9) };
    },
    stored: async () => new Map(),
    hasStored: async () => db.size > 0,
    storedTopBelow: async () => "10",
    gap: { get: async () => gapBox.value, set: async (gap) => { gapBox.value = gap; } },
    save: async () => undefined,
  });
  const ui = await refreshOpenThread({ creatorId: "c1", threadKey: "602036073" }, deps(openThreadMaxPages(true, {})));
  assert.equal(calls.length, 1);
  assert.equal(ui.gap, true);
  assert.ok(gapBox.value);
  calls.length = 0;
  const background = await refreshOpenThread({ creatorId: "c2", threadKey: "602036073" }, deps(openThreadMaxPages(false, {})));
  assert.ok(calls.length > 1);
  assert.equal(background.gap, true);
});

test("el gasto cede la cola a la apertura de un hilo, pero siempre hace una petición por pasada", async () => {
  clearFanSpendCache();
  clearAccountChatPace();
  const seen: string[] = [];
  let uiRan = false;
  let uiPromise: Promise<string> | null = null;
  const result = await withAccountApiChat("acc-ui", async () => {
    uiPromise = withAccountApiUi("acc-ui", async () => { uiRan = true; return "ui"; });
    assert.equal(accountApiUiWaiting("acc-ui"), true);
    return runVisibleFanSpend({
      accountId: "acc-ui",
      creatorId: "c-ui",
      fanIds: ["1", "2", "3"],
      auth,
      rules: rules!,
      fetch: async (url) => {
        seen.push(new URL(String(url)).pathname);
        return json(200, { subscribedOnData: { totalSumm: 2 } });
      },
      now: () => NOW,
      sleep: async () => undefined,
      sql,
    });
  });
  assert.deepEqual(seen, ["/api2/v2/users/1"]);
  assert.equal(result.byFan["1"], 200);
  assert.equal("2" in result.byFan, false);
  assert.ok(result.retryAfterMs >= 1_500 && result.retryAfterMs <= 3_000);
  assert.equal(await uiPromise, "ui");
  assert.equal(uiRan, true);
  assert.equal(accountApiUiWaiting("acc-ui"), false);
  // Sin nadie esperando, la pasada sigue hasta el final.
  seen.length = 0;
  const free = await runVisibleFanSpend({
    accountId: "acc-ui2",
    creatorId: "c-ui",
    fanIds: ["4", "5"],
    auth,
    rules: rules!,
    fetch: async (url) => {
      seen.push(new URL(String(url)).pathname);
      return json(200, { subscribedOnData: { totalSumm: 1 } });
    },
    now: () => NOW,
    sleep: async () => undefined,
    sql,
  });
  assert.equal(seen.length, 2);
  assert.equal(free.retryAfterMs, 0);
});

test("lo de fondo no cuenta como apertura esperando", async () => {
  clearAccountChatPace();
  let bg: Promise<string> | null = null;
  await withAccountApiChat("acc-bg", async () => {
    bg = withAccountApi("acc-bg", async () => "bg", "background");
    assert.equal(accountApiUiWaiting("acc-bg"), false);
  });
  assert.equal(await bg, "bg");
});

test("un GET de gasto sin respuesta detiene el lote, no guarda null y deja un reintento (A1)", async () => {
  clearFanSpendCache();
  clearAccountChatPace();
  let calls = 0;
  let blocked = 0;
  const failed = await runVisibleFanSpend({
    accountId: "acc-timeout",
    creatorId: "c-t",
    fanIds: ["111", "222", "333"],
    auth,
    rules: rules!,
    fetch: async () => { calls += 1; throw new DOMException("timeout", "TimeoutError"); },
    now: () => NOW,
    sleep: async () => undefined,
    sql,
    onBlock: () => { blocked += 1; },
  });
  assert.equal(calls, 1);
  assert.equal(blocked, 0);
  assert.equal(failed.retryAfterMs, SPEND_NO_RESPONSE_RETRY_MS);
  assert.equal(SPEND_NO_RESPONSE_RETRY_MS, 15_000);
  // Ni un null: el cliente no debe guardar «Sin datos» ni dejar de preguntar.
  assert.deepEqual(failed.byFan, {});
  assert.ok(!("111" in failed.byFan) && !("222" in failed.byFan) && !("333" in failed.byFan));
  // No se guardó como «null conocido»: la siguiente lectura vuelve a pedirlo.
  const again = await runVisibleFanSpend({
    accountId: "acc-timeout",
    creatorId: "c-t",
    fanIds: ["111"],
    auth,
    rules: rules!,
    fetch: async () => json(200, { subscribedOnData: { totalSumm: 3 } }),
    now: () => NOW,
    sleep: async () => undefined,
    sql,
  });
  assert.equal(again.byFan["111"], 300);
});

test("un fan sin total no se vuelve a pedir en 1 hora, y sí pasada esa hora", async () => {
  clearFanSpendCache();
  clearAccountChatPace();
  assert.equal(SPEND_NULL_TTL_MS, 60 * 60_000);
  let calls = 0;
  const read = (now: number) => runVisibleFanSpend({
    accountId: "acc-null",
    creatorId: "c-n",
    fanIds: ["9"],
    auth,
    rules: rules!,
    fetch: async () => { calls += 1; return json(200, { name: "sin total" }); },
    now: () => now,
    sleep: async () => undefined,
    sql,
  });
  await read(NOW);
  await read(NOW + 15 * 60_000);
  await read(NOW + 59 * 60_000);
  assert.equal(calls, 1);
  await read(NOW + 61 * 60_000);
  assert.equal(calls, 2);
});

test("línea de espera en cola: solo desde 1 s, sin ids", () => {
  assert.equal(queueWaitLine("acc-secreta", "ui", 900), null);
  const line = queueWaitLine("acc-secreta", "ui", 7_414);
  assert.match(line ?? "", /^\[fanlink:cola\] cuenta=[0-9a-f]{8} prioridad=ui espera_ms=7414$/);
  assert.equal((line ?? "").includes("secreta"), false);
});

test("lecturas: un corte de conexión se reintenta una vez; envíos y otros métodos, nunca", async () => {
  const reset = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
  const counts = { lectura: 0, envio: 0 };
  const lines: string[] = [];
  const net = createAccountNet({
    lookup: async () => ({ kind: "proxy", proxy: { server: "http://127.0.0.1:9", username: null, password: null } }),
    proxied: () => ({
      fetch: (async (_input: unknown, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") {
          counts.lectura += 1;
          if (counts.lectura === 1) throw reset();
          return json(200, { ok: true });
        }
        counts.envio += 1;
        throw reset();
      }) as typeof fetch,
      close: async () => undefined,
    }),
    log: (line) => lines.push(line),
    timing: false,
  });
  const ok = await net.fetchFor("acc_r", "api2-lectura")("https://onlyfans.com/api2/v2/chats/1/messages");
  assert.equal(ok.status, 200);
  assert.equal(counts.lectura, 2);
  assert.ok(lines.some((line) => line.startsWith("[fanlink:red] reintento=lectura") && line.includes("motivo=ECONNRESET")));
  await assert.rejects(net.fetchFor("acc_r", "api2-envio")("https://onlyfans.com/api2/v2/chats/1/messages", { method: "POST", body: "{}" }));
  assert.equal(counts.envio, 1);
  await assert.rejects(net.fetchFor("acc_r", "api2-lectura")("https://onlyfans.com/api2/v2/x", { method: "POST", body: "{}" }));
  assert.equal(counts.envio, 2);
  assert.equal(canRetryRead("api2-lectura", "GET", "https://x", "ECONNRESET"), true);
  assert.equal(canRetryRead("api2-lectura", "GET", "https://x", "ECONNREFUSED"), false);
  assert.equal(canRetryRead("api2-envio", "GET", "https://x", "ECONNRESET"), false);
  assert.equal(canRetryRead("cdn", "GET", "https://x", "ECONNRESET"), false);
});

test("lecturas y envíos usan clientes distintos y solo el de lectura guarda la conexión más tiempo", async () => {
  const made: Array<{ keepAliveMs: number | null }> = [];
  const net = createAccountNet({
    lookup: async () => ({ kind: "proxy", proxy: { server: "http://127.0.0.1:9", username: null, password: null } }),
    proxied: (_proxy, options) => {
      made.push({ keepAliveMs: options?.keepAliveMs ?? null });
      return { fetch: (async () => json(200, {})) as typeof fetch, close: async () => undefined };
    },
    log: () => undefined,
    timing: false,
    keepAliveMs: 15_000,
  });
  await net.fetchFor("acc_k", "api2-lectura")("https://onlyfans.com/a");
  await net.fetchFor("acc_k", "api2-lectura")("https://onlyfans.com/b");
  await net.fetchFor("acc_k", "api2-envio")("https://onlyfans.com/c", { method: "POST", body: "{}" });
  await net.fetchFor("acc_k", "cdn")("https://cdn2.onlyfans.com/d");
  assert.deepEqual(made, [{ keepAliveMs: 15_000 }, { keepAliveMs: null }]);
  assert.equal(readKeepAliveMs({}), READ_KEEPALIVE_MS_DEFAULT);
  assert.equal(readKeepAliveMs({ FANLINK_PROXY_KEEPALIVE_MS: "0" }), 0);
  assert.equal(readKeepAliveMs({ FANLINK_PROXY_KEEPALIVE_MS: "999999" }), 60_000);
  assert.equal(readKeepAliveMs({ FANLINK_PROXY_KEEPALIVE_MS: "abc" }), 0);
});

test("con la bóveda abierta y en cola, el gasto hace al menos una petición por pasada (sin bucle de cesión a cero)", async () => {
  clearFanSpendCache();
  clearAccountChatPace();
  const seen: string[] = [];
  let vaultPromise: Promise<string> | null = null;
  const result = await withAccountApiChat("acc-vault", async () => {
    vaultPromise = withAccountApiVault("acc-vault", async () => "v");
    return runVisibleFanSpend({
      accountId: "acc-vault",
      creatorId: "c-v",
      fanIds: ["1", "2", "3"],
      auth,
      rules: rules!,
      fetch: async (url) => {
        seen.push(new URL(String(url)).pathname);
        return json(200, { subscribedOnData: { totalSumm: 1 } });
      },
      now: () => NOW,
      sleep: async () => undefined,
      sql,
    });
  });
  assert.deepEqual(seen, ["/api2/v2/users/1"]);
  assert.equal(result.byFan["1"], 100);
  assert.ok(result.retryAfterMs > 0);
  assert.equal(await vaultPromise, "v");
});

test("un envío en cola sigue soltando el turno antes de la primera petición", async () => {
  clearFanSpendCache();
  clearAccountChatPace();
  const seen: string[] = [];
  let sendPromise: Promise<string> | null = null;
  const result = await withAccountApiChat("acc-send", async () => {
    sendPromise = withAccountApiSend("acc-send", async () => "s");
    return runVisibleFanSpend({
      accountId: "acc-send",
      creatorId: "c-s",
      fanIds: ["1"],
      auth,
      rules: rules!,
      fetch: async (url) => {
        seen.push(new URL(String(url)).pathname);
        return json(200, {});
      },
      now: () => NOW,
      sleep: async () => undefined,
      sql,
    });
  });
  assert.equal(seen.length, 0);
  assert.ok(result.retryAfterMs > 0);
  assert.equal(await sendPromise, "s");
});

test("peekFanSpend: lo ya sabido se contesta sin cola y solo falta lo desconocido", async () => {
  clearFanSpendCache();
  const known = new Map<string, number | null>([["1", 500], ["2", null]]);
  const read = async (ids: string[], cards: string[] = []) => runVisibleFanSpend({
    accountId: "acc-peek",
    creatorId: "c-p",
    fanIds: ids,
    cardIds: cards,
    knownSpend: known,
    auth,
    rules: rules!,
    fetch: async (url) => {
      const id = new URL(String(url)).pathname.split("/").pop();
      return json(200, id === "4" ? { name: "sin total" } : { subscribedOnData: { totalSumm: 2 } });
    },
    now: () => NOW,
    sleep: async () => undefined,
    sql,
  });
  let peek = peekFanSpend({ accountId: "acc-peek", fanIds: ["1", "2", "3", "4"], cardIds: new Set(["2"]), known, now: NOW });
  assert.deepEqual(peek.missing, ["3", "4"]);
  assert.equal(peek.byFan["1"], 500);
  assert.equal(peek.byFan["2"], null);
  await read(["3", "4"]);
  peek = peekFanSpend({ accountId: "acc-peek", fanIds: ["1", "2", "3", "4"], cardIds: new Set(["2"]), known, now: NOW + 5 * 60_000 });
  assert.deepEqual(peek.missing, []);
  assert.equal(peek.byFan["3"], 200);
  assert.equal(peek.byFan["4"], null);
  // Pasado el TTL de 10 min el gasto conocido se vuelve a pedir; el «sin total» sigue recordado (1 h).
  peek = peekFanSpend({ accountId: "acc-peek", fanIds: ["3", "4"], known: new Map(), now: NOW + 11 * 60_000 });
  assert.deepEqual(peek.missing, ["3"]);
});
