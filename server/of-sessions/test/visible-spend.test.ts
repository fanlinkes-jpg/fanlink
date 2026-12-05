import assert from "node:assert/strict";
import { test } from "node:test";
import { clearAccountChatPace, REQUEST_GAP_MS } from "../sync/api-list-pace.ts";
import { clearAccountPauses, noteAccountBlock, accountPause } from "../sync/backoff.ts";
import { clearFanSpendCache } from "../sync/fan-spend.ts";
import { parseSignRules, signOnlyfans } from "../sync/of-sign.ts";
import type { ReadSql } from "../sync/store.ts";
import { blockedVisibleSpend, canReadFanSpend, runVisibleFanSpend, spendReadsBlocked } from "../sync/visible-spend.ts";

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

test("readVisibleFanSpendView no llama si no hay permiso, hay pausa o la sesión está rechazada", () => {
  assert.equal(canReadFanSpend("owner", []), true);
  assert.equal(canReadFanSpend("member", ["mensajes"]), true);
  assert.equal(canReadFanSpend("member", []), false);
  assert.equal(spendReadsBlocked({ sessionRejected: true, identityState: "verified" }), true);
  assert.equal(spendReadsBlocked({ sessionRejected: false, identityState: "mismatch" }), true);
  assert.equal(spendReadsBlocked({ sessionRejected: false, identityState: "verified" }), false);
  assert.equal(blockedVisibleSpend(null, false, NOW), null);
  const paused = blockedVisibleSpend(NOW + 4_000, false, NOW);
  assert.equal(paused?.blocked, true);
  assert.equal(paused?.retryAfterMs, 4_000);
  assert.equal(blockedVisibleSpend(null, true, NOW)?.retryAfterMs, 0);
  noteAccountBlock("acc-pause", "429", NOW, () => 0);
  const row = accountPause("acc-pause", NOW);
  assert.ok(row);
  assert.equal(blockedVisibleSpend(row.until, false, NOW)?.blocked, true);
  clearAccountPauses();
});

test("la lectura visible no recorre suscriptores, firma, solo pisa un null y respeta el TTL", async () => {
  if (!rules) throw new Error("reglas");
  clearFanSpendCache();
  clearAccountChatPace();
  const seen: Array<{ path: string; sign: string; userId: string; method: string; time: string }> = [];
  const waits: number[] = [];
  const writes: unknown[][] = [];
  let rejected = 0;
  let now = NOW;
  const sql: ReadSql = {
    async query(text, params) {
      if (text.startsWith("update")) {
        assert.match(text, /spent_cents is null/);
        writes.push(params ?? []);
      }
      return [];
    },
  };
  const auth = { cookie: "auth_id=42; sess=ok", userId: "42", xBc: "huella" };
  try {
    const first = await runVisibleFanSpend({
      accountId: "acc-vis",
      creatorId: "3zk7kbr",
      fanIds: ["7", "8"],
      cardIds: ["3"],
      auth,
      rules,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname + new URL(String(url)).search;
        const headers = init?.headers as Record<string, string>;
        seen.push({ path, sign: headers.sign ?? "", userId: headers["user-id"] ?? "", method: init?.method ?? "GET", time: headers.time ?? "" });
        if (path.includes("/subscriptions/subscribers")) throw new Error("la UI no debe recorrer las páginas de suscriptores");
        if (path.endsWith("/users/7")) return json(200, { id: 7, subscribedOnData: { totalSumm: 0 } });
        if (path.endsWith("/users/8")) return json(200, { id: 8, subscribedOnData: { totalSumm: 1.5 } });
        return json(200, { id: 8, name: "sin total" });
      },
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      sql,
      log: () => undefined,
      onSessionRejected: () => { rejected += 1; },
    });
    assert.equal(first.byFan["7"], 0);
    assert.equal(first.byFan["8"], 150);
    assert.equal(first.blocked, false);
    assert.deepEqual(writes, [
      ["3zk7kbr", "7", 0],
      ["3zk7kbr", "8", 150],
    ]);
    const userCall = seen.find((item) => item.path.endsWith("/users/8"));
    assert.equal(userCall?.method, "GET");
    assert.equal(userCall?.userId, "42");
    assert.equal(userCall?.sign, signOnlyfans(rules, userCall?.path ?? "", "42", Number(userCall?.time)).sign);
    assert.ok(waits.every((wait) => wait >= REQUEST_GAP_MS));
    const before = seen.length;
    const again = await runVisibleFanSpend({
      accountId: "acc-vis",
      creatorId: "3zk7kbr",
      fanIds: ["7", "8", "9"],
      cardIds: ["3"],
      auth,
      rules,
      fetch: async (url) => {
        const path = new URL(String(url)).pathname;
        seen.push({ path, sign: "", userId: "", method: "GET", time: "" });
        return json(200, { id: 9, name: "vacio" });
      },
      now: () => now,
      sleep: async () => undefined,
      sql,
      log: (line) => {
        assert.equal(line.includes("card=1"), true);
        assert.equal(line.includes("fan="), false);
      },
    });
    assert.equal(seen.length, before + 1);
    assert.equal(again.byFan["9"], null);
    const afterNull = seen.length;
    await runVisibleFanSpend({
      accountId: "acc-vis",
      creatorId: "3zk7kbr",
      fanIds: ["9"],
      auth,
      rules,
      fetch: async () => {
        seen.push({ path: "no", sign: "", userId: "", method: "GET", time: "" });
        return json(200, {});
      },
      now: () => now + 1_000,
      sleep: async () => undefined,
      sql,
    });
    assert.equal(seen.length, afterNull);
    seen.length = 0;
    writes.length = 0;
    const denied = await runVisibleFanSpend({
      accountId: "acc-401",
      creatorId: "3zk7kbr",
      fanIds: ["5"],
      auth,
      rules,
      fetch: async () => json(401, null),
      now: () => now,
      sleep: async () => undefined,
      sql,
      onSessionRejected: () => { rejected += 1; },
    });
    assert.equal(rejected, 1);
    assert.equal(writes.length, 0);
    assert.equal(denied.byFan["5"], undefined);
  } finally {
    clearFanSpendCache();
    clearAccountChatPace();
    clearAccountPauses();
  }
});

function json(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    json: async () => body,
    body: { cancel: async () => undefined },
  } as unknown as Response;
}

test("10 GET /users/{id} salen separados por REQUEST_GAP_MS y un 429 corta antes del siguiente", async () => {
  if (!rules) throw new Error("reglas");
  clearFanSpendCache();
  clearAccountChatPace();
  let now = NOW;
  const at: number[] = [];
  const sql: ReadSql = { async query() { return []; } };
  const auth = { cookie: "auth_id=42; sess=ok", userId: "42", xBc: "huella" };
  try {
    const ids = Array.from({ length: 10 }, (_, index) => String(100 + index));
    const read = await runVisibleFanSpend({
      accountId: "acc-pace",
      creatorId: "3zk7kbr",
      fanIds: ids,
      auth,
      rules,
      fetch: async (url) => {
        at.push(now);
        const id = new URL(String(url)).pathname.split("/").pop();
        return json(200, { id: Number(id), subscribedOnData: { totalSumm: 1 } });
      },
      now: () => now,
      sleep: async (ms) => { now += ms; },
      sql,
    });
    assert.equal(at.length, 10);
    assert.equal(Object.keys(read.byFan).length, 10);
    for (let index = 1; index < at.length; index += 1) {
      assert.ok(at[index]! - at[index - 1]! >= REQUEST_GAP_MS, `petición ${index} a ${at[index]! - at[index - 1]!} ms de la anterior`);
    }
    clearFanSpendCache();
    clearAccountChatPace();
    const hits: number[] = [];
    const cut = await runVisibleFanSpend({
      accountId: "acc-429",
      creatorId: "3zk7kbr",
      fanIds: ids,
      auth,
      rules,
      fetch: async () => {
        hits.push(now);
        return { status: 429, ok: false, headers: { get: () => "5" }, json: async () => null, body: { cancel: async () => undefined } } as unknown as Response;
      },
      now: () => now,
      sleep: async (ms) => { now += ms; },
      sql,
      onBlock: () => undefined,
    });
    assert.equal(hits.length, 1, "tras el 429 no sale ninguna más");
    assert.ok(cut.retryAfterMs > 0);
  } finally {
    clearFanSpendCache();
    clearAccountChatPace();
    clearAccountPauses();
  }
});

test("CDF-49: el gasto cede entre fan y fan si hay un envío esperando y no pausa la cuenta", async () => {
  if (!rules) throw new Error("reglas");
  clearFanSpendCache();
  clearAccountChatPace();
  const { withAccountApiChat, withAccountApiSend } = await import("../sync/api-list-pace.ts");
  const order: string[] = [];
  let now = NOW;
  let releaseFirst!: () => void;
  const firstHold = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let firstStarted!: () => void;
  const started = new Promise<void>((resolve) => { firstStarted = resolve; });
  const sql: ReadSql = { async query() { return []; } };
  const auth = { cookie: "auth_id=42; sess=ok", userId: "42", xBc: "huella" };
  let blocked: string | null = null;
  try {
    const spend = withAccountApiChat("acc-yield", () => runVisibleFanSpend({
      accountId: "acc-yield",
      creatorId: "3zk7kbr",
      fanIds: ["1", "2", "3"],
      auth,
      rules,
      fetch: async (url) => {
        const id = new URL(String(url)).pathname.split("/").pop() ?? "?";
        order.push(`fan${id}`);
        if (id === "1") {
          firstStarted();
          await firstHold;
        }
        return json(200, { id: Number(id), subscribedOnData: { totalSumm: 1 } });
      },
      now: () => now,
      sleep: async (ms) => { now += ms; },
      sql,
      onBlock: (reason) => { blocked = reason; },
    }));
    await started;
    const send = withAccountApiSend("acc-yield", async () => { order.push("send"); });
    releaseFirst();
    const [spent] = await Promise.all([spend, send]);
    assert.deepEqual(order, ["fan1", "send"]);
    assert.equal(spent.byFan["1"], 100);
    assert.equal(spent.byFan["2"], undefined);
    assert.equal(spent.byFan["3"], undefined);
    assert.equal(blocked, null);
    assert.equal(spent.blocked, false);
  } finally {
    releaseFirst();
    clearFanSpendCache();
    clearAccountChatPace();
  }
});
