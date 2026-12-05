import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { accountApiYieldWaiting, awaitAccountGap, clearAccountChatPace, REQUEST_GAP_MS, withAccountApiChat, withAccountApiSend } from "../sync/api-list-pace.ts";
import { fetchSignedChats, fetchSignedChatSearch } from "../sync/of-chat-api.ts";
import { runVisibleFanSpend, yieldRetryMs } from "../sync/visible-spend.ts";
import { deliverPpvPost, SEND_POST_TIMEOUT_MS } from "../send/ppv-api.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { SignRules } from "../sync/of-sign.ts";

// Sin probar contra OnlyFans: respuestas inventadas con la forma que ya lee el código.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RULES: SignRules = {
  staticParam: "param",
  format: "1:{}:{:x}:2",
  checksumIndexes: [0, 1],
  checksumConstants: [5, 5],
  checksumConstant: 10,
  appToken: "token",
  removeHeaders: ["user-id"],
} as unknown as SignRules;
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

let keep: ReturnType<typeof setInterval> | undefined;
before(() => { keep = setInterval(() => undefined, 1000); });
after(() => { if (keep) clearInterval(keep); });

function state(): StorageStateFile {
  return {
    cookies: [
      { name: "auth_id", value: "42", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
      { name: "sess", value: "ok", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
    ],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

test("el buscador espera el hueco de 1,5 s de la cuenta antes de su primer GET", async () => {
  clearAccountChatPace();
  let now = 5_000_000;
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); now += ms; };
  // Una petición anterior de la cuenta acaba de salir.
  await awaitAccountGap("acc-search", () => now, sleep);
  waits.length = 0;
  const calls: number[] = [];
  const read = await fetchSignedChatSearch(state(), {
    fetch: (async () => { calls.push(now); return Response.json({ list: [], hasMore: false }); }) as typeof fetch,
    now: () => now,
    rules: RULES,
    accountId: "acc-search",
    sleep,
  }, { query: "ana" });
  assert.equal(read.status, 200);
  assert.deepEqual(waits, [REQUEST_GAP_MS], "el GET de la lupa espera el hueco");
  assert.equal(calls.length, 1);
  clearAccountChatPace();
});

test("el buscador va por la cola de chat con la cuenta y el sleep puestos (cableado)", async () => {
  const source = await readFile(path.join(root, "server/of-sessions/sync/signed-views.ts"), "utf8");
  const call = source.slice(source.indexOf("withAccountApiChat(account.id, () => fetchSignedChatSearch"));
  assert.ok(call.startsWith("withAccountApiChat"), "la lupa usa withAccountApiChat");
  const block = call.slice(0, call.indexOf("{ query: input.query"));
  assert.match(block, /accountId: account\.id/);
  assert.match(block, /\bsleep,/);
  assert.match(block, /usersGap: \(\) => awaitAccountGap/);
});

test("la lectura de hilos suelta el turno entre hilo e hilo si hay un envío esperando", async () => {
  const urls: string[] = [];
  let yieldAfter = 1;
  const read = await fetchSignedChats(state(), {
    fetch: (async (input: RequestInfo | URL) => { urls.push(String(input)); return Response.json({ list: [], hasMore: false }); }) as typeof fetch,
    now: () => 6_000_000,
    rules: RULES,
    shouldYield: () => urls.length >= yieldAfter,
  }, { openThreadKeys: ["11", "22", "33"], list: "full", messages: "open", messagePageCap: 1 });
  assert.equal(urls.length, 1, "solo se lee el primer hilo");
  assert.equal(read.yielded, true);
  assert.equal(read.retryAfterMs, 0);
  assert.equal(read.sessionRejected, false);
  assert.equal(read.signatureRejected, false);
  // Sin envío esperando se leen los tres hilos y la lista, y no hay `yielded`.
  urls.length = 0;
  yieldAfter = Number.POSITIVE_INFINITY;
  const full = await fetchSignedChats(state(), {
    fetch: (async (input: RequestInfo | URL) => { urls.push(String(input)); return Response.json({ list: [], hasMore: false }); }) as typeof fetch,
    now: () => 6_000_000,
    rules: RULES,
    shouldYield: () => urls.length >= yieldAfter,
  }, { openThreadKeys: ["11", "22", "33"], list: "head", messages: "open", messagePageCap: 1 });
  assert.equal(urls.filter((url) => url.includes("/messages")).length, 3);
  assert.equal(urls.some((url) => url.includes("/chats?")), true);
  assert.equal(full.yielded, undefined);
});

test("un envío que llega a mitad de un pullList sale antes del siguiente hilo", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let send: Promise<unknown> | undefined;
  const pull = withAccountApiChat("acc-pull", async () => {
    for (const thread of ["h1", "h2", "h3", "h4", "h5"]) {
      if (accountApiYieldWaiting("acc-pull")) { order.push("cede"); return; }
      order.push(thread);
      if (thread === "h2") send = withAccountApiSend("acc-pull", async () => { order.push("send"); });
      await tick(5);
    }
  });
  await pull;
  await send;
  assert.deepEqual(order, ["h1", "h2", "cede", "send"]);
  clearAccountChatPace();
});

test("el gasto visible que cede devuelve un reintento de 1,5 a 3 s y no pide nada", async () => {
  assert.equal(yieldRetryMs(0), 1_500);
  assert.equal(yieldRetryMs(1), 3_000);
  assert.equal(yieldRetryMs(0.5), 2_250);
  assert.equal(yieldRetryMs(Number.NaN), 1_500);
  clearAccountChatPace();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const blocker = withAccountApiChat("acc-spend", () => gate);
  await tick();
  const send = withAccountApiSend("acc-spend", async () => undefined);
  let fetched = 0;
  const result = await runVisibleFanSpend({
    accountId: "acc-spend",
    creatorId: "3zk7kbr",
    fanIds: ["123"],
    auth: { cookie: "a=b", userId: "42", xBc: "huella" },
    rules: RULES,
    fetch: (async () => { fetched += 1; return Response.json({}); }) as typeof fetch,
    now: () => 7_000_000,
    sleep: async () => undefined,
    sql: { query: async () => [] },
    random: () => 0,
  });
  assert.equal(fetched, 0);
  assert.equal(result.retryAfterMs, 1_500);
  assert.deepEqual(result.byFan, {});
  const late = await runVisibleFanSpend({
    accountId: "acc-spend", creatorId: "3zk7kbr", fanIds: ["123"], auth: { cookie: "a=b", userId: "42", xBc: "huella" }, rules: RULES,
    fetch: (async () => Response.json({})) as typeof fetch, now: () => 7_000_000, sleep: async () => undefined, sql: { query: async () => [] }, random: () => 1,
  });
  assert.equal(late.retryAfterMs, 3_000);
  release();
  await Promise.all([blocker, send]);
  clearAccountChatPace();
});

test("un POST de envío que se agota queda «Pendiente de confirmar» y no se reintenta", async () => {
  assert.ok(SEND_POST_TIMEOUT_MS > 0 && SEND_POST_TIMEOUT_MS < 45_000);
  let posts = 0;
  const done = await deliverPpvPost({
    fanId: "123",
    text: "hola",
    priceCents: 500,
    mediaIds: ["1"],
    previewIds: [],
    dryRun: false,
    request: async () => {
      posts += 1;
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },
  });
  assert.equal(done.reason, "Pendiente de confirmar");
  assert.equal(done.messageId, null);
  assert.equal(posts, 1);
});

test("el runtime pone el tope a los dos POST de envío y pasa lo del chatter al carril chat (cableado)", async () => {
  const source = await readFile(path.join(root, "src/lib/of-sessions-runtime.server.ts"), "utf8");
  assert.equal(source.split("signal: AbortSignal.timeout(SEND_POST_TIMEOUT_MS)").length - 1, 2);
  for (const call of ["fetchSignedOnlineFans", "fetchOfLists", "writeFanList", "writeMessageAction", "readReportReasons"]) {
    assert.match(source, new RegExp(`withAccountApiChat\\(account\\.id, \\(\\) => ${call}`), call);
    assert.doesNotMatch(source, new RegExp(`withAccountApiUi\\(account\\.id, \\(\\) => ${call}`), call);
  }
});
