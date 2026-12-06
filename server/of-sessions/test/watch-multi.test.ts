import assert from "node:assert/strict";
import { test } from "node:test";
import { runInboxWatch, type WatchSession, type WatchTarget } from "../sync/inbox-watch.ts";
import {
  LISTEN_FRESH_MS,
  ROTATE_DWELL_MS,
  listAccountWatches,
  pickAccountWatch,
  pickRotatingWatch,
  unlistenedAccounts,
} from "../sync/watch-plan.ts";

function target(creatorId: string, accountId = `acc-${creatorId}`, threads: string[] = ["1"]): WatchTarget {
  return {
    accountId,
    creatorId,
    threads: threads.map((threadKey) => ({ threadKey, watchers: 1 })),
    watchers: threads.length,
    chatsUrl: "https://onlyfans.com/my/chats",
    siteId: "onlyfans",
  };
}

/** Huecos entre lecturas: nunca menos que el ritmo, y como mucho un tic de 200 ms de más. */
function gapsWithin(calls: number[] | undefined, minMs: number): boolean {
  if (!calls || calls.length < 2) return false;
  return calls.slice(1).every((at, index) => at - calls[index]! >= minMs && at - calls[index]! <= minMs + 200);
}

function clock(start = 0) {
  const state = { now: start };
  return {
    state,
    now: () => state.now,
    sleep: async (ms: number) => {
      state.now += ms;
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("todas las creadoras con bandeja abierta, la que más gente mira primero y el id desempata", () => {
  const list = listAccountWatches([
    { creatorId: "b", threadKey: "1" },
    { creatorId: "c", threadKey: "1" },
    { creatorId: "c", threadKey: "2" },
    { creatorId: "a", threadKey: "9" },
  ]);
  assert.deepEqual(list.map((item) => [item.creatorId, item.watchers]), [["c", 2], ["a", 1], ["b", 1]]);
  assert.equal(pickAccountWatch([{ creatorId: "b", threadKey: null }, { creatorId: "a", threadKey: null }])?.creatorId, "a");
  assert.equal(pickAccountWatch([]), null);
});

test("el respaldo con navegador se queda con una sola creadora y rota entre varias tras el tiempo de turno", () => {
  const one = [{ creatorId: "a", watchers: 1 }];
  assert.equal(pickRotatingWatch(one, { creatorId: "a", since: 0 }, new Map(), 10 * ROTATE_DWELL_MS)?.creatorId, "a");
  const two = [{ creatorId: "a", watchers: 3 }, { creatorId: "b", watchers: 1 }];
  const served = new Map([["a", 0]]);
  assert.equal(pickRotatingWatch(two, { creatorId: "a", since: 0 }, served, ROTATE_DWELL_MS - 1)?.creatorId, "a");
  assert.equal(pickRotatingWatch(two, { creatorId: "a", since: 0 }, served, ROTATE_DWELL_MS)?.creatorId, "b");
  // Vuelve a la primera cuando la segunda ya tuvo su turno.
  assert.equal(pickRotatingWatch(two, { creatorId: "b", since: ROTATE_DWELL_MS }, new Map([["a", ROTATE_DWELL_MS], ["b", 2 * ROTATE_DWELL_MS]]), 2 * ROTATE_DWELL_MS)?.creatorId, "a");
  // Entre tres, pasa a la que nunca tuvo turno o lleva más sin él.
  const three = [{ creatorId: "a", watchers: 1 }, { creatorId: "b", watchers: 1 }, { creatorId: "c", watchers: 1 }];
  assert.equal(pickRotatingWatch(three, { creatorId: "a", since: 0 }, new Map([["a", 5], ["b", 1]]), ROTATE_DWELL_MS)?.creatorId, "c");
  assert.equal(pickRotatingWatch(three, { creatorId: "a", since: 0 }, new Map([["a", 5], ["b", 1], ["c", 3]]), ROTATE_DWELL_MS)?.creatorId, "b");
  // Si la actual deja de estar vigilada, elige otra sin esperar.
  assert.equal(pickRotatingWatch([{ creatorId: "b", watchers: 1 }], { creatorId: "a", since: 0 }, new Map(), 1)?.creatorId, "b");
  assert.equal(pickRotatingWatch([], { creatorId: "a", since: 0 }, new Map(), 1), null);
});

test("lectura firmada: una sola creadora lee su hilo abierto cada 2 s, como antes", async () => {
  const time = clock();
  const calls: number[] = [];
  await runInboxWatch({
    stopped: () => time.state.now >= 10_000,
    target: () => target("a"),
    open: async () => { throw new Error("no abre"); },
    save: async () => undefined,
    onBlock: () => 0,
    pullList: async () => {
      calls.push(time.state.now);
      return true;
    },
    now: time.now,
    sleep: time.sleep,
  });
  assert.equal(calls[0], 0);
  assert.equal(gapsWithin(calls, 2_000), true, calls.join(","));
  assert.equal(calls.length, 5);
});

test("lectura firmada: con dos creadoras cada cuenta lee a su ritmo, sin subir el de ninguna", async () => {
  const time = clock();
  const calls = new Map<string, number[]>();
  await runInboxWatch({
    stopped: () => time.state.now >= 10_000,
    targets: () => [target("a"), target("b")],
    open: async () => { throw new Error("no abre"); },
    save: async () => undefined,
    onBlock: () => 0,
    pullList: async (accountId) => {
      const list = calls.get(accountId) ?? [];
      list.push(time.state.now);
      calls.set(accountId, list);
      return true;
    },
    now: time.now,
    sleep: time.sleep,
  });
  for (const id of ["acc-a", "acc-b"]) {
    assert.equal(calls.get(id)?.[0], 0);
    assert.equal(gapsWithin(calls.get(id), 2_000), true, `${id}: ${calls.get(id)?.join(",")}`);
    assert.equal(calls.get(id)?.length, 5);
  }
});

test("lectura firmada: una cuenta en pausa espera su tiempo y no frena a las demás", async () => {
  const time = clock();
  const calls = new Map<string, number[]>();
  await runInboxWatch({
    stopped: () => time.state.now >= 40_000,
    targets: () => [target("a"), target("b")],
    open: async () => { throw new Error("no abre"); },
    save: async () => undefined,
    onBlock: () => 0,
    pullList: async (accountId) => {
      const list = calls.get(accountId) ?? [];
      list.push(time.state.now);
      calls.set(accountId, list);
      return accountId === "acc-b" ? { ok: false, waitMs: 30_000 } : true;
    },
    now: time.now,
    sleep: time.sleep,
  });
  assert.equal(calls.get("acc-b")?.[0], 0);
  assert.equal(calls.get("acc-b")?.length, 2);
  assert.equal(gapsWithin(calls.get("acc-b"), 30_000), true, calls.get("acc-b")?.join(","));
  assert.equal(gapsWithin(calls.get("acc-a"), 2_000), true);
  assert.ok((calls.get("acc-a")?.length ?? 0) >= 17);
});

test("lectura firmada: una lectura lenta no se solapa en su cuenta ni retrasa a otra", async () => {
  const time = clock();
  const calls = new Map<string, number[]>();
  let running = 0;
  let maxRunningB = 0;
  let release: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  await runInboxWatch({
    stopped: () => {
      if (time.state.now >= 8_000) release();
      return time.state.now >= 8_000;
    },
    targets: () => [target("a"), target("b")],
    open: async () => { throw new Error("no abre"); },
    save: async () => undefined,
    onBlock: () => 0,
    pullList: async (accountId) => {
      const list = calls.get(accountId) ?? [];
      list.push(time.state.now);
      calls.set(accountId, list);
      if (accountId === "acc-b") {
        running += 1;
        maxRunningB = Math.max(maxRunningB, running);
        await slow;
        running -= 1;
      }
      return true;
    },
    now: time.now,
    sleep: time.sleep,
  });
  assert.equal(maxRunningB, 1);
  assert.equal(calls.get("acc-b")?.length, 1);
  assert.equal(gapsWithin(calls.get("acc-a"), 2_000), true, calls.get("acc-a")?.join(","));
  assert.ok((calls.get("acc-a")?.length ?? 0) >= 3);
});

test("lectura firmada: si falla se reintenta a los 15 s y si nadie mira, la escucha termina a los 5 min", async () => {
  const time = clock();
  const calls: number[] = [];
  let watching = true;
  await runInboxWatch({
    stopped: () => time.state.now >= 10 * 60_000,
    targets: () => (watching ? [target("a")] : []),
    open: async () => { throw new Error("no abre"); },
    save: async () => undefined,
    onBlock: () => 0,
    pullList: async () => {
      calls.push(time.state.now);
      if (calls.length === 3) watching = false;
      return false;
    },
    now: time.now,
    sleep: time.sleep,
  });
  assert.equal(calls.length, 3);
  assert.equal(gapsWithin(calls, 15_000), true, calls.join(","));
  assert.ok(time.state.now >= 30_000 + 5 * 60_000 - 200 && time.state.now < 10 * 60_000, `fin=${time.state.now}`);
});

test("respaldo con navegador: rota entre dos creadoras tras el tiempo de turno", async () => {
  const time = clock();
  const opened: string[] = [];
  const gotos: Array<{ account: string; at: number }> = [];
  const logs: string[] = [];
  let current = "";
  const sessionFor = (account: string): WatchSession => ({
    async goto() {
      gotos.push({ account, at: time.state.now });
      return 200;
    },
    listen() {
      return undefined;
    },
    async close() {
      current = "";
    },
  });
  await runInboxWatch({
    stopped: () => time.state.now >= 3 * 30_000 + 1_000,
    targets: () => [target("a"), target("b")],
    open: async (account) => {
      opened.push(account);
      current = account;
      return sessionFor(account);
    },
    save: async () => undefined,
    onBlock: () => 0,
    log: (line) => logs.push(line),
    dwellMs: 30_000,
    now: time.now,
    sleep: time.sleep,
  });
  assert.deepEqual(opened.slice(0, 3), ["acc-a", "acc-b", "acc-a"]);
  const second = gotos.find((item) => item.account === "acc-b");
  assert.ok((second?.at ?? 0) >= 30_000 && (second?.at ?? 0) < 31_000, `at=${second?.at}`);
  assert.ok(logs.some((line) => line.includes("rota a creator=b")));
  assert.equal(current === "" || current.startsWith("acc-"), true);
});

test("respaldo con navegador: una sola creadora no rota ni se reabre", async () => {
  const time = clock();
  let opened = 0;
  await runInboxWatch({
    stopped: () => time.state.now >= 3 * ROTATE_DWELL_MS,
    targets: () => [target("a")],
    open: async () => {
      opened += 1;
      return { goto: async () => 200, listen: () => undefined, close: async () => undefined };
    },
    save: async () => undefined,
    onBlock: () => 0,
    now: time.now,
    sleep: time.sleep,
  });
  assert.equal(opened, 1);
});

test("respaldo con navegador: si el socket se calla lo deja en el log y avisa cuando vuelve", async () => {
  const time = clock();
  const logs: string[] = [];
  let push: (() => void) | null = null;
  await runInboxWatch({
    stopped: () => time.state.now >= 40_000,
    target: () => target("a"),
    open: async () => ({
      goto: async () => 200,
      listen: (handlers) => {
        push = () => handlers.onMessages([]);
      },
      close: async () => undefined,
    }),
    save: async () => undefined,
    onBlock: () => 0,
    log: (line) => {
      logs.push(line);
      if (line.includes("vuelve")) return;
    },
    now: time.now,
    sleep: async (ms) => {
      await time.sleep(ms);
      if (time.state.now === 200 || time.state.now === 30_000) push?.();
    },
  });
  assert.equal(logs.some((line) => line.includes("sin mensajes del socket") && line.includes("15 s")), true);
  assert.equal(logs.some((line) => line.includes("vuelve a traer mensajes")), true);
  assert.equal(logs.every((line) => !/https?:|sess=|cookie/i.test(line)), true);
});

test("el barrido se salta las cuentas que la escucha leyó bien hace poco y recupera las demás", () => {
  const accounts = [{ accountId: "a" }, { accountId: "b" }, { accountId: "c" }];
  const ok = new Map([["a", 100_000], ["b", 100_000 - LISTEN_FRESH_MS]]);
  const kept = unlistenedAccounts(accounts, ok, 100_000 + 1);
  assert.deepEqual(kept.map((item) => item.accountId), ["b", "c"]);
  assert.deepEqual(unlistenedAccounts(accounts, ok, 100_000 + LISTEN_FRESH_MS).map((item) => item.accountId), ["a", "b", "c"]);
  assert.deepEqual(unlistenedAccounts(accounts, new Map(), 5).map((item) => item.accountId), ["a", "b", "c"]);
});
