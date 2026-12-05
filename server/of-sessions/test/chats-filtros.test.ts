import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { listChats, saveChatRead } from "../sync/chat-store.ts";
import { mergeThreads, parseChatList } from "../sync/chats.ts";
import { MARK_SELECTION_MAX, markChatsSelection, markSelectionAccounts, markSelectionGate } from "../sync/mark-read.ts";
import { WorkspaceAccessError } from "../../../src/lib/access-policy.ts";
import { bindSignedViews, markChatsReadView } from "../sync/signed-views.ts";
import type { ReadSql } from "../sync/store.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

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

test("marcar una selección: con el flag vale para todas las cuentas; la lista solo restringe si se define", () => {
  // Sin lista, vacía o con comodín: cualquier cuenta.
  for (const open of [undefined, "", "  ", ",", "*"]) {
    assert.equal(markSelectionGate("true", open, "ftzpx7r").allowed, true, `lista ${JSON.stringify(open)}`);
    assert.equal(markSelectionGate("true", open, "3zk7kbr").allowed, true);
  }
  // Con lista, solo esas creadoras.
  assert.equal(markSelectionGate("true", "ftzpx7r", "ftzpx7r").allowed, true);
  assert.equal(markSelectionGate("true", " otra , ftzpx7r ", "ftzpx7r").allowed, true);
  assert.equal(markSelectionGate("true", "otra", "ftzpx7r").allowed, false);
  // Sin el flag, nada, tenga o no lista.
  for (const flag of [undefined, "", "false", "TRUE", "1"]) {
    assert.equal(markSelectionGate(flag, undefined, "ftzpx7r").allowed, false);
    assert.equal(markSelectionGate(flag, "ftzpx7r", "ftzpx7r").allowed, false);
  }
  // Nombre nuevo y nombre antiguo; si están las dos manda la nueva.
  assert.equal(markSelectionAccounts({ FANLINK_CHAT_MARK_READ_ACCOUNTS: "a" }), "a");
  assert.equal(markSelectionAccounts({ FANLINK_MARK_ALL_READ_ACCOUNTS: "b" }), "b");
  assert.equal(markSelectionAccounts({ FANLINK_CHAT_MARK_READ_ACCOUNTS: "a", FANLINK_MARK_ALL_READ_ACCOUNTS: "b" }), "a");
  assert.equal(markSelectionAccounts({ FANLINK_CHAT_MARK_READ_ACCOUNTS: "", FANLINK_MARK_ALL_READ_ACCOUNTS: "b" }), "");
  assert.equal(markSelectionAccounts({}), undefined);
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

function thread(key: string, extra: Record<string, unknown>) {
  return { threadKey: key, fanKey: key, fanHandle: null, fanName: `Fan ${key}`, lastMessageAt: "2026-12-05T10:00:00.000Z", excerpt: "hola", unread: 0, lastFromFan: true, spentCents: null, subscribesCents: null, tipsCents: null, postsCents: null, messagesCents: null, avatarUrl: null, online: null, subPriceCents: null, subExpiresAt: null, renewAuto: null, ...extra };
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

const ENV_NAMES = ["FANLINK_CHAT_MARK_READ", "FANLINK_SEND_ALLOW_ACCOUNTS", "FANLINK_CHAT_MARK_READ_ACCOUNTS", "FANLINK_MARK_ALL_READ_ACCOUNTS"] as const;

/** Ejecuta `run` con un OnlyFans y una sesión de mentira que cuentan cuántas veces se tocan, y devuelve los contadores. */
async function withMarkWorld(access: { role: "owner" | "member"; perms: string[]; creatorIds: string[] }, accounts: Array<{ creatorId: string }>, run: (probe: { opened: () => number; wrote: () => number }) => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
  for (const name of ENV_NAMES) delete process.env[name];
  const previousFetch = globalThis.fetch;
  let opened = 0;
  let wrote = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes("onlyfans.com")) wrote += 1;
    return new Response("no", { status: 500 });
  }) as typeof fetch;
  bindSignedViews({
    accessFor: async (userId) => ({ userId, ...access }),
    sessions: async () => {
      opened += 1;
      return { listAccounts: async () => accounts } as never;
    },
    sql: async () => {
      opened += 1;
      throw new Error("no sql");
    },
  });
  try {
    await run({ opened: () => opened, wrote: () => wrote });
  } finally {
    globalThis.fetch = previousFetch;
    for (const name of ENV_NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

const OWNER = { role: "owner" as const, perms: [] as string[], creatorIds: [] as string[] };

test("marcar una selección: sin FANLINK_CHAT_MARK_READ no abre sesión ni escribe, tenga o no lista de cuentas", async () => {
  await withMarkWorld(OWNER, [], async (probe) => {
    process.env.FANLINK_CHAT_MARK_READ_ACCOUNTS = "ftzpx7r";
    for (const flag of [undefined, "false"]) {
      if (flag === undefined) delete process.env.FANLINK_CHAT_MARK_READ;
      else process.env.FANLINK_CHAT_MARK_READ = flag;
      const out = await markChatsReadView("dueña", { creatorId: "ftzpx7r", threadKeys: ["12345"] });
      assert.deepEqual({ ok: out.ok, marked: out.marked }, { ok: false, marked: 0 });
      assert.match(out.reason ?? "", /no está activo/);
    }
    assert.equal(probe.opened(), 0);
    assert.equal(probe.wrote(), 0);
  });
});

for (const listName of ["FANLINK_CHAT_MARK_READ_ACCOUNTS", "FANLINK_MARK_ALL_READ_ACCOUNTS"] as const) {
  test(`marcar una selección (${listName}): si la lista se define, una cuenta fuera de ella no abre sesión ni escribe en OnlyFans`, async () => {
    await withMarkWorld(OWNER, [], async (probe) => {
      process.env.FANLINK_CHAT_MARK_READ = "true";
      process.env[listName] = "otra123";
      const out = await markChatsReadView("dueña", { creatorId: "ftzpx7r", threadKeys: ["12345", "67890"] });
      assert.equal(out.ok, false);
      assert.equal(out.marked, 0);
      assert.match(out.reason ?? "", /no está activo/);
      assert.equal(probe.opened(), 0, "no tocó ni la sesión ni la base");
      assert.equal(probe.wrote(), 0, "no mandó nada a OnlyFans");
      // La que sí está en la lista pasa la puerta y llega a abrir la sesión.
      process.env[listName] = "otra123, ftzpx7r";
      const allowed = await markChatsReadView("dueña", { creatorId: "ftzpx7r", threadKeys: ["12345"] });
      assert.equal(allowed.reason, "Esta cuenta no está conectada.");
      assert.equal(probe.opened(), 1);
    });
  });
}

test("marcar una selección: sin lista de cuentas vale para cualquier creadora, y todas llegan a abrir sesión", async () => {
  await withMarkWorld(OWNER, [], async (probe) => {
    process.env.FANLINK_CHAT_MARK_READ = "true";
    // Ni FANLINK_SEND_ALLOW_ACCOUNTS ni ninguna lista: no hace falta.
    for (const creatorId of ["ftzpx7r", "3zk7kbr", "otra123"]) {
      const out = await markChatsReadView("dueña", { creatorId, threadKeys: ["12345"] });
      assert.equal(out.reason, "Esta cuenta no está conectada.", creatorId);
    }
    assert.equal(probe.opened(), 3);
    assert.equal(probe.wrote(), 0);
  });
});

test("marcar una selección: un chatter solo toca sus creadoras, con la restricción puesta o sin ella", async () => {
  const chatter = { role: "member" as const, perms: ["mensajes"], creatorIds: ["c-alba"] };
  for (const list of [undefined, "c-alba,c-tercera"]) {
    await withMarkWorld(chatter, [], async (probe) => {
      process.env.FANLINK_CHAT_MARK_READ = "true";
      if (list) process.env.FANLINK_CHAT_MARK_READ_ACCOUNTS = list;
      await assert.rejects(() => markChatsReadView("chatter", { creatorId: "c-tercera", threadKeys: ["1"] }), (error: unknown) => error instanceof WorkspaceAccessError);
      assert.equal(probe.opened(), 0);
      assert.equal(probe.wrote(), 0);
      // Su creadora sí llega a abrir sesión.
      const own = await markChatsReadView("chatter", { creatorId: "c-alba", threadKeys: ["1"] });
      assert.equal(own.reason, "Esta cuenta no está conectada.");
    });
  }
  // Sin el permiso «mensajes», ni su propia creadora.
  await withMarkWorld({ role: "member", perms: ["vault"], creatorIds: ["c-alba"] }, [], async (probe) => {
    process.env.FANLINK_CHAT_MARK_READ = "true";
    await assert.rejects(() => markChatsReadView("lector", { creatorId: "c-alba", threadKeys: ["1"] }), (error: unknown) => error instanceof WorkspaceAccessError);
    assert.equal(probe.opened(), 0);
  });
});
