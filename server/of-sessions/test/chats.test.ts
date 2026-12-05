import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createSessionRuntime } from "../runtime.ts";
import { applyAccountId, applyUserDirectory, chatFailureReason, chatIntervalMinFromEnv, chatPageUrl, classifyChatPath, collapseFans, mergeMessages, mergeThreads, newFanEvents, parseChatList, parseChatMessages, parsePreviewMessages, parseUsersDirectory, previewSender, threadsToOpen } from "../sync/chats.ts";
import { preferOutcome } from "../sync/parse.ts";
import { shapeSummary } from "../sync/shape.ts";
import { listChats, saveChatRead } from "../sync/chat-store.ts";
import { spendTone } from "../../../src/lib/spend-tiers.ts";
import type { ReadSql } from "../sync/store.ts";
import { startFixture } from "./fixture-site.ts";
import { completeFixtureLogin, recordingFactory, removeDir, tempDataDir, testConfig, testDisplay } from "./helpers.ts";

test("el mismo fan con dos claves sale una vez y conserva el no leído", () => {
  const rows = collapseFans([
    { creatorId: "c", threadKey: "111", fanKey: "111", fanHandle: "angela_venus", fanName: "Angela", unread: 0, excerpt: "i don't chase", lastMessageAt: "2026-11-07T22:04:00.000Z" },
    { creatorId: "c", threadKey: "999", fanKey: "999", fanHandle: "@angela_venus", fanName: "Angela", unread: 1, excerpt: "i don't chase", lastMessageAt: "2026-11-07T22:04:00.000Z" },
    { creatorId: "c", threadKey: "3", fanKey: "3", fanHandle: "otra", fanName: "Otra", unread: 0, excerpt: "hola", lastMessageAt: "2026-11-07T22:00:00.000Z" },
  ]);
  assert.equal(rows.length, 2);
  const angela = rows.find((row) => row.fanHandle?.replace(/^@/, "") === "angela_venus");
  assert.equal(angela?.unread, 1);
  assert.equal(angela?.threadKey, "999");
});

test("los chats se leen de rutas de conversación y el aviso no se repite", () => {
  assert.equal(chatIntervalMinFromEnv(undefined), 2);
  assert.equal(chatIntervalMinFromEnv("1"), 1);
  assert.equal(chatIntervalMinFromEnv("90"), 30);
  assert.equal(classifyChatPath("https://onlyfans.com/api2/v2/chats?skip=0&token=sekret"), "list");
  assert.equal(classifyChatPath("https://onlyfans.com/api2/v2/chats/7/messages?order=desc"), "messages");
  assert.equal(classifyChatPath("https://onlyfans.com/my/chats"), "other");
  assert.equal(classifyChatPath("https://onlyfans.com/api2/v2/messages/queue"), "other");
  assert.equal(chatFailureReason({ redirected: false, outcome: "pending", jsonPaths: [] }), "sin datos todavía (chats)");
  assert.equal(chatFailureReason({ redirected: false, outcome: "empty", jsonPaths: [] }), null);
  assert.equal(chatFailureReason({ redirected: false, outcome: "changed", jsonPaths: [] }), "página cambiada (chats)");
  const threads = parseChatList({
    password: "no-guardar",
    list: [{ id: 7, withUser: { id: 7, username: "fanuno", name: "Fan Uno" }, lastMessage: { text: "Hola", createdAt: "2026-11-05T10:00:00.000Z" } }],
  });
  assert.equal(threads[0]?.fanHandle, "fanuno");
  assert.equal(JSON.stringify(threads).includes("no-guardar"), false);
  const messages = parseChatMessages(
    {
      list: [
        { id: 100, text: "Hola, ¿sigues ahí?", createdAt: "2026-11-05T10:00:00.000Z", fromUser: { id: 7 } },
        { id: 101, text: "Sí, dime.", createdAt: "2026-11-05T10:05:00.000Z", fromUser: { id: 42 } },
      ],
    },
    "7",
    "7",
  );
  const first = newFanEvents("c-alba", new Set(), messages, new Map([["7", "Fan Uno"]]));
  assert.equal(first.length, 1);
  assert.equal(first[0]?.excerpt, "Hola, ¿sigues ahí?");
  const second = newFanEvents("c-alba", new Set(["100"]), messages, new Map());
  assert.equal(second.length, 0);
});

test("suma todas las respuestas de chats y completa el nombre con users/list", () => {
  const filtered = { list: [], hasMore: true, nextOffset: 10 };
  const first = {
    list: [{
      withUser: { id: 7 },
      canSendMessage: true,
      unreadMessagesCount: 2,
      lastMessage: {
        id: 100,
        text: "<p>Hola</p>",
        createdAt: "2026-11-05T10:00:00+00:00",
        price: 0,
        isFree: true,
        fromUser: { id: 7 },
        media: [],
      },
    }],
    hasMore: true,
  };
  const second = {
    list: [{
      withUser: { id: 8, username: "otro", name: "Otro" },
      unreadMessagesCount: 0,
      lastMessage: { id: 200, text: "Hey", createdAt: "2026-11-05T11:00:00.000Z", fromUser: { id: 8 }, price: 3, isFree: false },
    }],
    hasMore: false,
  };
  assert.equal(parseChatList(filtered).length, 0);
  const merged = mergeThreads(mergeThreads(parseChatList(filtered), parseChatList(first)), parseChatList(second));
  assert.equal(merged.length, 2);
  assert.equal(merged.find((row) => row.threadKey === "7")?.excerpt, "Hola");
  assert.equal(merged.find((row) => row.threadKey === "7")?.unread, 2);
  const named = applyUserDirectory(merged, parseUsersDirectory({
    "7": { id: 7, username: "fanuno", name: "Fan Uno", avatar: "https://cdn.example/a.jpg", password: "no-guardar" },
  }));
  assert.equal(named.find((row) => row.threadKey === "7")?.fanHandle, "fanuno");
  assert.equal(named.find((row) => row.threadKey === "7")?.fanName, "Fan Uno");
  assert.equal(named.find((row) => row.threadKey === "7")?.avatarUrl, "https://cdn.example/a.jpg");
  assert.equal(JSON.stringify(named).includes("no-guardar"), false);
  const bare = parseChatList({
    list: [{
      withUser: 9,
      unreadMessagesCount: 1,
      lastMessage: { id: 1, text: "nuevo", createdAt: "2026-11-09T21:34:00.000Z", fromUser: { id: 9 } },
    }],
  });
  assert.equal(bare[0]?.threadKey, "9");
  assert.equal(bare[0]?.fanKey, "9");
  assert.equal(bare[0]?.excerpt, "nuevo");
  const messages = mergeMessages(
    parseChatMessages({ list: [], hasMore: true }, "7", "7"),
    parseChatMessages({
      list: [
        { id: 100, text: "<p>Hola</p>", createdAt: "2026-11-05T10:00:00+00:00", price: 5, isFree: false, fromUser: { id: 7 }, media: [] },
        { id: 101, text: "Sí", createdAt: "2026-11-05T10:05:00.000Z", fromUser: { id: 42 }, isFree: true, price: 0 },
      ],
      hasMore: false,
    }, "7", "7"),
  );
  assert.equal(messages.find((row) => row.messageKey === "100")?.body, "Hola");
  assert.equal(messages.find((row) => row.messageKey === "100")?.fromFan, true);
  assert.equal(messages.find((row) => row.messageKey === "100")?.priceCents, 500);
  assert.equal(messages.find((row) => row.messageKey === "101")?.fromFan, false);
  const summary = shapeSummary(first);
  assert.equal(summary.includes("Hola"), false);
  assert.equal(summary.includes("fanuno"), false);
  assert.match(summary, /list=array:1/);
  assert.match(summary, /withUser/);
  assert.equal(preferOutcome("empty", "changed"), "changed");
  assert.equal(preferOutcome("changed", "ok"), "ok");
});

test("el último mensaje abre el hilo y el gasto sale de la ficha, sin inventarlo", () => {
  const accountId = "42";
  const payload = {
    list: [
      {
        withUser: {
          id: 9,
          subscribedOnData: { totalSumm: 12.5, subscribesSum: 10, tipsSumm: 2.5, postsSumm: 0, messagesSumm: 0 },
        },
        unreadMessagesCount: 1,
        canSendMessage: true,
        lastMessage: {
          id: 501,
          text: "<p>hola angela</p>",
          createdAt: "2026-11-05T12:00:00+00:00",
          fromUser: { id: 9 },
          price: 0,
          isFree: true,
        },
      },
      {
        withUser: { id: 3 },
        unreadMessagesCount: 0,
        lastMessage: {
          id: 502,
          text: "te escribo yo",
          createdAt: "2026-11-05T12:05:00.000Z",
          fromUser: { id: 42 },
        },
      },
    ],
    hasMore: false,
  };
  const named = applyUserDirectory(parseChatList(payload, accountId), parseUsersDirectory({
    "9": { id: 9, username: "angela", name: "Angela", avatar: "https://cdn.example/angela.jpg", password: "no-guardar" },
    "3": { id: 3, name: "Otra" },
  }));
  const angela = named.find((row) => row.threadKey === "9");
  const mine = named.find((row) => row.threadKey === "3");
  assert.equal(angela?.fanName, "Angela");
  assert.equal(angela?.spentCents, 1250);
  assert.equal(angela?.subscribesCents, 1000);
  assert.equal(angela?.tipsCents, 250);
  assert.equal(angela?.postsCents, 0);
  assert.equal(previewSender(angela ?? { lastFromFan: null, fanName: null }), "Angela");
  assert.equal(previewSender(mine ?? { lastFromFan: null, fanName: null }), "Tú");
  assert.equal(JSON.stringify(named).includes("no-guardar"), false);
  const previews = parsePreviewMessages(payload, accountId);
  assert.equal(previews.find((row) => row.threadKey === "9")?.body, "hola angela");
  assert.equal(previews.find((row) => row.threadKey === "9")?.fromFan, true);
  assert.equal(previews.find((row) => row.threadKey === "9")?.fromUserId, "9");
  assert.equal(previews.find((row) => row.threadKey === "3")?.fromFan, false);
  const filled = parseChatMessages({
    list: [
      { id: 501, text: "<p>hola angela</p>", createdAt: "2026-11-05T12:00:00+00:00", fromUser: { id: 9 } },
      { id: 503, text: "segundo", createdAt: "2026-11-05T12:01:00.000Z", fromUser: { id: 42 } },
    ],
    hasMore: false,
  }, "9", "9", accountId);
  const threadMessages = mergeMessages(previews.filter((row) => row.threadKey === "9"), filled);
  assert.equal(threadMessages.length, 2);
  assert.equal(threadMessages.find((row) => row.messageKey === "503")?.fromFan, false);
  assert.equal(chatPageUrl("https://onlyfans.com/my/chats", "9", "onlyfans"), "https://onlyfans.com/my/chats/chat/9");
  assert.equal(chatPageUrl("https://onlyfans.com/my/chats", "inbox", "onlyfans"), "https://onlyfans.com/my/chats");
  const opened = threadsToOpen([
    { ...named[0]!, unread: 0, lastMessageAt: "2026-11-05T18:00:00.000Z" },
    { ...named[1]!, unread: 2, lastMessageAt: "2026-11-05T10:00:00.000Z" },
  ]);
  assert.equal(opened[0]?.unread, 2);
  const onTheChat = parseChatList({
    list: [{
      withUser: { id: 11, name: "Lara" },
      subscribedOnData: { totalSumm: 9.5, tipsSumm: 1.5 },
      unreadMessagesCount: 0,
      lastMessage: { id: 1, text: "x", createdAt: "2026-11-05T10:00:00.000Z", fromUser: { id: 11 } },
    }],
  }, accountId);
  assert.equal(onTheChat[0]?.spentCents, 950);
  assert.equal(onTheChat[0]?.tipsCents, 150);
  const bare = parseChatList({ list: [{ withUser: { id: 1 }, unreadMessagesCount: 0, lastMessage: { id: 1, text: "x", createdAt: "2026-11-05T10:00:00.000Z", fromUser: { id: 1 } } }] }, accountId);
  assert.equal(bare[0]?.spentCents, null);
  assert.equal(spendTone(bare[0]?.spentCents ?? null).label, "Sin datos");
  assert.equal(applyAccountId(bare, [], accountId).threads[0]?.lastFromFan, true);
});

const CHAT_SCHEMA = ["0007_of_reads.sql", "0008_sync_schedule.sql", "0009_of_chats.sql", "0013_chat_price.sql", "0018_chat_preview.sql", "0019_chat_author.sql", "0063_staff_employees.sql", "0065_staff_roles.sql", "0064_outbound_author_name.sql", "0020_chat_card.sql", "0021_fan_profile.sql", "0022_message_media.sql", "0024_outbound_schedule.sql", "0025_outbound_send.sql", "0026_chat_history.sql", "0045_chat_unread_null.sql"];

function ofChat(id: number, spend: Record<string, unknown> | null) {
  return {
    list: [{
      withUser: { id, name: `Fan ${id}` },
      ...(spend ? { subscribedOnData: spend } : {}),
      unreadMessagesCount: 0,
      lastMessage: { id, text: "hola", createdAt: "2026-11-05T10:00:00.000Z", fromUser: { id } },
    }],
  };
}

async function withChatDb(run: (sql: ReadSql) => Promise<void>): Promise<void> {
  const pg = new PGlite();
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");
  try {
    for (const name of CHAT_SCHEMA) await pg.exec(await readFile(path.join(dir, name), "utf8"));
    const sql: ReadSql = {
      async query<T>(text: string, params?: unknown[]): Promise<T[]> {
        const result = await pg.query<T>(text, params);
        return result.rows;
      },
    };
    await run(sql);
  } finally {
    await pg.close();
  }
}

test("un totalSumm 0 se guarda como 0 y la fila pone $0.00", async () => {
  const onTheChat = parseChatList(ofChat(8, { totalSumm: 0 }), "42");
  const asText = parseChatList(ofChat(8, { totalSumm: "0.00" }), "42");
  const onTheUser = parseChatList({
    list: [{
      withUser: { id: 8, name: "Fan 8", subscribedOnData: { totalSumm: 0 } },
      unreadMessagesCount: 0,
      lastMessage: { id: 8, text: "hola", createdAt: "2026-11-05T10:00:00.000Z", fromUser: { id: 8 } },
    }],
  }, "42");
  assert.equal(onTheChat[0]?.spentCents, 0);
  assert.equal(asText[0]?.spentCents, 0);
  assert.equal(onTheUser[0]?.spentCents, 0);
  assert.equal(spendTone(0).label, "$0.00");
  await withChatDb(async (sql) => {
    await saveChatRead(sql, "c-cero", { reason: null, jsonPaths: [], threads: onTheChat, messages: [] });
    const stored = (await listChats(sql, ["c-cero"])).threads.find((row) => row.threadKey === "8");
    assert.equal(stored?.spentCents, 0);
    assert.equal(spendTone(stored?.spentCents ?? null).label, "$0.00");
    await saveChatRead(sql, "c-cero", {
      reason: "no se pudo leer",
      jsonPaths: [],
      threads: onTheChat.map((thread) => ({ ...thread, spentCents: null })),
      messages: [],
    });
    const kept = (await listChats(sql, ["c-cero"])).threads.find((row) => row.threadKey === "8");
    assert.equal(kept?.spentCents, 0);
  });
});

test("un unread que llega vacío no pisa el guardado y no mueve synced_at", async () => {
  const parsed = parseChatList({
    list: [{
      withUser: { id: 9, name: "Fan 9" },
      unreadMessagesCount: 3,
      lastMessage: { id: 9, text: "hola", createdAt: "2026-11-05T10:00:00.000Z", fromUser: { id: 9 } },
    }],
  }, "42")[0]!;
  assert.equal(parsed.unread, 3);
  await withChatDb(async (sql) => {
    const firstAt = new Date("2026-12-05T10:00:00.000Z");
    await saveChatRead(sql, "c-unread", { reason: null, jsonPaths: [], threads: [parsed], messages: [] }, firstAt);
    const first = (await listChats(sql, ["c-unread"])).threads.find((row) => row.threadKey === "9");
    assert.equal(first?.unread, 3);
    assert.equal(first?.syncedAt, firstAt.toISOString());
    const later = new Date("2026-12-05T10:01:00.000Z");
    await saveChatRead(sql, "c-unread", {
      reason: null,
      jsonPaths: [],
      threads: [{ ...parsed, unread: null }],
      messages: [],
    }, later);
    const kept = (await listChats(sql, ["c-unread"])).threads.find((row) => row.threadKey === "9");
    assert.equal(kept?.unread, 3);
    assert.equal(kept?.syncedAt, firstAt.toISOString());
  });
});

test("si el gasto no viene, el store queda en null y la fila pone Sin datos", async () => {
  const parsed = parseChatList(ofChat(1, null), "42");
  assert.equal(parsed[0]?.spentCents, null);
  assert.equal(spendTone(null).label, "Sin datos");
  await withChatDb(async (sql) => {
    await saveChatRead(sql, "c-vacio", { reason: "no se pudo leer", jsonPaths: [], threads: parsed, messages: [] });
    const stored = (await listChats(sql, ["c-vacio"])).threads.find((row) => row.threadKey === "1");
    assert.equal(stored?.spentCents, null);
    assert.equal(spendTone(stored?.spentCents ?? null).label, "Sin datos");
  });
});

test("el simulador entrega el chat y solo avisa de mensajes nuevos", { timeout: 60_000 }, async () => {
  const dataDir = await tempDataDir();
  const fixture = await startFixture();
  const created = await createSessionRuntime({
    config: testConfig(dataDir),
    site: fixture.site,
    browserFactory: recordingFactory([]),
    displayEnv: testDisplay,
    afterLoginPageOpen: (page) => completeFixtureLogin(page),
  });
  const pg = new PGlite();
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");
  try {
    for (const name of ["0007_of_reads.sql", "0008_sync_schedule.sql", "0009_of_chats.sql", "0013_chat_price.sql", "0018_chat_preview.sql", "0019_chat_author.sql", "0063_staff_employees.sql", "0065_staff_roles.sql", "0064_outbound_author_name.sql", "0020_chat_card.sql", "0021_fan_profile.sql", "0022_message_media.sql", "0024_outbound_schedule.sql", "0025_outbound_send.sql", "0026_chat_history.sql", "0045_chat_unread_null.sql"]) {
      await pg.exec(await readFile(path.join(dir, name), "utf8"));
    }
    const sql: ReadSql = {
      async query<T>(text: string, params?: unknown[]): Promise<T[]> {
        const result = await pg.query<T>(text, params);
        return result.rows;
      },
    };
    const account = await created.sessions.addAccount("Principal", "c-alba");
    await created.sessions.whenLoginSettled(account.id);
    const read = await created.sessions.readCreatorChats(account.id);
    const raw = JSON.stringify(read);
    assert.equal(read.reason, null);
    assert.equal(read.threads[0]?.fanHandle, "fanuno");
    assert.equal(read.messages.some((message) => message.fromFan && message.body.includes("sigues")), true);
    assert.equal(read.messages.some((message) => !message.fromFan && message.body === "Sí, dime." && message.priceCents === 500 && message.purchased === true), true);
    assert.equal(raw.includes("sekret"), false);
    assert.equal(raw.includes("no-guardar"), false);
    const first = await saveChatRead(sql, "c-alba", read);
    assert.equal(first.length, 1);
    const again = await saveChatRead(sql, "c-alba", read);
    assert.equal(again.length, 0);
    fixture.pushFanMessage("¿Sigues por aquí?");
    const next = await created.sessions.readCreatorChats(account.id);
    const events = await saveChatRead(sql, "c-alba", next);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.excerpt, "¿Sigues por aquí?");
    assert.equal(events[0]?.fanName, "Fan Uno");
  } finally {
    await created.close();
    await fixture.close();
    await pg.close();
    await removeDir(dataDir);
  }
});

test("precio de suscripción: el primer importe positivo, no un price a 0", async () => {
  const { subscriptionPriceCents } = await import("../sync/chats.ts");
  assert.equal(subscriptionPriceCents({ price: 0, subscribePrice: 9.99 }), 999);
  assert.equal(subscriptionPriceCents({ price: 4.99, subscribePrice: 9.99 }), 499);
  assert.equal(subscriptionPriceCents({ price: 0, regularPrice: 0 }), 0);
  assert.equal(subscriptionPriceCents({}), null);
});

test("suscripción: precio positivo, inicio, meses y caducidad desde subscribedOnData y su lista subscribes", async () => {
  const { readSubscription } = await import("../sync/chats.ts");
  const direct = readSubscription({ price: 0, subscribePrice: 9.99, subscribeAt: "2026-10-14T10:00:00.000Z", duration: "1", expiredAt: "2026-12-14T10:00:00.000Z" });
  assert.deepEqual(direct, { priceCents: 999, startedAt: "2026-10-14T10:00:00.000Z", months: 1, expiresAt: "2026-12-14T10:00:00.000Z" });
  const listed = readSubscription({
    price: 0,
    subscribes: [
      { startDate: "2026-08-01T00:00:00.000Z", expireDate: "2026-09-01T00:00:00.000Z", price: 4.99, duration: 1 },
      { startDate: "2026-10-14T00:00:00.000Z", expireDate: "2026-11-14T00:00:00.000Z", price: 9.99, duration: 1, isCurrent: true },
    ],
  });
  assert.equal(listed.priceCents, 999);
  assert.equal(listed.startedAt, "2026-10-14T00:00:00.000Z");
  assert.equal(listed.expiresAt, "2026-11-14T00:00:00.000Z");
  assert.equal(listed.months, 1);
  assert.deepEqual(readSubscription({}), { priceCents: null, startedAt: null, months: null, expiresAt: null });
});

test("un guardado de historial no avisa de mensajes que no estaban en el CRM", async () => {
  const threads = parseChatList({
    list: [{ withUser: { id: 77, name: "Nadia" }, lastMessage: { id: 1, text: "hola", createdAt: "2026-12-04T20:00:00.000Z", fromUser: { id: 77 } } }],
  }, "42");
  const historyMessages = parseChatMessages({
    list: [{ id: 200, text: "Cuando estaba suscrito", createdAt: "2025-01-01T10:00:00.000Z", fromUser: { id: 77 } }],
  }, "77", "77");
  const liveMessages = parseChatMessages({
    list: [{ id: 201, text: "¿Sigues por aquí?", createdAt: "2026-12-05T01:00:00.000Z", fromUser: { id: 77 } }],
  }, "77", "77");
  await withChatDb(async (sql) => {
    const history = await saveChatRead(sql, "c-alba", { threads: [], messages: historyMessages, reason: null, jsonPaths: [], alerts: false });
    assert.equal(history.length, 0);
    const stored = await sql.query<{ n: number }>("select count(*)::int as n from of_fan_message_event");
    assert.equal(stored[0]?.n, 0);
    const again = await saveChatRead(sql, "c-alba", { threads, messages: historyMessages, reason: null, jsonPaths: [] });
    assert.equal(again.length, 0);
    const live = await saveChatRead(sql, "c-alba", { threads, messages: liveMessages, reason: null, jsonPaths: [] });
    assert.equal(live.length, 1);
    assert.equal(live[0]?.excerpt, "¿Sigues por aquí?");
    assert.equal(live[0]?.fanName, "Nadia");
  });
});
