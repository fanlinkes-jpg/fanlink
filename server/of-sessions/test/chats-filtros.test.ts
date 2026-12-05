import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { clearAccountChatPace } from "../sync/api-list-pace.ts";
import { accountPause, clearAccountPauses } from "../sync/backoff.ts";
import { clearUnreadMarks, listChats, saveChatRead } from "../sync/chat-store.ts";
import { mergeThreads, parseChatList } from "../sync/chats.ts";
import { signedHeaders } from "../sync/of-chat-api.ts";
import { clearMarkReadJobs, MARK_ALL_READ_PATH, MARK_SELECTION_MAX, markAllChatsRead, markAllReadGate, markChatsSelection } from "../sync/mark-read.ts";
import { parseSignRules, signOnlyfans } from "../sync/of-sign.ts";
import { bindSignedViews, markChatsReadView } from "../sync/signed-views.ts";
import type { ReadSql } from "../sync/store.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SECRET = "sess-filtros-secret";
const TIME = 1_700_000_000_000;

test("la lista de OnlyFans trae isMutedNotifications y withUser.isPerformer; sin el campo es null, no false", () => {
  const rows = parseChatList({
    list: [
      { withUser: { id: 11, username: "creadora_a", name: "A", isPerformer: true }, isMutedNotifications: true, unreadMessagesCount: 0, lastMessage: { text: "hola", createdAt: "2026-12-05T10:00:00Z" } },
      { withUser: { id: 12, username: "fan_b", name: "B", isPerformer: false }, isMutedNotifications: false, unreadMessagesCount: 1, lastMessage: { text: "ey", createdAt: "2026-12-05T09:00:00Z" } },
      { withUser: { id: 13, username: "fan_c", name: "C" }, unreadMessagesCount: 2, lastMessage: { text: "yo", createdAt: "2026-12-05T08:00:00Z" } },
      { withUser: { id: 14, username: "fan_d", name: "D", isPerformer: "yes" }, isMutedNotifications: 1, unreadMessagesCount: 0, lastMessage: { text: "d", createdAt: "2026-12-05T07:00:00Z" } },
    ],
  }, "99");
  const by = (key: string) => rows.find((row) => row.threadKey === key);
  assert.deepEqual([by("11")?.notificationsMuted, by("11")?.withCreator], [true, true]);
  assert.deepEqual([by("12")?.notificationsMuted, by("12")?.withCreator], [false, false]);
  assert.deepEqual([by("13")?.notificationsMuted, by("13")?.withCreator], [null, null]);
  assert.deepEqual([by("14")?.notificationsMuted, by("14")?.withCreator], [null, null], "un valor que no es booleano no se toma por sí ni por no");
});

test("al juntar dos lecturas del mismo hilo no se pierde el dato de silenciado ni el de creadora", () => {
  const base = { threadKey: "11", fanKey: "11", fanHandle: null, fanName: null, lastMessageAt: "2026-12-05T10:00:00Z", excerpt: null, unread: 0, lastFromUserId: null, lastFromFan: null, spentCents: null, subscribesCents: null, tipsCents: null, postsCents: null, messagesCents: null, avatarUrl: null, online: null, subPriceCents: null, subExpiresAt: null, renewAuto: null };
  const merged = mergeThreads(
    [{ ...base, notificationsMuted: true, withCreator: true }],
    [{ ...base, lastMessageAt: "2026-12-05T11:00:00Z", notificationsMuted: null, withCreator: null }],
  );
  assert.equal(merged[0]?.notificationsMuted, true);
  assert.equal(merged[0]?.withCreator, true);
});

test("la base guarda silenciado y creadora, y un dato que no vino no borra el que había", async () => {
  const { pg, sql } = await freshDb();
  try {
    const first = { threads: [thread("11", { notificationsMuted: true, withCreator: true }), thread("12", { notificationsMuted: false, withCreator: false }), thread("13", {})], messages: [], reason: null, jsonPaths: [], list: "full" as const };
    await saveChatRead(sql, "c1", first as never, new Date("2026-12-05T10:00:00Z"));
    let stored = (await listChats(sql, ["c1"], { messages: "none" })).threads;
    const flags = (key: string) => [stored.find((row) => row.threadKey === key)?.notificationsMuted, stored.find((row) => row.threadKey === key)?.withCreator];
    assert.deepEqual(flags("11"), [true, true]);
    assert.deepEqual(flags("12"), [false, false]);
    assert.deepEqual(flags("13"), [null, null]);
    // Una lista que no trae el campo (null) no pisa lo guardado; una que lo trae sí lo cambia.
    const again = { ...first, threads: [thread("11", {}), thread("12", { notificationsMuted: true }), thread("13", { withCreator: true })] };
    await saveChatRead(sql, "c1", again as never, new Date("2026-12-05T10:05:00Z"));
    stored = (await listChats(sql, ["c1"], { messages: "none" })).threads;
    assert.deepEqual(flags("11"), [true, true]);
    assert.deepEqual(flags("12"), [true, false]);
    assert.deepEqual(flags("13"), [null, true]);
  } finally {
    await pg.close();
  }
});

test("sin la migración 0093 la lista y el guardado siguen funcionando", async () => {
  const { pg, sql } = await freshDb();
  try {
    await pg.exec("alter table of_chat_thread drop column notifications_muted; alter table of_chat_thread drop column with_creator;");
    await saveChatRead(sql, "c1", { threads: [thread("11", { notificationsMuted: true, withCreator: true })], messages: [], reason: null, jsonPaths: [], list: "full" } as never, new Date("2026-12-05T10:00:00Z"));
    const stored = (await listChats(sql, ["c1"], { messages: "none" })).threads;
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.notificationsMuted, null);
    assert.equal(stored[0]?.withCreator, null);
  } finally {
    await pg.close();
  }
});

test("marcar todo como leído exige el flag y que la cuenta esté en la lista, sin comodín", () => {
  assert.equal(markAllReadGate(undefined, "ftzpx7r", "ftzpx7r").allowed, false);
  assert.equal(markAllReadGate("false", "ftzpx7r", "ftzpx7r").allowed, false);
  assert.equal(markAllReadGate("true", undefined, "ftzpx7r").allowed, false);
  assert.equal(markAllReadGate("true", "", "ftzpx7r").allowed, false);
  assert.equal(markAllReadGate("true", "*", "ftzpx7r").allowed, false);
  assert.equal(markAllReadGate("true", "otra", "ftzpx7r").allowed, false);
  assert.equal(markAllReadGate("true", "ftzpx7r", "ftzpx7r").allowed, true);
  assert.equal(markAllReadGate("true", " otra , ftzpx7r ", "ftzpx7r").allowed, true);
  assert.equal(markAllReadGate("true", "ftzpx7r", "otra").allowed, false);
});

test("marcar todo: un POST firmado sin cuerpo, solo con success:true se pone a 0 y solo en esa creadora", async () => {
  const rules = rulesOf();
  const auth = authOf();
  const calls: Array<{ url: string; method: string | undefined; body: unknown; sign: string }> = [];
  const logs: string[] = [];
  const updates: unknown[][] = [];
  const sql = markSql(updates, ["101", "102"]);
  const fetchImpl: typeof fetch = async (url, init) => {
    const headers = init?.headers as Record<string, string>;
    calls.push({ url: String(url), method: init?.method, body: init?.body, sign: headers.sign ?? "" });
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };
  try {
    const result = await markAllChatsRead(markAllInput(sql, fetchImpl, logs, rules, auth));
    assert.deepEqual(result, { done: true, status: 200, cleared: 2 });
    assert.equal(MARK_ALL_READ_PATH, "/api2/v2/chats/mark-as-read");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://onlyfans.com/api2/v2/chats/mark-as-read");
    assert.equal(calls[0]?.method, "POST");
    assert.equal(calls[0]?.body, undefined);
    assert.equal(calls[0]?.sign, signOnlyfans(rules, MARK_ALL_READ_PATH, "42", TIME).sign);
    assert.equal(calls[0]?.sign, signedHeaders(rules, MARK_ALL_READ_PATH, auth, TIME).sign);
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0], ["ftzpx7r"], "solo la creadora de la petición");
    assert.deepEqual(logs, ["[fanlink:chat] creator=ftzpx7r ruta=mark-all-read status=200 confirmado=si"]);
    assert.equal(logs.join("").includes(SECRET), false);
    assert.equal(logs.join("").includes(calls[0]?.sign ?? "sign"), false);
  } finally {
    reset();
  }
});

test("marcar todo sobre la base real deja a 0 solo los hilos de esa creadora", async () => {
  const { pg, sql } = await freshDb();
  try {
    const read = (key: string, unread: number) => ({ threads: [thread(key, { unread })], messages: [], reason: null, jsonPaths: [], list: "full" as const });
    await saveChatRead(sql, "ftzpx7r", read("1", 3) as never, new Date("2026-12-05T10:00:00Z"));
    await saveChatRead(sql, "ftzpx7r", read("2", 0) as never, new Date("2026-12-05T10:00:01Z"));
    await saveChatRead(sql, "otra", read("3", 5) as never, new Date("2026-12-05T10:00:02Z"));
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ success: true }), { status: 200 });
    const result = await markAllChatsRead(markAllInput(sql, fetchImpl, [], rulesOf(), authOf()));
    assert.deepEqual(result, { done: true, status: 200, cleared: 1 });
    const unread = async (creator: string) => (await listChats(sql, [creator], { messages: "none" })).threads.map((row) => `${row.threadKey}:${row.unread}`).sort();
    assert.deepEqual(await unread("ftzpx7r"), ["1:0", "2:0"]);
    assert.deepEqual(await unread("otra"), ["3:5"]);
  } finally {
    reset();
    await pg.close();
  }
});

test("marcar todo apagado o con otra cuenta no manda nada", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (url) => {
    calls.push(String(url));
    return new Response("{}", { status: 200 });
  };
  try {
    for (const gate of [{ flag: undefined, allowlist: "ftzpx7r" }, { flag: "true", allowlist: "" }, { flag: "true", allowlist: "3zk7kbr" }]) {
      const result = await markAllChatsRead({ ...markAllInput(markSql([], []), fetchImpl, [], rulesOf(), authOf()), ...gate });
      assert.deepEqual(result, { done: false, status: null, cleared: 0 });
    }
    assert.deepEqual(calls, []);
  } finally {
    reset();
  }
});

test("marcar todo: un 200 sin success, un 5xx o un corte no ponen nada a 0", async () => {
  const cases: Array<() => Response | Promise<Response>> = [
    () => new Response(JSON.stringify({ success: false }), { status: 200 }),
    () => new Response("no es json", { status: 200 }),
    () => new Response("{}", { status: 200 }),
    () => new Response("", { status: 500 }),
    () => { throw new Error("red"); },
  ];
  for (const respond of cases) {
    const updates: unknown[][] = [];
    try {
      const fetchImpl: typeof fetch = async () => respond();
      const result = await markAllChatsRead(markAllInput(markSql(updates, ["1"]), fetchImpl, [], rulesOf(), authOf()));
      assert.equal(result.done, false);
      assert.equal(result.cleared, 0);
      assert.equal(updates.length, 0);
    } finally {
      reset();
    }
  }
});

test("marcar todo: un 429 pausa la cuenta y un 401 deja la sesión rechazada", async () => {
  try {
    let rejected = 0;
    const live = { now: () => Date.now() };
    const throttled: typeof fetch = async () => new Response("", { status: 429, headers: { "retry-after": "30" } });
    const first = await markAllChatsRead({ ...markAllInput(markSql([], ["1"]), throttled, [], rulesOf(), authOf()), ...live, onSessionRejected: () => { rejected += 1; } });
    assert.equal(first.done, false);
    assert.equal(first.status, 429);
    assert.ok(accountPause("acc-1"));
    assert.equal(rejected, 0);
    clearAccountPauses();
    clearMarkReadJobs();
    const expired: typeof fetch = async () => new Response("", { status: 401 });
    const second = await markAllChatsRead({ ...markAllInput(markSql([], ["1"]), expired, [], rulesOf(), authOf()), ...live, onSessionRejected: () => { rejected += 1; } });
    assert.equal(second.status, 401);
    assert.equal(rejected, 1);
    assert.ok(accountPause("acc-1"));
  } finally {
    reset();
  }
});

test("dos «marcar todo» a la vez mandan un solo POST", async () => {
  let posts = 0;
  const fetchImpl: typeof fetch = async () => {
    posts += 1;
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };
  try {
    const input = markAllInput(markSql([], ["1"]), fetchImpl, [], rulesOf(), authOf());
    const [one, two] = await Promise.all([markAllChatsRead(input), markAllChatsRead(input)]);
    assert.equal(posts, 1);
    assert.equal(one.done, true);
    assert.equal(two.done, true);
  } finally {
    reset();
  }
});

test("selección: quita repetidos y claves raras, cuenta marcados, saltados y fallos", async () => {
  const seen: string[] = [];
  const result = await markChatsSelection({
    threadKeys: ["10", "10", "mark-as-read", "../x", "11", "12", "13"],
    paused: () => false,
    mark: async (key) => {
      seen.push(key);
      if (key === "11") return { posted: false, status: null };
      if (key === "12") return { posted: true, status: 500 };
      return { posted: true, status: 200 };
    },
  });
  assert.deepEqual(seen, ["10", "11", "12", "13"]);
  assert.deepEqual(result, { marked: 2, skipped: 1, failed: 1, stoppedBy: null });
});

test("selección: tope de chats por vez y corte en cuanto la cuenta se pausa", async () => {
  const many = Array.from({ length: MARK_SELECTION_MAX + 5 }, (_, i) => String(1000 + i));
  const seen: string[] = [];
  const capped = await markChatsSelection({ threadKeys: many, paused: () => false, mark: async (key) => { seen.push(key); return { posted: true, status: 200 }; } });
  assert.equal(seen.length, MARK_SELECTION_MAX);
  assert.deepEqual(capped, { marked: MARK_SELECTION_MAX, skipped: 5, failed: 0, stoppedBy: "limit" });
  let paused = false;
  const cut = await markChatsSelection({
    threadKeys: ["1", "2", "3", "4"],
    paused: () => paused,
    mark: async (key) => {
      if (key === "2") paused = true;
      return { posted: true, status: key === "2" ? 429 : 200 };
    },
  });
  assert.deepEqual(cut, { marked: 1, skipped: 2, failed: 1, stoppedBy: "pause" });
});

function reset() {
  clearMarkReadJobs();
  clearUnreadMarks();
  clearAccountPauses();
  clearAccountChatPace();
}

function thread(key: string, extra: Record<string, unknown>) {
  return { threadKey: key, fanKey: key, fanHandle: null, fanName: `Fan ${key}`, lastMessageAt: "2026-12-05T10:00:00.000Z", excerpt: "hola", unread: 0, lastFromFan: true, spentCents: null, subscribesCents: null, tipsCents: null, postsCents: null, messagesCents: null, avatarUrl: null, online: null, subPriceCents: null, subExpiresAt: null, renewAuto: null, ...extra };
}

function rulesOf() {
  const rules = parseSignRules({
    static_param: "param",
    format: "1:{}:{:x}:2",
    checksum_indexes: [0, 1],
    checksum_constants: [4, 6],
    checksum_constant: 10,
    app_token: "token",
    remove_headers: ["user-id"],
  });
  if (!rules) throw new Error("reglas");
  return rules;
}

function authOf() {
  return { cookie: `auth_id=42; sess=${SECRET}`, userId: "42", xBc: "huella" };
}

function markAllInput(sql: ReadSql, fetchImpl: typeof fetch, logs: string[], rules: ReturnType<typeof rulesOf>, auth: { cookie: string; userId: string; xBc: string }) {
  return {
    accountId: "acc-1",
    creatorId: "ftzpx7r",
    flag: "true" as string | undefined,
    allowlist: "ftzpx7r" as string | undefined,
    sql,
    fetch: fetchImpl,
    now: () => TIME,
    sleep: async () => undefined,
    rules,
    auth,
    log: (line: string) => logs.push(line),
  };
}

function markSql(updates: unknown[][], cleared: string[]): ReadSql {
  return {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      if (text.startsWith("update")) {
        updates.push(params ?? []);
        return cleared.map((thread_key) => ({ thread_key })) as T[];
      }
      return [];
    },
  };
}

async function freshDb(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  const dir = path.join(root, "migrations");
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort()) {
    await pg.exec(await readFile(path.join(dir, file), "utf8"));
  }
  const sql: ReadSql = { query: async (text, params) => (await pg.query(text, params)).rows as never };
  return { pg, sql };
}

test("marcar una selección: una cuenta fuera de FANLINK_MARK_ALL_READ_ACCOUNTS no abre sesión ni escribe en OnlyFans", async () => {
  const saved = { flag: process.env.FANLINK_CHAT_MARK_READ, send: process.env.FANLINK_SEND_ALLOW_ACCOUNTS, all: process.env.FANLINK_MARK_ALL_READ_ACCOUNTS };
  const previousFetch = globalThis.fetch;
  let opened = 0;
  let wrote = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes("onlyfans.com")) wrote += 1;
    return new Response("no", { status: 500 });
  }) as typeof fetch;
  bindSignedViews({
    accessFor: async (userId) => ({ userId, role: "owner", perms: [], creatorIds: [] }),
    sessions: async () => {
      opened += 1;
      return { listAccounts: async () => [] } as never;
    },
    sql: async () => {
      opened += 1;
      throw new Error("no sql");
    },
  });
  try {
    process.env.FANLINK_CHAT_MARK_READ = "true";
    // La cuenta sí puede abrir chats (lista de envío) pero no está en la de marcar todo.
    process.env.FANLINK_SEND_ALLOW_ACCOUNTS = "ftzpx7r,3zk7kbr";
    process.env.FANLINK_MARK_ALL_READ_ACCOUNTS = "otra123";
    const out = await markChatsReadView("dueña", { creatorId: "ftzpx7r", threadKeys: ["12345", "67890"] });
    assert.equal(out.ok, false);
    assert.equal(out.marked, 0);
    assert.match(out.reason ?? "", /no está activo/);
    assert.equal(opened, 0, "no tocó ni la sesión ni la base");
    assert.equal(wrote, 0, "no mandó nada a OnlyFans");
    // Sin lista de cuentas tampoco, y "*" no es comodín.
    for (const all of ["", "*"]) {
      process.env.FANLINK_MARK_ALL_READ_ACCOUNTS = all;
      const again = await markChatsReadView("dueña", { creatorId: "ftzpx7r", threadKeys: ["12345"] });
      assert.equal(again.ok, false);
    }
    assert.equal(opened, 0);
    assert.equal(wrote, 0);
    // Control: con la cuenta en la lista pasa la puerta y llega a abrir la sesión.
    process.env.FANLINK_MARK_ALL_READ_ACCOUNTS = "ftzpx7r";
    const allowed = await markChatsReadView("dueña", { creatorId: "ftzpx7r", threadKeys: ["12345"] });
    assert.equal(allowed.reason, "Esta cuenta no está conectada.");
    assert.equal(opened, 1);
  } finally {
    globalThis.fetch = previousFetch;
    for (const [name, value] of [["FANLINK_CHAT_MARK_READ", saved.flag], ["FANLINK_SEND_ALLOW_ACCOUNTS", saved.send], ["FANLINK_MARK_ALL_READ_ACCOUNTS", saved.all]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
