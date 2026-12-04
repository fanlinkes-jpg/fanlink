import assert from "node:assert/strict";
import { test } from "node:test";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { awaitAccountGap, clearAccountChatPace, REQUEST_GAP_MS } from "../sync/api-list-pace.ts";
import { chatListPagePath, fetchSignedChatListPage, fetchSignedChatSearch } from "../sync/of-chat-api.ts";
import { withDirectoryNames } from "../sync/history-scroll.ts";
import type { SignRules } from "../sync/of-sign.ts";
import { parseChatList } from "../sync/chats.ts";

const rules: SignRules = {
  staticParam: "param",
  format: "1:{}:{:x}:2",
  checksumIndexes: [0, 1],
  checksumConstants: [50, 50],
  checksumConstant: 10,
  appToken: "token",
  removeHeaders: ["user-id"],
};

function state(): StorageStateFile {
  const cookie = (name: string, value: string) => ({ name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const });
  return {
    cookies: [cookie("auth_id", "42"), cookie("sess", "ok")],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

function json(body: unknown): Response {
  return {
    status: 200,
    ok: true,
    headers: { get: () => null, getSetCookie: () => [] },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const bare = (id: string) => ({ id: Number(id), withUser: { id: Number(id) }, lastMessage: { id: Number(id) * 10, text: "hola", createdAt: "2026-12-02T10:00:00.000Z", fromUser: { id: Number(id) } }, unreadMessagesCount: 0 });

test("CDF-51: el scroll pide la página por offset con skip_users=none y sin tope", async () => {
  assert.equal(chatListPagePath(120), "/api2/v2/chats?limit=20&offset=120&skip_users=none&order=recent");
  const urls: string[] = [];
  const read = await fetchSignedChatListPage(state(), {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return json({ list: Array.from({ length: 20 }, (_, i) => bare(String(500 + i))), hasMore: true });
    }) as typeof fetch,
  }, { offset: 60 });
  assert.equal(new URL(urls[0]!).searchParams.get("offset"), "60");
  assert.equal(read.threads.length, 20);
  assert.equal(read.hasMore, true);
  assert.equal(read.nextOffset, 80);
});

test("CDF-51: la búsqueda completa nombres con /users/list si llegan sin user", async () => {
  const urls: string[] = [];
  let gaps = 0;
  const read = await fetchSignedChatSearch(state(), {
    rules,
    now: () => 1_700_000_000_000,
    usersGap: async () => { gaps += 1; },
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/users/list")) return json({ "777": { id: 777, name: "Reyes", username: "u506182296" } });
      return json({ list: [bare("777")], hasMore: false });
    }) as typeof fetch,
  }, { query: "reyes" });
  assert.equal(gaps, 1);
  assert.equal(urls.some((url) => url.includes("/users/list")), true);
  const row = read.threads.find((thread) => thread.fanKey === "777");
  assert.equal(row?.fanName, "Reyes");
  assert.equal(row?.fanHandle, "u506182296");
});

test("CDF-51: withDirectoryNames no pisa nombres que ya vienen", async () => {
  const threads = parseChatList({ list: [bare("1"), { ...bare("2"), withUser: { id: 2, name: "Ya", username: "ya" } }] }, "42");
  const filled = await withDirectoryNames(threads, [JSON.stringify({ "1": { id: 1, name: "Uno", username: "uno" }, "2": { id: 2, name: "Otro", username: "otro" } })], 0);
  assert.equal(filled.find((t) => t.fanKey === "1")?.fanName, "Uno");
  assert.equal(filled.find((t) => t.fanKey === "2")?.fanName, "Ya");
});

test("CDF-49: el primer GET de fetchSignedChatSearch espera el hueco de 1,5 s", async () => {
  clearAccountChatPace();
  let now = 1_000_000;
  const waits: number[] = [];
  const urls: string[] = [];
  await awaitAccountGap("acc-search", () => now, async () => undefined);
  const read = await fetchSignedChatSearch(state(), {
    rules,
    now: () => now,
    accountId: "acc-search",
    sleep: async (ms) => { waits.push(ms); now += ms; },
    fetch: (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return json({ list: [bare("1")], hasMore: false });
    }) as typeof fetch,
  }, { query: "reyes" });
  assert.deepEqual(waits, [REQUEST_GAP_MS]);
  assert.ok(urls.some((url) => url.includes("/chats")), urls.join(" "));
  assert.equal(read.threads[0]?.fanKey, "1");
  clearAccountChatPace();
});

test("la búsqueda de la lupa sigue por offset mientras OnlyFans dice que hay más", async () => {
  const offsets: string[] = [];
  const read = await fetchSignedChatSearch(state(), {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.includes("/users/list")) return json({});
      const offset = url.searchParams.get("offset") ?? "";
      offsets.push(offset);
      const start = Number(offset);
      const list = Array.from({ length: 10 }, (_, i) => bare(String(100 + start + i)));
      return json({ list, hasMore: start < 20 });
    }) as typeof fetch,
  }, { query: "ana" });
  assert.deepEqual(offsets, ["0", "10", "20"]);
  assert.equal(read.threads.length, 30);
  assert.equal(read.hasMore, false);
});

test("la búsqueda se corta a las cinco páginas de diez y avisa que hay más", async () => {
  const offsets: string[] = [];
  const read = await fetchSignedChatSearch(state(), {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const offset = url.searchParams.get("offset") ?? "";
      offsets.push(offset);
      const start = Number(offset);
      const list = Array.from({ length: 10 }, (_, i) => bare(String(200 + start + i)));
      return json({ list, hasMore: true });
    }) as typeof fetch,
  }, { query: "ana" });
  assert.deepEqual(offsets, ["0", "10", "20", "30", "40"]);
  assert.equal(read.threads.length, 50);
  assert.equal(read.hasMore, true);
});

test("si la red se corta en una página posterior, la búsqueda conserva las anteriores", async () => {
  const read = await fetchSignedChatSearch(state(), {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.includes("/users/list")) return json({});
      const offset = url.searchParams.get("offset") ?? "0";
      if (offset !== "0") throw new Error("fetch failed");
      const list = Array.from({ length: 10 }, (_, i) => bare(String(300 + i)));
      return json({ list, hasMore: true });
    }) as typeof fetch,
  }, { query: "ana" });
  assert.equal(read.threads.length, 10);
  assert.equal(read.hasMore, true);
  assert.equal(read.reason, "No se pudo leer.");
});

test("la búsqueda pide la ficha del fan si /users/list no trae su nombre (captura «Fan / Sin datos»)", async () => {
  const urls: string[] = [];
  const read = await fetchSignedChatSearch(state(), {
    rules,
    now: () => 1_700_000_000_000,
    usersGap: async () => undefined,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/users/list")) return json({});
      if (url.endsWith("/api2/v2/users/777")) return json({ id: 777, name: "Andresy", username: "andresy_fan" });
      return json({ list: [bare("777")], hasMore: false });
    }) as typeof fetch,
  }, { query: "andresy" });
  const row = read.threads.find((thread) => thread.fanKey === "777");
  assert.equal(row?.fanName, "Andresy");
  assert.equal(row?.fanHandle, "andresy_fan");
  assert.equal(urls.some((url) => url.endsWith("/api2/v2/users/777")), true);
});

test("la búsqueda también completa el nombre si /users/list falla con error de red", async () => {
  const read = await fetchSignedChatSearch(state(), {
    rules,
    now: () => 1_700_000_000_000,
    usersGap: async () => undefined,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/users/list")) throw new Error("fetch failed");
      if (url.endsWith("/api2/v2/users/777")) return json({ id: 777, name: "Andresy", username: "andresy_fan" });
      return json({ list: [bare("777")], hasMore: false });
    }) as typeof fetch,
  }, { query: "andresy" });
  assert.equal(read.threads[0]?.fanName, "Andresy");
});

test("la búsqueda no pide más de cinco fichas sueltas por página", async () => {
  let cards = 0;
  await fetchSignedChatSearch(state(), {
    rules,
    now: () => 1_700_000_000_000,
    usersGap: async () => undefined,
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.includes("/users/list")) return json({});
      if (/\/users\/\d+$/.test(url.pathname)) { cards += 1; return json({}); }
      return json({ list: Array.from({ length: 10 }, (_, i) => bare(String(900 + i))), hasMore: false });
    }) as typeof fetch,
  }, { query: "ana" });
  assert.equal(cards, 5);
});
