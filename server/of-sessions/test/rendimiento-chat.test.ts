import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { clearAccountChatPace, withAccountApiChat, withAccountApiSend } from "../sync/api-list-pace.ts";
import { markChatMessageUnsent, patchChatMessageFlags } from "../sync/message-actions.ts";
import { chatViewMemoMs, isChatWrite } from "../sync/chat-view-cache.ts";
import { listChatCounters, listChats, listThreadHistory, listOpenHistory, noteHistoryCursor, saveChatRead } from "../sync/chat-store.ts";
import { liveCursorChanged, readLiveCursor } from "../sync/live.ts";
import { clearSignRulesCache, startSignRulesWarmer, warmSignRules, RULES_WARM_MARGIN_MS } from "../sync/of-sign.ts";
import { columnExists } from "../sync/schema-columns.ts";
import { createShortMemo } from "../sync/short-memo.ts";
import type { ReadSql } from "../sync/store.ts";
import { parseSignRules } from "../sync/of-sign.ts";
import { clearFanSpendCache } from "../sync/fan-spend.ts";
import { runVisibleFanSpend } from "../sync/visible-spend.ts";

const root = path.resolve(import.meta.dirname, "../../..");

async function freshDb(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  await pg.waitReady;
  const folder = path.join(root, "migrations");
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) {
    await pg.exec(readFileSync(path.join(folder, name), "utf8"));
  }
  const sql: ReadSql = {
    query: async <T,>(text: string, params: unknown[] = []) => (await pg.query(text, params)).rows as T[],
  };
  return { pg, sql };
}

async function seed(pg: PGlite): Promise<void> {
  for (const creator of ["c1", "c2"]) {
    await pg.query(
      `insert into of_chat_thread (creator_id, thread_key, fan_key, fan_name, last_message_at, excerpt, unread, synced_at, last_from_fan)
       select $1, 'f'||g, 'f'||g, 'Fan '||g, now() - (g||' minutes')::interval, 'hola', case when g % 3 = 0 then 2 else 0 end, now(), true
       from generate_series(1, 30) g`,
      [creator],
    );
    await pg.query(
      `insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, event_kind, event_cents, media_preview)
       select $1, 'm'||t||'_'||m, 'f'||t, 'f'||t, (m % 3 = 0), repeat('x', case when m = 1 then 900 else 20 end),
              now() - ((t * 1000 - m * 10)||' seconds')::interval, now(),
              case when m % 7 = 0 then 'compra' when m % 11 = 0 then 'propina' else null end,
              case when m % 7 = 0 or m % 11 = 0 then 500 else null end,
              'https://cdn.example/'||t||'_'||m
       from generate_series(1, 30) t, generate_series(1, 25) m`,
      [creator],
    );
  }
}

/** El resumen anterior (tres row_number sobre todos los mensajes): la referencia que el nuevo debe igualar. */
const OLD_DIGEST_KEYS = `
  select creator_id, message_key from (
    select m.*, (m.creator_id = $3 and m.thread_key = $4) as is_open,
           row_number() over (partition by m.creator_id, m.thread_key order by m.sent_at desc) as recent_rank,
           row_number() over (partition by m.creator_id, m.thread_key, m.from_fan order by m.sent_at desc) as own_rank,
           row_number() over (partition by m.creator_id, m.thread_key, (m.event_kind is not null) order by m.sent_at desc) as event_rank
    from of_chat_message m where m.creator_id in ($1, $2) and coalesce(m.hidden, false) = false
  ) r
  where recent_rank = 1 or (from_fan is not true and own_rank = 1) or (event_kind is not null and event_rank <= 2) or (is_open and recent_rank <= 60)`;

test("el resumen nuevo de la bandeja devuelve los mismos mensajes que el anterior", async () => {
  const { pg, sql } = await freshDb();
  await seed(pg);
  const open = { creatorId: "c1", threadKey: "f3" };
  const expected = (await pg.query<{ creator_id: string; message_key: string }>(OLD_DIGEST_KEYS, ["c1", "c2", open.creatorId, open.threadKey])).rows
    .map((row) => `${row.creator_id}:${row.message_key}`).sort();
  const result = await listChats(sql, ["c1", "c2"], { messages: "digest", open });
  const got = result.messages.map((message) => `${message.creatorId}:${message.messageKey}`).sort();
  assert.deepEqual(got, expected);
  assert.ok(got.length > 60, "el hilo abierto trae sus mensajes recientes");
  const openMessages = result.messages.filter((message) => message.creatorId === "c1" && message.threadKey === "f3");
  assert.ok(openMessages.length >= 25, "el hilo abierto sale completo");
  // Fuera del hilo abierto: cuerpo recortado y sin media_preview.
  const other = result.messages.filter((message) => message.threadKey !== "f3" || message.creatorId !== "c1");
  assert.ok(other.every((message) => message.body.length <= 500));
  assert.ok(other.every((message) => message.mediaPreview == null));
  assert.ok(openMessages.some((message) => message.mediaPreview != null));
  assert.equal(openMessages.find((message) => message.messageKey === "m3_1")?.body.length, 900);
  // Sin hilo abierto también coincide.
  const none = await listChats(sql, ["c1"], { messages: "digest", open: null });
  const noneExpected = (await pg.query<{ message_key: string }>(OLD_DIGEST_KEYS, ["c1", "c1", "", ""])).rows.map((row) => row.message_key).sort();
  assert.deepEqual(none.messages.map((message) => message.messageKey).sort(), noneExpected);
  await pg.close();
});

test("el resumen no devuelve un mensaje oculto", async () => {
  const { pg, sql } = await freshDb();
  await seed(pg);
  await pg.query("update of_chat_message set hidden = true where creator_id = 'c1' and thread_key = 'f1' and message_key = (select message_key from of_chat_message where creator_id = 'c1' and thread_key = 'f1' order by sent_at desc limit 1)");
  const result = await listChats(sql, ["c1"], { messages: "digest", open: null });
  const hiddenKey = (await pg.query<{ message_key: string }>("select message_key from of_chat_message where creator_id = 'c1' and thread_key = 'f1' and hidden")).rows[0]?.message_key;
  assert.ok(hiddenKey);
  assert.equal(result.messages.some((message) => message.messageKey === hiddenKey), false);
  await pg.close();
});

test("el resumen mantiene los mensajes huérfanos (hilo sin fila en of_chat_thread) como antes", async () => {
  const { pg, sql } = await freshDb();
  await seed(pg);
  // Tres mensajes de un hilo sin fila: uno del fan, uno propio, una propina; y otro huérfano en el hilo abierto.
  await pg.query(
    `insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, event_kind, event_cents)
     values ('c1', 'o1', 'huerfano', 'huerfano', true, 'hola', now() - interval '3 hours', now(), null, null),
            ('c1', 'o2', 'huerfano', 'huerfano', false, 'qué tal', now() - interval '2 hours', now(), null, null),
            ('c1', 'o3', 'huerfano', 'huerfano', true, 'propina', now() - interval '1 hours', now(), 'propina', 300),
            ('c1', 'o4', 'abierto', 'abierto', true, 'uno', now() - interval '4 hours', now(), null, null),
            ('c1', 'o5', 'abierto', 'abierto', true, 'dos', now() - interval '5 hours', now(), null, null)`,
  );
  for (const open of [null, { creatorId: "c1", threadKey: "abierto" }]) {
    const expected = (await pg.query<{ creator_id: string; message_key: string }>(OLD_DIGEST_KEYS, ["c1", "c2", open?.creatorId ?? "", open?.threadKey ?? ""])).rows
      .map((row) => `${row.creator_id}:${row.message_key}`).sort();
    const got = (await listChats(sql, ["c1", "c2"], { messages: "digest", open })).messages.map((m) => `${m.creatorId}:${m.messageKey}`).sort();
    assert.deepEqual(got, expected, `igual que el SQL anterior (hilo abierto: ${open?.threadKey ?? "ninguno"})`);
    // o3 es el último y la propina, o2 el último propio; o1 no es ninguno de los tres y no sale (igual que en un hilo con fila).
    for (const key of ["o2", "o3"]) assert.ok(got.includes(`c1:${key}`), `el huérfano ${key} sale`);
    assert.equal(got.includes("c1:o1"), false);
  }
  // El huérfano del hilo abierto sale completo (los dos mensajes).
  const opened = (await listChats(sql, ["c1"], { messages: "digest", open: { creatorId: "c1", threadKey: "abierto" } })).messages;
  assert.deepEqual(opened.filter((m) => m.threadKey === "abierto").map((m) => m.messageKey), ["o5", "o4"]);
  // Un huérfano de otra creadora no se cuela, y un mensaje oculto tampoco.
  await pg.query("insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at) values ('c2', 'o9', 'huerfano', 'huerfano', true, 'otra', now(), now())");
  await pg.query("update of_chat_message set hidden = true where creator_id = 'c1' and message_key = 'o3'");
  const c1 = (await listChats(sql, ["c1"], { messages: "digest", open: null })).messages.map((m) => m.messageKey);
  assert.equal(c1.includes("o9"), false);
  assert.equal(c1.includes("o3"), false);
  await pg.close();
});

test("con el mismo sent_at el orden es siempre el mismo (desempate por message_key)", async () => {
  const { pg, sql } = await freshDb();
  await pg.query("insert into of_chat_thread (creator_id, thread_key, fan_key, last_message_at, synced_at) values ('c1', 't', 't', '2026-01-01T10:00:00Z', now())");
  // Cinco mensajes con exactamente el mismo instante, insertados en desorden.
  for (const key of ["m3", "m1", "m5", "m2", "m4"]) {
    await pg.query(
      "insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at) values ('c1', $1, 't', 't', true, $1, '2026-01-01T10:00:00Z', now())",
      [key],
    );
  }
  const open = { creatorId: "c1", threadKey: "t" };
  const digest = (await listChats(sql, ["c1"], { messages: "digest", open })).messages.map((m) => m.messageKey);
  assert.deepEqual(digest, ["m1", "m2", "m3", "m4", "m5"], "mismo orden siempre");
  const noOpen = (await listChats(sql, ["c1"], { messages: "digest", open: null })).messages.map((m) => m.messageKey);
  assert.deepEqual(noOpen, ["m5"], "el «último» con empate es el de mayor message_key, no uno al azar");
  const full = (await listChats(sql, ["c1"], { messages: "full" })).messages.map((m) => m.messageKey);
  assert.deepEqual(full, ["m1", "m2", "m3", "m4", "m5"]);
  const history = (await listThreadHistory(sql, "c1", "t")).messages.map((m) => m.messageKey);
  assert.deepEqual(history, ["m1", "m2", "m3", "m4", "m5"]);
  await noteHistoryCursor(sql, "c1");
  const cursor = (await pg.query<{ history_cursor: string }>("select history_cursor from of_chat_thread where creator_id = 'c1' and thread_key = 't'")).rows[0]?.history_cursor;
  assert.equal(cursor, "m1", "el primer mensaje con empate es el de menor message_key");
  await pg.close();
});

test("anular, ocultar y fijar un mensaje mueven el cursor del tiempo real", async () => {
  const { pg, sql } = await freshDb();
  await seed(pg);
  // Todo lo guardado queda viejo: así solo mueve el cursor lo que escriba la acción.
  const old = "2026-01-01T00:00:00Z";
  await pg.query("update of_chat_message set synced_at = $1", [old]);
  await pg.query("update of_chat_thread set synced_at = $1", [old]);
  let cursor = await readLiveCursor(sql, "c1");
  const step = async (name: string, act: () => Promise<boolean>) => {
    assert.equal(await act(), true, name);
    const next = await readLiveCursor(sql, "c1");
    assert.ok(next != null && cursor != null && Date.parse(next) > Date.parse(cursor), `${name}: el cursor avanza`);
    assert.ok(liveCursorChanged(cursor, next), `${name}: el SSE emite «chats»`);
    cursor = next;
  };
  await step("fijar", () => patchChatMessageFlags(sql, { creatorId: "c1", messageId: "m1_1", pinned: true }));
  await step("ocultar", () => patchChatMessageFlags(sql, { creatorId: "c1", messageId: "m1_2", hidden: true }));
  await step("anular", () => markChatMessageUnsent(sql, { creatorId: "c1", messageId: "m1_3", byId: "u1", byName: "Ana", at: new Date().toISOString() }));
  assert.equal(Date.parse((await readLiveCursor(sql, "c2")) ?? ""), Date.parse(old), "c2 sigue en su cursor viejo");
  await pg.close();
});

test("con el memo de la bandeja activo: se reutiliza, y una escritura local la invalida y se ve al momento", async () => {
  const { pg, sql: raw } = await freshDb();
  await seed(pg);
  let now = 5_000;
  const memo = createShortMemo<Awaited<ReturnType<typeof listChats>>>({ ttlMs: chatViewMemoMs({}, false), now: () => now });
  assert.equal(chatViewMemoMs({}, false), 1_500, "el memo de producción está activo en este test");
  let selects = 0;
  // Igual que setQueryObserver en el runtime: una escritura de chat de este proceso invalida el memo.
  const sql: ReadSql = {
    query: async <T,>(text: string, params: unknown[] = []) => {
      if (/^\s*select/i.test(text)) selects += 1;
      const rows = await raw.query<T>(text, params);
      if (isChatWrite(text)) memo.invalidate();
      return rows;
    },
  };
  const load = () => memo.get("c1", () => listChats(sql, ["c1"], { messages: "digest", open: null }));
  const first = await load();
  const afterFirst = selects;
  assert.ok(afterFirst > 0);
  now += 1_000;
  assert.equal(await load(), first, "dentro de 1,5 s es la misma respuesta");
  assert.equal(selects, afterFirst, "sin consultas nuevas");
  assert.equal(first.messages.some((m) => m.messageKey === "m1_1" && m.pinned === true), false);
  await patchChatMessageFlags(sql, { creatorId: "c1", messageId: "m1_25", pinned: true });
  const second = await load();
  assert.notEqual(second, first, "la escritura invalida el memo");
  assert.equal(second.messages.find((m) => m.messageKey === "m1_25")?.pinned, true, "lo fijado se ve sin esperar al plazo");
  now += 1_600;
  const third = await load();
  assert.notEqual(third, second, "pasado el plazo se vuelve a leer");
  await pg.close();
});

test("columnExists recuerda el sí y vuelve a mirar el no", async () => {
  const { pg } = await freshDb();
  let queries = 0;
  const sql: ReadSql = {
    query: async <T,>(text: string, params: unknown[] = []) => {
      queries += 1;
      return (await pg.query(text, params)).rows as T[];
    },
  };
  assert.equal(await columnExists(sql, "of_chat_thread", "last_seen_at"), true);
  assert.equal(await columnExists(sql, "of_chat_thread", "last_seen_at"), true);
  assert.equal(queries, 1);
  assert.equal(await columnExists(sql, "of_chat_thread", "no_existe"), false);
  assert.equal(await columnExists(sql, "of_chat_thread", "no_existe"), false);
  assert.equal(queries, 3);
  await pg.exec("alter table of_chat_thread add column no_existe text");
  assert.equal(await columnExists(sql, "of_chat_thread", "no_existe"), true);
  await pg.close();
});

function thread(key: string, unread: number) {
  return { threadKey: key, fanKey: key, fanHandle: null, fanName: `Fan ${key}`, lastMessageAt: new Date().toISOString(), excerpt: "hola", unread, lastFromFan: true, spentCents: null, subscribesCents: null, tipsCents: null, postsCents: null, messagesCents: null, avatarUrl: null, online: null, subPriceCents: null, subExpiresAt: null, renewAuto: null };
}

function message(key: string, threadKey: string, body: string, sentAt: string) {
  return { messageKey: key, threadKey, fanKey: threadKey, fromFan: true, body, sentAt, priceCents: null, purchased: null, seen: null, automatic: null };
}

test("releer lo mismo no mueve synced_at ni el cursor; un dato nuevo sí", async () => {
  const { pg, sql } = await freshDb();
  const sentAt = "2026-12-01T10:00:00.000Z";
  const read = { threads: [thread("9", 1)], messages: [message("m1", "9", "hola", sentAt)], reason: null, jsonPaths: [], list: "head" as const };
  await saveChatRead(sql, "c1", read as never, new Date("2026-12-05T10:00:00Z"));
  const first = await readLiveCursor(sql, "c1");
  assert.ok(first);
  await saveChatRead(sql, "c1", read as never, new Date("2026-12-05T10:00:30Z"));
  assert.equal(await readLiveCursor(sql, "c1"), first, "datos iguales: el cursor no se mueve");
  const changed = { ...read, messages: [message("m1", "9", "hola, editado", sentAt)] };
  await saveChatRead(sql, "c1", changed as never, new Date("2026-12-05T10:01:00Z"));
  const second = await readLiveCursor(sql, "c1");
  assert.notEqual(second, first, "un cambio mueve el cursor");
  const unread = { ...read, threads: [thread("9", 3)], messages: [] };
  await saveChatRead(sql, "c1", unread as never, new Date("2026-12-05T10:02:00Z"));
  assert.notEqual(await readLiveCursor(sql, "c1"), second, "un no leído nuevo mueve el cursor");
  const stored = await listChats(sql, ["c1"], { messages: "digest", open: null });
  assert.equal(stored.threads[0]?.unread, 3);
  assert.equal(stored.messages[0]?.body, "hola, editado");
  await pg.close();
});

test("el cursor es por creadora: otra cuenta no despierta esta", async () => {
  const { pg, sql } = await freshDb();
  const read = { threads: [thread("9", 1)], messages: [message("m1", "9", "hola", "2026-12-01T10:00:00.000Z")], reason: null, jsonPaths: [], list: "head" as const };
  await saveChatRead(sql, "c1", read as never, new Date("2026-12-05T10:00:00Z"));
  const c1 = await readLiveCursor(sql, "c1");
  await saveChatRead(sql, "c2", { ...read, messages: [message("m9", "9", "otro", "2026-12-02T10:00:00.000Z")] } as never, new Date("2026-12-05T11:00:00Z"));
  assert.equal(await readLiveCursor(sql, "c1"), c1);
  assert.notEqual(await readLiveCursor(sql, null), c1, "sin creadora se mira el de todas");
  assert.equal(await readLiveCursor(sql, "no-hay"), null);
  await pg.close();
});

test("el cursor de varias cuentas permitidas no mezcla una ajena", async () => {
  const { pg, sql } = await freshDb();
  const read = { threads: [thread("9", 1)], messages: [message("m1", "9", "hola", "2026-12-01T10:00:00.000Z")], reason: null, jsonPaths: [], list: "head" as const };
  await saveChatRead(sql, "c1", read as never, new Date("2026-12-05T10:00:00Z"));
  const c1 = await readLiveCursor(sql, "c1");
  await saveChatRead(sql, "c2", { ...read, messages: [message("m9", "9", "otro", "2026-12-02T10:00:00.000Z")] } as never, new Date("2026-12-05T11:00:00Z"));
  const c2 = await readLiveCursor(sql, "c2");
  assert.notEqual(c2, c1);
  assert.equal(await readLiveCursor(sql, ["c1"]), c1, "una lista de una no cambia el de esa");
  assert.equal(await readLiveCursor(sql, ["c1", "c1"]), c1, "ids repetidos no cambian el resultado");
  const both = await readLiveCursor(sql, ["c1", "c2"]);
  assert.equal(both, c2, "el de las dos es el más reciente, que es c2");
  assert.equal(await readLiveCursor(sql, ["c1", "c3"]), c1, "una cuenta vacía no mueve el de las permitidas");
  assert.equal(await readLiveCursor(sql, []), null, "sin cuentas permitidas no se consulta el global");
  await pg.close();
});

test("los contadores salen igual que la suma de listChats, juntando los hilos del mismo fan", async () => {
  const { pg, sql } = await freshDb();
  await seed(pg);
  // Dos hilos del mismo fan (mismo handle): cuentan una vez, con el mayor no leído.
  await pg.query("update of_chat_thread set fan_handle = 'dup' where creator_id = 'c1' and thread_key in ('f3', 'f6')");
  await pg.query("update of_chat_thread set unread = 5 where creator_id = 'c1' and thread_key = 'f6'");
  const counters = await listChatCounters(sql, ["c1", "c2"]);
  const full = await listChats(sql, ["c1", "c2"], { messages: "none", open: null });
  const expected = full.threads.flatMap((row) => (row.unread && row.unread > 0 ? [{ creatorId: row.creatorId, unread: row.unread }] : []));
  const key = (rows: Array<{ creatorId: string; unread: number }>) => rows.map((row) => `${row.creatorId}:${row.unread}`).sort();
  assert.deepEqual(key(counters), key(expected));
  assert.deepEqual(await listChatCounters(sql, []), []);
  await pg.close();
});

test("createShortMemo: una carga a la vez, reuso corto, invalidar y no recordar fallos", async () => {
  let now = 1_000;
  const memo = createShortMemo<number>({ ttlMs: 1_500, now: () => now });
  let loads = 0;
  let release: (value: number) => void = () => undefined;
  const slow = () => {
    loads += 1;
    return new Promise<number>((resolve) => { release = resolve; });
  };
  const a = memo.get("k", slow);
  const b = memo.get("k", slow);
  assert.equal(loads, 1, "dos peticiones a la vez comparten la carga");
  release(7);
  assert.deepEqual(await Promise.all([a, b]), [7, 7]);
  now += 1_000;
  assert.equal(await memo.get("k", async () => { loads += 1; return 8; }), 7, "dentro del plazo se reutiliza");
  now += 600;
  assert.equal(await memo.get("k", async () => { loads += 1; return 9; }), 9, "pasado el plazo se vuelve a cargar");
  memo.invalidate();
  assert.equal(await memo.get("k", async () => { loads += 1; return 10; }), 10, "una escritura invalida");
  const failing = createShortMemo<number>({ ttlMs: 5_000, now: () => now });
  await assert.rejects(failing.get("x", async () => { throw new Error("falla"); }));
  assert.equal(await failing.get("x", async () => 1), 1, "un fallo no se recuerda");
  const off = createShortMemo<number>({ ttlMs: 0 });
  let n = 0;
  await off.get("k", async () => ++n);
  await off.get("k", async () => ++n);
  assert.equal(n, 2, "con 0 no hay caché");
  const keys = createShortMemo<number>({ ttlMs: 5_000, now: () => now, maxEntries: 3 });
  for (let i = 0; i < 10; i += 1) await keys.get(`k${i}`, async () => i);
  assert.ok(keys.size <= 3);
});

test("isChatWrite solo marca las escrituras que cambian la bandeja", () => {
  assert.equal(isChatWrite("update of_chat_thread set unread = 0 where creator_id = $1"), true);
  assert.equal(isChatWrite("  insert into of_chat_outbound (id) values ($1)"), true);
  assert.equal(isChatWrite("delete from of_chat_message where creator_id = $1"), true);
  assert.equal(isChatWrite("insert into of_fan_note (creator_id) values ($1)"), true);
  assert.equal(isChatWrite("select * from of_chat_thread"), false);
  assert.equal(isChatWrite("update of_sync_state set chat_status = 'ok'"), false);
  assert.equal(isChatWrite("insert into of_chat_thread (a) values (1) on conflict do update set a = 1 returning 1 /*chat-read*/"), false);
});

test("chatViewMemoMs: 1,5 s por defecto, 0 en pruebas, y se puede fijar", () => {
  assert.equal(chatViewMemoMs({}, false), 1_500);
  assert.equal(chatViewMemoMs({}, true), 0);
  assert.equal(chatViewMemoMs({ FANLINK_CHAT_VIEW_MEMO_MS: "0" }, false), 0);
  assert.equal(chatViewMemoMs({ FANLINK_CHAT_VIEW_MEMO_MS: "800" }, false), 800);
  assert.equal(chatViewMemoMs({ FANLINK_CHAT_VIEW_MEMO_MS: "x" }, false), 1_500);
  assert.equal(chatViewMemoMs({ FANLINK_CHAT_VIEW_MEMO_MS: "999999" }, false), 10_000);
});

const rulesJson = {
  static_param: "param",
  format: "1:{}:{:x}:2",
  checksum_indexes: [0, 1],
  checksum_constants: [4, 6],
  checksum_constant: 10,
  app_token: "token",
  remove_headers: ["user-id"],
};

test("las reglas de firma se renuevan en segundo plano antes de caducar", async () => {
  clearSignRulesCache();
  let downloads = 0;
  const fetchRules = (async () => {
    downloads += 1;
    return new Response(JSON.stringify(rulesJson), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const t0 = 10_000_000;
  assert.equal(await warmSignRules(fetchRules, t0), true, "sin regla guardada, baja");
  assert.equal(downloads, 1);
  assert.equal(await warmSignRules(fetchRules, t0 + 60_000), false, "fresca: no baja");
  assert.equal(await warmSignRules(fetchRules, t0 + 30 * 60_000 - RULES_WARM_MARGIN_MS + 1), true, "cerca de caducar: baja");
  assert.equal(downloads, 2);
  const failing = (async () => { throw new Error("sin red"); }) as typeof fetch;
  assert.equal(await warmSignRules(failing, t0 + 60 * 60_000), false, "si falla, queda la regla guardada");
  const stop = startSignRulesWarmer(fetchRules, { everyMs: 60_000, now: () => t0 + 90 * 60_000 });
  stop();
  clearSignRulesCache();
});

test("el gasto visible va por el carril chat (diseño de #47) y cede el turno entre fans si entra un envío", async () => {
  const rules = parseSignRules(rulesJson);
  assert.ok(rules);
  clearFanSpendCache();
  clearAccountChatPace();
  const events: string[] = [];
  let now = 1_700_000_000_000;
  let sendDone: Promise<void> | undefined;
  const sql: ReadSql = { query: async () => [] };
  const result = await withAccountApiChat("acc-lane", () => runVisibleFanSpend({
    accountId: "acc-lane",
    creatorId: "3zk7kbr",
    fanIds: ["7", "8", "9"],
    auth: { cookie: "auth_id=42; sess=ok", userId: "42", xBc: "huella" },
    rules,
    fetch: async (url) => {
      events.push(`GET ${new URL(String(url)).pathname}`);
      // Mientras se pide el primer fan llega un envío: queda esperando el carril.
      if (!sendDone) sendDone = withAccountApiSend("acc-lane", async () => { events.push("ENVÍO"); });
      return new Response(JSON.stringify({ id: 1, subscribedOnData: { totalSumm: 1 } }), { status: 200 });
    },
    now: () => now,
    sleep: async (ms) => { now += ms; },
    sql,
    log: () => undefined,
  }));
  assert.ok(sendDone, "el envío llegó a entrar en cola");
  assert.equal(events.filter((e) => e.startsWith("GET")).length, 1, "tras el primer fan, con un envío esperando, no se piden más");
  assert.deepEqual(Object.keys(result.byFan), ["7"], "los fans no pedidos no se marcan como «sin gasto»");
  await sendDone;
  assert.deepEqual(events.slice(-1), ["ENVÍO"], "el envío sale en cuanto el barrido suelta el turno");
  clearAccountChatPace();
});

const OLD_OPEN_HISTORY = `
  select open.thread_key, open.history_cursor, open.history_done, open.has_messages
  from (
    select t.thread_key, t.history_cursor, t.history_done,
           exists (select 1 from of_chat_message m where m.creator_id = t.creator_id and m.thread_key = t.thread_key) as has_messages,
           t.last_message_at as sort_at
    from of_chat_thread t
    where t.creator_id = $1
      and (t.history_done = false or not exists (select 1 from of_chat_message m where m.creator_id = t.creator_id and m.thread_key = t.thread_key))
    union all
    select m.thread_key, null, false, true, max(m.sent_at)
    from of_chat_message m
    where m.creator_id = $1
      and not exists (select 1 from of_chat_thread t where t.creator_id = m.creator_id and t.thread_key = m.thread_key)
    group by m.thread_key
  ) open
  order by open.sort_at desc nulls last, open.thread_key`;

test("el histórico abierto y el cursor del primer mensaje salen igual que antes", async () => {
  const { pg, sql } = await freshDb();
  await seed(pg);
  await pg.query("update of_chat_thread set history_done = true where creator_id = 'c1' and thread_key in ('f1','f2','f3','f4')");
  await pg.query("update of_chat_thread set history_cursor = 'ya' where creator_id = 'c1' and thread_key = 'f5'");
  // Un hilo sin mensajes, y mensajes de un hilo que no tiene fila.
  await pg.query("insert into of_chat_thread (creator_id, thread_key, fan_key, fan_name, synced_at, history_done) values ('c1','vacio','vacio','Vacio', now(), true)");
  await pg.query(
    `insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at)
     values ('c1','o1','huerfano','huerfano', true, 'a', now() - interval '3 hours', now()), ('c1','o2','huerfano','huerfano', false, 'b', now() - interval '2 hours', now())`,
  );
  const expected = (await pg.query<{ thread_key: string; history_cursor: string | null; history_done: boolean; has_messages: boolean }>(OLD_OPEN_HISTORY, ["c1"])).rows;
  const got = await listOpenHistory(sql, "c1");
  assert.deepEqual(got.map((row) => row.threadKey), expected.map((row) => row.thread_key));
  assert.deepEqual(got.map((row) => row.done), expected.map((row) => row.history_done));
  assert.deepEqual(got.map((row) => row.stored), expected.map((row) => (row.has_messages ? 1 : 0)));
  assert.ok(got.some((row) => row.threadKey === "huerfano") && got.some((row) => row.threadKey === "vacio"));

  // noteHistoryCursor: el primer mensaje de cada hilo sin cursor; no toca los que ya lo tienen ni crea nada en los vacíos.
  await noteHistoryCursor(sql, "c1");
  const cursors = (await pg.query<{ thread_key: string; history_cursor: string | null }>("select thread_key, history_cursor from of_chat_thread where creator_id = 'c1'")).rows;
  const byKey = new Map(cursors.map((row) => [row.thread_key, row.history_cursor]));
  const first = (await pg.query<{ thread_key: string; message_key: string }>(
    "select distinct on (thread_key) thread_key, message_key from of_chat_message where creator_id = 'c1' order by thread_key, sent_at asc",
  )).rows;
  for (const row of first) {
    if (row.thread_key === "f5" || row.thread_key === "huerfano") continue;
    assert.equal(byKey.get(row.thread_key), row.message_key, row.thread_key);
  }
  assert.equal(byKey.get("f5"), "ya");
  assert.equal(byKey.get("vacio"), null);
  assert.equal((await pg.query("select 1 from of_chat_thread where creator_id = 'c1' and thread_key = 'huerfano'")).rows.length, 0);
  // Otra creadora no cambia.
  assert.equal((await pg.query("select 1 from of_chat_thread where creator_id = 'c2' and history_cursor is not null")).rows.length, 0);
  await pg.close();
});
