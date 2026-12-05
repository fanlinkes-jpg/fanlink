import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { messageSignature, listThreadHistory, markHistory, readOpenGap, saveChatRead, storedMessageSignatures, storedTopBelow, threadHasStoredMessages, writeOpenGap } from "../sync/chat-store.ts";
import type { ChatMessage } from "../sync/chats.ts";
import { fetchOlderChatPage, type SignedChatDeps } from "../sync/of-chat-api.ts";
import { OPEN_THREAD_GAP_NOTICE, openThreadGapBanner, openThreadPriority, openThreadRefreshEnabled, pruneTimes, refreshOpenThread, validOpenThreadKey, type OpenThreadGap, type OpenThreadPage, type OpenThreadRefreshDeps } from "../sync/open-thread-refresh.ts";
import type { SignRules } from "../sync/of-sign.ts";
import type { ReadSql } from "../sync/store.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CREATOR_OF_ID = "42";
const FAN = "602036073";

const rules: SignRules = {
  staticParam: "param",
  format: "1:{}:{:x}:2",
  checksumIndexes: [0, 1],
  checksumConstants: [50, 50],
  checksumConstant: 10,
  appToken: "token",
  removeHeaders: ["user-id"],
};

test("la página reciente va sin cursor de histórico y solo con GET", async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const page = await fetchOlderChatPage(state(), deps(calls, () => json(200, {
    list: [
      ofMessage("903", "Babe, can we talk about this over a video call", CREATOR_OF_ID, "2026-12-03T20:33:00.000Z"),
      ofMessage("902", "We can make some content", FAN, "2026-12-03T20:31:00.000Z"),
    ],
    hasMore: true,
  })), { threadKey: FAN, fanKey: FAN, accountUserId: CREATOR_OF_ID, oldestMessageId: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "GET");
  const url = new URL(calls[0]!.url);
  assert.equal(url.pathname, `/api2/v2/chats/${FAN}/messages`);
  assert.equal(url.searchParams.get("order"), "desc");
  assert.equal(url.searchParams.has("id"), false);
  assert.equal(page.messages.length, 2);
  assert.equal(page.messages.find((message) => message.body.includes("content"))?.fromFan, true);
  assert.equal(page.messages.find((message) => message.body.includes("video call"))?.fromFan, false);
});

/** Dependencias en memoria: `db` hace de base de datos (clave → firma). */
function topBelowOf(db: Map<string, string>, below: string): string | null {
  if (!/^[0-9]+$/.test(below)) return null;
  const keys = [...db.keys()].filter((key) => /^[0-9]+$/.test(key) && BigInt(key) < BigInt(below));
  keys.sort((a, b) => (BigInt(a) < BigInt(b) ? 1 : -1));
  return keys[0] ?? null;
}

function memDeps(pages: Array<Partial<OpenThreadPage> & { messages: ChatMessage[] }>, db = new Map<string, string>(), extra: Partial<OpenThreadRefreshDeps> = {}) {
  const calls: Array<string | null> = [];
  const gapBox = { value: null as OpenThreadGap | null };
  const saved: ChatMessage[][] = [];
  const deps: OpenThreadRefreshDeps = {
    now: () => now.value,
    lastAt: new Map(),
    changedAt: new Map(),
    inflight: new Map(),
    fetchPage: async (cursor) => {
      calls.push(cursor);
      const page = pages[calls.length - 1] ?? { messages: [] };
      return { retryAfterMs: 0, status: 200, reason: null, hasMore: false, cursor: null, ...page };
    },
    stored: async (keys) => new Map(keys.filter((key) => db.has(key)).map((key) => [key, db.get(key)!] as const)),
    hasStored: async () => db.size > 0,
    storedTopBelow: async (below) => topBelowOf(db, below),
    gap: { get: async () => gapBox.value, set: async (gap) => { gapBox.value = gap; } },
    save: async (messages) => {
      saved.push(messages);
      for (const message of messages) db.set(message.messageKey, messageSignature(message));
    },
    ...extra,
  };
  return { deps, calls, saved, db, gapBox };
}
const now = { value: 1_000_000 };

test("guarda solo los mensajes del hilo pedido y no repite antes de 15 s", async () => {
  now.value = 1_000_000;
  const { deps, calls, saved } = memDeps([{ messages: [msg("a", FAN, true), msg("b", "otro", true)] }, { messages: [] }, { messages: [] }]);
  const first = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(first.status, "saved");
  assert.equal(first.saved, 1);
  assert.deepEqual(saved[0]!.map((message) => message.messageKey), ["a"]);
  now.value += 5_000;
  const again = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(again.status, "recent");
  assert.equal(calls.length, 1);
  now.value += 11_000;
  await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(calls.length, 2);
});

test("reserva 1: más de una página nueva sigue hacia atrás hasta enlazar con lo guardado", async () => {
  now.value = 2_000_000;
  const db = new Map<string, string>();
  const old = msg("800", FAN, true, "ya guardado");
  db.set("800", messageSignature(old));
  const page = (ids: number[], extra: Partial<OpenThreadPage> = {}) => ({ messages: ids.map((id) => msg(String(id), FAN, true, `m${id}`)), hasMore: true, cursor: String(ids[ids.length - 1]), ...extra });
  const { deps, calls, saved } = memDeps([
    page([830, 829, 828, 827, 826, 825, 824, 823, 822, 821]),
    page([820, 819, 818, 817, 816, 815, 814, 813, 812, 811]),
    { messages: [msg("810", FAN, true, "m810"), old], hasMore: true, cursor: "800" },
    page([1]),
  ], db);
  const got = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.deepEqual(calls, [null, "821", "811"], "pide la reciente y baja por el cursor del más antiguo");
  assert.equal(got.status, "saved");
  assert.equal(got.saved, 21, "guarda las 20 de las dos primeras páginas más la 810; 800 ya estaba igual");
  const allSaved = saved.flat();
  assert.equal(allSaved.some((message) => message.messageKey === "800"), false);
  assert.equal(allSaved.length, 21);
});

test("reserva 1: con tope de páginas, y sin nada guardado basta la reciente", async () => {
  now.value = 3_000_000;
  const never = (n: number) => ({ messages: [msg(String(1000 - n), FAN, true)], hasMore: true, cursor: String(1000 - n) });
  const capped = memDeps([never(1), never(2), never(3), never(4), never(5), never(6), never(7)], new Map([["1", "x"]]), { maxPages: 3 });
  await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, capped.deps);
  assert.equal(capped.calls.length, 3, "tope de páginas");
  const empty = memDeps([never(1), never(2)]);
  await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, empty.deps);
  assert.equal(empty.calls.length, 1, "hilo sin nada guardado: solo la página reciente");
});

test("reserva 1: un fallo en una página posterior guarda lo recogido y deja el hueco abierto", async () => {
  now.value = 4_000_000;
  const db = new Map([["1", "x"]]);
  const { deps, saved, gapBox } = memDeps([
    { messages: [msg("20", FAN, true)], hasMore: true, cursor: "20" },
    { messages: [], status: 429, retryAfterMs: 30_000, reason: "429" },
  ], db);
  const got = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(got.status, "wait");
  assert.equal(got.retryAfterMs, 30_000);
  assert.equal(got.saved, 1);
  assert.equal(got.gap, true);
  assert.equal(saved.length, 1);
  assert.equal(gapBox.value?.cursor, "20", "el cursor es el de la última página buena");
  assert.equal(gapBox.value?.linkedTop, "1");
  // Un fallo sin recoger nada no toca el hueco.
  now.value += 20_000;
  const second = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, { ...deps, fetchPage: async () => ({ messages: [], retryAfterMs: 0, status: 500, reason: "500" }) });
  assert.equal(second.status, "failed");
  assert.equal(second.gap, true);
  assert.equal(gapBox.value?.cursor, "20");
});

test("reserva 2: dos pasadas con los mismos mensajes cuentan 0 la segunda y no avisan de cambio", async () => {
  now.value = 5_000_000;
  const page = { messages: [msg("a", FAN, true), msg("b", FAN, false), msg("c", FAN, true)] };
  const { deps, saved } = memDeps([page, page, { messages: [page.messages[0]!, { ...page.messages[1]!, seen: true }, page.messages[2]!] }]);
  const first = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(first.saved, 3);
  const changedAt = first.changedAt;
  assert.notEqual(changedAt, null);
  now.value += 20_000;
  const second = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(second.saved, 0);
  assert.equal(second.status, "empty");
  assert.equal(second.changedAt, changedAt, "sin novedades no cambia la marca");
  assert.equal(saved.length, 1);
  now.value += 20_000;
  const third = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(third.saved, 1, "un mensaje que cambió (visto) sí cuenta");
  assert.equal(third.changedAt! > changedAt!, true);
});

test("reserva 3: interruptor por variable de entorno y una sola petición por hilo entre pestañas", async () => {
  assert.equal(openThreadRefreshEnabled({}), true);
  assert.equal(openThreadRefreshEnabled({ FANLINK_OPEN_THREAD_REFRESH: "1" }), true);
  for (const off of ["0", "off", "false", "no", " OFF "]) assert.equal(openThreadRefreshEnabled({ FANLINK_OPEN_THREAD_REFRESH: off }), false);
  now.value = 6_000_000;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let fetches = 0;
  const { deps } = memDeps([], new Map(), {
    fetchPage: async () => {
      fetches += 1;
      await gate;
      return { messages: [msg("a", FAN, true)], retryAfterMs: 0, status: 200, reason: null };
    },
  });
  const tabA = refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  const tabB = refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  // Una sola promesa en curso: el segundo espera el mismo resultado, no lanza otra petición.
  release();
  const [firstTab, secondTab] = await Promise.all([tabA, tabB]);
  assert.equal(firstTab.status, "saved");
  assert.equal(secondTab.status, "saved");
  assert.equal(firstTab.saved, secondTab.saved);
  assert.equal(fetches, 1);
});

test("baja: threadKey no numérico (..) no hace ninguna petición", async () => {
  assert.equal(validOpenThreadKey(FAN), true);
  for (const bad of ["..", "../x", "12/3", "", "1 2", "abc", "1".repeat(21)]) assert.equal(validOpenThreadKey(bad), false);
  const { deps, calls } = memDeps([{ messages: [msg("a", "..", true)] }]);
  const got = await refreshOpenThread({ creatorId: "c1", threadKey: ".." }, deps);
  assert.equal(got.status, "failed");
  assert.equal(calls.length, 0);
});

test("baja: el mapa de tiempos tiene límite y caducidad", async () => {
  const map = new Map<string, number>();
  for (let i = 0; i < 20; i += 1) map.set(`k${i}`, i < 5 ? 0 : 1_000_000);
  pruneTimes(map, 1_000_000 + 10, 10, 60_000);
  assert.equal(map.size <= 10, true);
  assert.equal(map.has("k0"), false, "lo caducado se olvida");
  const big = new Map<string, number>();
  for (let i = 0; i < 30; i += 1) big.set(`k${i}`, 1_000_000 + i);
  pruneTimes(big, 1_000_100, 10, 60_000);
  assert.equal(big.size, 10);
  assert.equal(big.has("k29"), true, "se conservan las más recientes");
  const live = memDeps([{ messages: [msg("a", FAN, true)] }]);
  for (let i = 0; i < 600; i += 1) live.deps.lastAt.set(`c1:${i + 1000}`, now.value);
  await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, live.deps);
  assert.equal(live.deps.lastAt.size <= 500, true);
});

test("un 429 deja la espera y no guarda; un 401 avisa de la sesión", async () => {
  const saves: number[] = [];
  let rejected = 0;
  const base = memDeps([]);
  const wait = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, {
    ...base.deps,
    now: () => 0,
    lastAt: new Map(),
    fetchPage: async () => ({ messages: [], retryAfterMs: 30_000, status: 429, reason: "429" }),
    save: async (messages) => {
      saves.push(messages.length);
    },
  });
  assert.equal(wait.status, "wait");
  assert.equal(wait.retryAfterMs, 30_000);
  assert.equal(wait.saved, 0);
  const denied = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, {
    ...base.deps,
    now: () => 0,
    lastAt: new Map(),
    fetchPage: async () => ({ messages: [], retryAfterMs: 0, status: 401, reason: "401" }),
    save: async (messages) => {
      saves.push(messages.length);
    },
    onSessionRejected: async () => {
      rejected += 1;
    },
  });
  assert.equal(denied.status, "failed");
  assert.equal(rejected, 1);
  assert.deepEqual(saves, []);
});

test("caso Bert: entran fan y respuesta de Infloww, sin duplicar, sin borrar histórico y con autor solo si es del CRM", async () => {
  const db = new PGlite();
  const dir = path.join(root, "migrations");
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(path.join(dir, file), "utf8"));
  }
  const sql = sqlOf(db);
  await db.exec("insert into staff_profile (user_id, display_name, role, perms) values ('ana', 'Ana', 'member', '[]'::jsonb)");
  // Histórico antiguo ya guardado y cerrado.
  await saveChatRead(sql, "c1", { threads: [], messages: [msg("800", FAN, true, "hola guapa", "2026-12-01T10:00:00.000Z")], reason: null, jsonPaths: [] });
  await markHistory(sql, "c1", FAN, "800", true);
  // Lo que escribió Ana desde el CRM, y un pendiente que nunca salió.
  await db.exec(`
    insert into of_chat_outbound (id, creator_id, thread_key, fan_key, author_id, body, created_at) values
      ('ana-1', 'c1', '${FAN}', '${FAN}', 'ana', 'I don''t talk about those topics here', '2026-12-03T20:33:10.000Z'),
      ('ana-babe', 'c1', '${FAN}', '${FAN}', 'ana', 'babe', '2026-12-03T20:20:00.000Z')
  `);

  // Un error previo de la lista de chats: un refresco correcto del hilo no debe borrarlo.
  await db.exec("insert into of_sync_state (creator_id, origin, chat_last_attempt_at, chat_failures, chat_status, chat_reason) values ('c1', 'onlyfans', now(), 2, 'error', 'redirigido a login') on conflict (creator_id) do update set chat_status = 'error', chat_failures = 2, chat_reason = 'redirigido a login'");

  const calls: Array<{ url: string; method: string }> = [];
  const respond = () => json(200, {
    list: [
      ofMessage("904", "I don't talk about those topics here", CREATOR_OF_ID, "2026-12-03T20:33:30.000Z"),
      ofMessage("903", "Babe, can we talk about this over a video call", CREATOR_OF_ID, "2026-12-03T20:33:00.000Z"),
      ofMessage("902", "We can make some content", FAN, "2026-12-03T20:31:00.000Z"),
    ],
    hasMore: true,
  });
  const events: Array<{ fanKey: string | null; excerpt: string }> = [];
  const run = (at: number) => refreshOpenThread({ creatorId: "c1", threadKey: FAN }, {
    now: () => at,
    lastAt: new Map(),
    fetchPage: (cursor) => fetchOlderChatPage(state(), deps(calls, respond), { threadKey: FAN, fanKey: FAN, accountUserId: CREATOR_OF_ID, oldestMessageId: cursor }),
    stored: (keys) => storedMessageSignatures(sql, "c1", FAN, keys),
    hasStored: () => threadHasStoredMessages(sql, "c1", FAN),
    gap: { get: () => readOpenGap(sql, "c1", FAN), set: (gap) => writeOpenGap(sql, "c1", FAN, gap) },
    storedTopBelow: (below) => storedTopBelow(sql, "c1", FAN, below),
    save: async (messages) => {
      const got = await saveChatRead(sql, "c1", { threads: [], messages, reason: null, jsonPaths: [], syncState: "keep" });
      events.push(...got);
    },
  });
  const firstRun = await run(1);
  assert.equal(firstRun.saved, 3);
  assert.equal(calls.length > 1, true, "ninguna de las 3 estaba guardada: baja a la página anterior hasta el cierre");
  assert.equal(events.length, 1, "el mensaje nuevo del fan genera su evento de aviso");
  assert.equal(events[0]!.excerpt, "We can make some content");
  const secondRun = await run(100_000);
  assert.equal(secondRun.saved, 0, "mismos mensajes: nada nuevo");
  assert.equal(secondRun.status, "empty");
  assert.equal(events.length, 1, "sin evento repetido");
  assert.equal(calls.every((call) => call.method === "GET"), true);
  const syncState = await db.query<{ chat_status: string; chat_failures: number; chat_reason: string }>("select chat_status, chat_failures, chat_reason from of_sync_state where creator_id = 'c1'");
  assert.equal(syncState.rows[0]?.chat_status, "error", "el refresco no borra el error previo de sincronización");
  assert.equal(syncState.rows[0]?.chat_reason, "redirigido a login");

  const stored = await listThreadHistory(sql, "c1", FAN);
  assert.equal(stored.done, true, "el histórico antiguo sigue cerrado");
  const bodies = stored.messages.map((message) => message.body);
  assert.deepEqual(bodies, [
    "hola guapa",
    "We can make some content",
    "Babe, can we talk about this over a video call",
    "I don't talk about those topics here",
  ]);
  const byBody = new Map(stored.messages.map((message) => [message.body, message]));
  assert.equal(byBody.get("Babe, can we talk about this over a video call")?.authorId ?? null, null, "externo (Infloww): sin chatter");
  assert.equal(byBody.get("We can make some content")?.fromFan, true);
  assert.equal(byBody.get("I don't talk about those topics here")?.authorId, "ana");
  assert.equal(byBody.get("I don't talk about those topics here")?.authorName, "Ana");
  const babe = await db.query<{ matched_message_key: string | null }>("select matched_message_key from of_chat_outbound where id = 'ana-babe'");
  assert.equal(babe.rows[0]?.matched_message_key ?? null, null, "el pendiente sigue pendiente; no se reenvía ni se casa con otro");
  await db.close();
});

function msg(key: string, threadKey: string, fromFan: boolean, body = "x", sentAt = "2026-12-03T20:00:00.000Z"): ChatMessage {
  return {
    messageKey: key,
    threadKey,
    fanKey: threadKey,
    fromFan,
    body,
    sentAt,
    priceCents: null,
    purchased: null,
    fromUserId: fromFan ? threadKey : CREATOR_OF_ID,
    seen: null,
    automatic: false,
  };
}

function ofMessage(id: string, text: string, from: string, createdAt: string) {
  return { id, text, createdAt, fromUser: { id: from } };
}

function sqlOf(db: PGlite): ReadSql {
  return {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
}

function deps(calls: Array<{ url: string; method: string }>, respond: () => Response): SignedChatDeps {
  return {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: (init?.method ?? "GET").toUpperCase() });
      return respond();
    }) as typeof fetch,
  };
}

function json(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null, getSetCookie: () => [] },
    json: async () => body,
  } as unknown as Response;
}

function state(): StorageStateFile {
  const cookie = (name: string, value: string) => ({
    name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const,
  });
  return {
    cookies: [cookie("auth_id", CREATOR_OF_ID), cookie("sess", "ok")],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

/** OnlyFans en memoria: mensajes con id 1..total, páginas de 10 de más nuevo a más antiguo. */
function fakeThread(total: number, options: { withHasMore?: boolean } = {}) {
  const requests: Array<string | null> = [];
  const fetchPage = async (cursor: string | null): Promise<OpenThreadPage> => {
    requests.push(cursor);
    const top = cursor == null ? total : Number(cursor) - 1;
    const ids: number[] = [];
    for (let id = top; id >= 1 && ids.length < 10; id -= 1) ids.push(id);
    const messages = ids.map((id) => msg(String(id), FAN, id % 3 !== 0, `m${id}`));
    const oldest = ids.length ? ids[ids.length - 1]! : null;
    return {
      messages,
      retryAfterMs: 0,
      status: 200,
      reason: null,
      // Con withHasMore=false la respuesta no trae el campo (queda en false), como cuando OnlyFans lo omite.
      hasMore: options.withHasMore === false ? false : oldest != null && oldest > 1,
      cursor: oldest == null ? null : String(oldest),
    };
  };
  return { fetchPage, requests };
}

test("hueco: con más de 50 mensajes de fuera se guarda el cursor y las recargas siguientes cierran el hueco", async () => {
  now.value = 7_000_000;
  const db = new Map<string, string>();
  for (let id = 1; id <= 20; id += 1) db.set(String(id), messageSignature(msg(String(id), FAN, id % 3 !== 0, `m${id}`)));
  const thread = fakeThread(120);
  const { deps, saved, gapBox } = memDeps([], db, { fetchPage: thread.fetchPage });
  const first = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(thread.requests.length, 5, "tope de 5 páginas por refresco");
  assert.equal(first.status, "saved");
  assert.equal(first.saved, 50);
  assert.equal(first.gap, true, "sin enlazar: hay hueco y la pantalla lo dice");
  assert.equal(gapBox.value?.cursor, "71", "cursor del más antiguo de la última página (ids 120..71)");
  assert.equal(gapBox.value?.linkedTop, "20");
  // Antes de 15 s no se repite, pero sigue diciendo que hay hueco.
  now.value += 5_000;
  const early = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(early.status, "recent");
  assert.equal(early.gap, true);
  assert.equal(thread.requests.length, 5);
  // Segundo: primero la página reciente y después el hueco (5 páginas: 1 reciente + 4 del hueco).
  now.value += 20_000;
  const second = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(thread.requests[5], null, "con el hueco abierto se pide primero la página reciente");
  assert.equal(thread.requests[6], "71");
  assert.equal(second.saved, 40, "ids 70..31 (4 páginas del hueco; la primera se fue en la reciente)");
  assert.equal(second.gap, true);
  assert.equal(gapBox.value?.cursor, "31");
  // Tercero: sigue el hueco y enlaza con el 20.
  now.value += 20_000;
  const beforeThird = thread.requests.length;
  const third = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(thread.requests[beforeThird], null);
  assert.equal(thread.requests[beforeThird + 1], "31");
  assert.equal(third.gap, false);
  assert.equal(gapBox.value ?? null, null);
  const all = new Set(saved.flat().map((message) => Number(message.messageKey)));
  for (let id = 21; id <= 120; id += 1) assert.equal(all.has(id), true, `falta el mensaje ${id}`);
  for (let id = 1; id <= 120; id += 1) assert.equal(db.has(String(id)), true, `sin guardar ${id}`);
  // Cerrado: el siguiente refresco vuelve a pedir la página reciente.
  now.value += 20_000;
  const requests = thread.requests.length;
  await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(thread.requests[requests], null);
});

test("hueco: un reinicio del servidor no lo olvida (el cursor vive en la base)", async () => {
  now.value = 8_000_000;
  const db = new Map([["1", messageSignature(msg("1", FAN, true, "m1"))]]);
  const thread = fakeThread(80);
  const first = memDeps([], db, { fetchPage: thread.fetchPage });
  const got = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, first.deps);
  assert.equal(got.gap, true);
  // «Reinicio»: mapas de tiempos nuevos, mismo almacén del hueco y misma base.
  const restarted = memDeps([], db, { fetchPage: thread.fetchPage, gap: first.deps.gap });
  const again = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, restarted.deps);
  assert.equal(thread.requests[5], null, "tras el reinicio también pide primero la reciente");
  assert.equal(thread.requests[6], "31");
  assert.equal(again.gap, false);
});

test("hueco: si OnlyFans no manda hasMore, una página llena no cierra el hilo", async () => {
  now.value = 9_000_000;
  const db = new Map([["1", messageSignature(msg("1", FAN, true, "m1"))]]);
  const thread = fakeThread(35, { withHasMore: false });
  const { deps, gapBox } = memDeps([], db, { fetchPage: thread.fetchPage });
  const got = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(thread.requests.length, 4, "pide 35..26, 25..16, 15..6 y 5..1");
  assert.equal(got.gap, false, "enlaza con el mensaje 1");
  assert.equal(gapBox.value ?? null, null);
  assert.equal(db.size, 35);
  // Sin hasMore y sin cursor, también baja por el id más antiguo de la página.
  now.value += 20_000;
  const pages: OpenThreadPage[] = [
    { messages: Array.from({ length: 10 }, (_, i) => msg(String(900 - i), FAN, true)), retryAfterMs: 0, status: 200, reason: null, hasMore: false, cursor: null },
    { messages: [msg("890", FAN, true)], retryAfterMs: 0, status: 200, reason: null, hasMore: false, cursor: null },
  ];
  const asked: Array<string | null> = [];
  const nocursor = memDeps([], new Map([["5", "x"]]), { fetchPage: async (cursor) => { asked.push(cursor); return pages[asked.length - 1]!; } });
  const second = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, nocursor.deps);
  assert.deepEqual(asked, [null, "891"]);
  assert.equal(second.gap, false, "la página corta es el final");
});

test("hueco: con la base real el cursor se guarda, se lee y se cierra", async () => {
  const db = new PGlite();
  const dir = path.join(root, "migrations");
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(path.join(dir, file), "utf8"));
  }
  const sql = sqlOf(db);
  assert.equal(await readOpenGap(sql, "c1", FAN), null);
  await writeOpenGap(sql, "c1", FAN, { cursor: "71", linkedTop: "20" });
  await writeOpenGap(sql, "c1", FAN, { cursor: "21", linkedTop: "20" });
  const storedGap = await readOpenGap(sql, "c1", FAN);
  assert.equal(storedGap?.cursor, "21");
  assert.equal(storedGap?.linkedTop, "20");
  assert.equal(await readOpenGap(sql, "c1", "999"), null);
  assert.equal(await storedTopBelow(sql, "c1", FAN, "100"), null);
  await writeOpenGap(sql, "c1", FAN, null);
  assert.equal(await readOpenGap(sql, "c1", FAN), null);
});

test("prioridad: solo la primera apertura es de persona; el refresco de 45 s y el hueco van de fondo", () => {
  assert.equal(openThreadPriority(true), "ui");
  assert.equal(openThreadPriority(false), "background");
  assert.equal(openThreadPriority(undefined), "background");
});

test("interfaz: mientras hay hueco el hilo muestra «Trayendo mensajes que faltan…»", () => {
  assert.equal(openThreadGapBanner("c1:7", "c1:7", false), OPEN_THREAD_GAP_NOTICE);
  assert.equal(openThreadGapBanner("c1:7", "c1:8", false), null);
  assert.equal(openThreadGapBanner(null, "c1:7", false), null);
  assert.equal(openThreadGapBanner("c1:7", "c1:7", true), "Cargando mensajes anteriores…");
  assert.match(OPEN_THREAD_GAP_NOTICE, /Trayendo mensajes que faltan/);
  assert.equal(/api|cursor|linked_top|OnlyFans/i.test(OPEN_THREAD_GAP_NOTICE), false, "nada técnico para el chatter");
});

test("sonda A: un 120 suelto sobre el histórico 1..60 no cierra el hueco; faltan 61..110 y se rellenan después", async () => {
  now.value = 10_000_000;
  const db = new Map<string, string>();
  for (let id = 1; id <= 60; id += 1) db.set(String(id), messageSignature(msg(String(id), FAN, id % 3 !== 0, `m${id}`)));
  db.set("120", messageSignature(msg("120", FAN, true, "m120")));
  const thread = fakeThread(120);
  const { deps, gapBox } = memDeps([], db, { fetchPage: thread.fetchPage });
  const first = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(first.gap, true, "el 120 suelto no cuenta como enlace");
  assert.equal(gapBox.value?.linkedTop, "60");
  const missingAfterFirst: number[] = [];
  for (let id = 1; id <= 120; id += 1) if (!db.has(String(id))) missingAfterFirst.push(id);
  assert.equal(missingAfterFirst[0], 61);
  assert.equal(missingAfterFirst.at(-1), 70, "la primera oleada baja desde lo reciente hasta 71; no cierra por el 120 suelto");
  now.value += 20_000;
  const second = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(thread.requests[5], null, "después pide la reciente y luego el hueco");
  assert.equal(second.gap, false);
  assert.equal(gapBox.value, null);
  for (let id = 61; id <= 119; id += 1) assert.equal(db.has(String(id)), true, `falta ${id}`);
});

test("sonda B / enero: abrir un hilo vacío con mensajes viejos del fan no dispara avisos", async () => {
  const db = new PGlite();
  const dir = path.join(root, "migrations");
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(path.join(dir, file), "utf8"));
  }
  const sql = sqlOf(db);
  const january: ChatMessage[] = [];
  for (let id = 111; id <= 120; id += 1) january.push(msg(String(id), FAN, id % 3 !== 0, `m${id}`, "2026-01-01T10:00:00.000Z"));
  const fanCount = january.filter((message) => message.fromFan).length;
  assert.ok(fanCount >= 6, `fan messages=${fanCount}`);
  const silent = await saveChatRead(sql, "c1", { threads: [], messages: january, reason: null, jsonPaths: [], syncState: "keep", alerts: false });
  assert.equal(silent.length, 0);
  await sql.query("delete from of_chat_message where creator_id = $1", ["c1"]);
  const old = await saveChatRead(sql, "c1", {
    threads: [],
    messages: january,
    reason: null,
    jsonPaths: [],
    syncState: "keep",
    alerts: true,
    alertsAfter: new Date("2026-12-05T00:00:00.000Z").toISOString(),
  });
  assert.equal(old.length, 0, "el filtro por sent_at no avisa de enero");
  const fresh = await saveChatRead(sql, "c1", {
    threads: [],
    messages: [msg("200", FAN, true, "hola ahora", "2026-12-05T01:00:00.000Z")],
    reason: null,
    jsonPaths: [],
    syncState: "keep",
    alerts: true,
    alertsAfter: new Date("2026-12-05T00:00:00.000Z").toISOString(),
  });
  assert.equal(fresh.length, 1);
  // Refresco de un hilo vacío: solo la página reciente, y el save de «recent» no debe avisar si son de enero.
  const events: number[] = [];
  now.value = 11_000_000;
  const log: Array<string | null> = [];
  const { deps } = memDeps([], new Map(), {
    now: () => Date.parse("2026-12-05T12:00:00.000Z"),
    lastAt: new Map(),
    fetchPage: async (cursor) => {
      log.push(cursor);
      return {
        messages: january,
        retryAfterMs: 0,
        status: 200,
        reason: null,
        hasMore: true,
        cursor: "111",
      };
    },
    save: async (messages, source) => {
      const ev = await saveChatRead(sql, "c2", {
        threads: [],
        messages,
        reason: null,
        jsonPaths: [],
        syncState: "keep",
        alerts: source === "recent",
        alertsAfter: source === "recent" ? new Date(Date.now() - 15 * 60_000).toISOString() : undefined,
      });
      events.push(ev.length);
    },
  });
  const got = await refreshOpenThread({ creatorId: "c2", threadKey: FAN }, deps);
  assert.equal(got.status, "saved");
  assert.equal(got.gap, false, "hilo vacío: basta la página reciente");
  assert.deepEqual(events, [0]);
  assert.equal(log.length, 1);
});

test("sonda C: con el hueco abierto se pide primero la página reciente y entran los mensajes nuevos de arriba", async () => {
  now.value = 12_000_000;
  const db = new Map<string, string>();
  db.set("5", messageSignature(msg("5", FAN, true, "m5")));
  const firstThread = fakeThread(120);
  const first = memDeps([], db, { fetchPage: firstThread.fetchPage, minGapMs: 0 });
  await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, first.deps);
  assert.equal(first.gapBox.value?.cursor, "71");
  const log: Array<string | null> = [];
  const newer = fakeThread(140);
  first.deps.fetchPage = async (cursor) => {
    const page = await newer.fetchPage(cursor);
    log.push(cursor);
    return page;
  };
  now.value += 20_000;
  const second = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, first.deps);
  assert.equal(log[0], null, "primero la página reciente");
  assert.equal(log.includes("71"), true, log.join(","));
  assert.equal(db.has("140"), true);
  assert.equal(db.has("131"), true);
  for (let id = 121; id <= 140; id += 1) assert.equal(db.has(String(id)), true, `falta el nuevo ${id}`);
  assert.equal(second.gap, true);
});

test("sonda D: una sola promesa en curso por hilo, el segundo refresco no lanza otra oleada", async () => {
  now.value = 13_000_000;
  const db = new Map([["5", messageSignature(msg("5", FAN, true, "m5"))]]);
  const inflight = new Map();
  const lastAt = new Map<string, number>();
  const log: Array<string | null> = [];
  let delay = 0;
  const thread = fakeThread(120);
  const { deps } = memDeps([], db, {
    lastAt,
    inflight,
    minGapMs: 10,
    fetchPage: async (cursor) => {
      log.push(cursor);
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return thread.fetchPage(cursor);
    },
  });
  delay = 30;
  const a = refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  await new Promise((resolve) => setTimeout(resolve, 15));
  const b = refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.status, rb.status);
  assert.equal(ra.saved, rb.saved);
  assert.equal(log.length, 5, "una sola oleada de páginas");
  assert.equal(ra.gap, true);
});

test("saveChatRead no carga todas las message_key de la creadora y gap.set(null) cierra el hueco", async () => {
  const db = new PGlite();
  const dir = path.join(root, "migrations");
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(path.join(dir, file), "utf8"));
  }
  const sql = sqlOf(db);
  const other: ChatMessage[] = [];
  for (let id = 1; id <= 80; id += 1) other.push(msg(String(id), "1", true, `o${id}`));
  await saveChatRead(sql, "c1", { threads: [], messages: other, reason: null, jsonPaths: [], alerts: false });
  const fresh = await saveChatRead(sql, "c1", {
    threads: [],
    messages: [msg("900", FAN, true, "nuevo", "2026-12-05T12:00:00.000Z")],
    reason: null,
    jsonPaths: [],
    alerts: true,
    alertsAfter: "2026-12-05T00:00:00.000Z",
  });
  assert.equal(fresh.length, 1, "solo mira las claves que se están guardando, no las 80 de otro hilo");
  await writeOpenGap(sql, "c1", FAN, { cursor: "71", linkedTop: "20", upperCursor: "131" });
  await writeOpenGap(sql, "c1", FAN, null);
  assert.equal(await readOpenGap(sql, "c1", FAN), null);
});

/** Imports que no son solo de tipos (los de tipos se borran al compilar). */
function valueImports(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)) found.push(match[1]);
  for (const match of source.matchAll(/^\s*import\s+"([^"]+)"/gm)) found.push(match[1]);
  return found;
}

test("interfaz: real-chats.tsx no arrastra al navegador módulos de servidor (playwright, pg, node:*)", async () => {
  const seen = new Set<string>();
  const bad: string[] = [];
  async function walk(file: string): Promise<void> {
    if (seen.has(file)) return;
    seen.add(file);
    const source = await readFile(file, "utf8");
    for (const spec of valueImports(source)) {
      if (/^(playwright|playwright-core|pg|@electric-sql\/pglite|undici|node:)/.test(spec)) bad.push(`${path.relative(root, file)} → ${spec}`);
      if (!spec.startsWith(".")) continue;
      const target = path.resolve(path.dirname(file), spec);
      await readFile(target, "utf8").then(() => walk(target), () => undefined);
    }
  }
  const page = path.join(root, "src/features/real-chats.tsx");
  for (const spec of valueImports(await readFile(page, "utf8"))) {
    if (!spec.startsWith(".") || !spec.includes("server/")) continue;
    await walk(path.resolve(path.dirname(page), spec));
  }
  assert.deepEqual(bad, [], "lo que importa la página del chat desde server/ no puede tocar módulos solo de servidor");
  assert.ok(seen.has(path.join(root, "server/of-sessions/sync/open-thread-banner.ts")), "el aviso del hilo sale del módulo sin imports");
  assert.equal(seen.has(path.join(root, "server/of-sessions/sync/open-thread-refresh.ts")), false, "real-chats.tsx no importa open-thread-refresh (arrastra chat-store y live/debug)");
});

test("migraciones: la 0089 queda como se aplicó y las columnas nuevas llegan con la 0092, también a bases que ya tenían la 0089", async () => {
  const dir = path.join(root, "migrations");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const gap = files.find((name) => name.startsWith("0089_"))!;
  const next = files.find((name) => name.startsWith("0092_"));
  assert.ok(next, "la ampliación va en la 0092 (0088 traductor, 0090 índice del chat, 0091 reservada a la escucha)");
  const original = await readFile(path.join(dir, gap), "utf8");
  assert.equal(/linked_top|upper_cursor/.test(original), false, "la 0089 no se modifica: las bases que ya la aplicaron no la repiten");
  const extra = await readFile(path.join(dir, next), "utf8");
  const before = files.filter((name) => name < next);

  // Base que ya tenía la 0089 original con una fila abierta: la 0092 añade las columnas y conserva la fila.
  const db = new PGlite();
  for (const file of before) await db.exec(await readFile(path.join(dir, file), "utf8"));
  await db.exec("insert into of_chat_open_gap (creator_id, thread_key, cursor) values ('c1', '7', '50')");
  await db.exec(extra);
  await db.exec(extra);
  const sql = sqlOf(db);
  assert.deepEqual(await readOpenGap(sql, "c1", "7"), { cursor: "50", linkedTop: null, upperCursor: null });
  await writeOpenGap(sql, "c1", "7", { cursor: "40", linkedTop: "60", upperCursor: "90" });
  assert.deepEqual(await readOpenGap(sql, "c1", "7"), { cursor: "40", linkedTop: "60", upperCursor: "90" });

  // Base que aplicó la 0089 ya modificada (head anterior de este PR): la 0092 no falla ni duplica.
  const modified = new PGlite();
  for (const file of before) {
    const text = await readFile(path.join(dir, file), "utf8");
    await modified.exec(file === gap ? text.replace("cursor text not null,", "cursor text not null,\n  linked_top text,\n  upper_cursor text,") : text);
  }
  await modified.exec(extra);
  await writeOpenGap(sqlOf(modified), "c1", "8", { cursor: "1", linkedTop: "2", upperCursor: null });
  assert.deepEqual(await readOpenGap(sqlOf(modified), "c1", "8"), { cursor: "1", linkedTop: "2", upperCursor: null });
});
