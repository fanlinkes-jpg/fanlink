import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { test } from "node:test";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import {
  accountApiYieldWaiting, awaitAccountGap, clearAccountChatPace, REQUEST_GAP_MS, startAccountChatSearch, withAccountApiChat, withAccountApiSend,
} from "../sync/api-list-pace.ts";
import { chatSearchPartialNote, CHAT_SEARCH_MAX_TOTAL_MS, fetchSignedChatSearch, type ChatSearchPartialReason } from "../sync/of-chat-api.ts";
import { listChats, saveChatRead } from "../sync/chat-store.ts";
import { parseChatList } from "../sync/chats.ts";
import type { ReadSql } from "../sync/store.ts";
import type { SignRules } from "../sync/of-sign.ts";

// Seguimiento #37 (auditor). Sin probar contra OnlyFans: respuestas inventadas con la forma que ya lee el código.
// Reloj virtual, accountId y usersGap reales (awaitAccountGap), cola real (withAccountApiChat / withAccountApiSend).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const rules: SignRules = { staticParam: "param", format: "1:{}:{:x}:2", checksumIndexes: [0, 1], checksumConstants: [50, 50], checksumConstant: 10, appToken: "token", removeHeaders: ["user-id"] };

function state(): StorageStateFile {
  const cookie = (name: string, value: string) => ({ name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const });
  return { cookies: [cookie("auth_id", "42"), cookie("sess", "ok")], origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }] };
}
function json(body: unknown): Response {
  return { status: 200, ok: true, headers: { get: () => null, getSetCookie: () => [] }, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
}
function failing(status: number, headers: Record<string, string> = {}): Response {
  return { status, ok: false, headers: { get: (key: string) => headers[key.toLowerCase()] ?? null, getSetCookie: () => [] }, json: async () => ({}), text: async () => "{}" } as unknown as Response;
}
const bare = (id: number, unread: number | null = 0) => ({
  id, withUser: { id },
  lastMessage: { id: id * 10, text: "hola", createdAt: "2026-12-02T10:00:00.000Z", fromUser: { id } },
  ...(unread == null ? {} : { unreadMessagesCount: unread }),
});

type Kind = "users/list" | "ficha" | string;
function kindOf(url: URL): Kind {
  return url.pathname.includes("/users/list") ? "users/list" : /\/users\/\d+$/.test(url.pathname) ? "ficha" : "search" + url.searchParams.get("offset");
}

/**
 * Repite la medición del auditor (pr37-d017545-probe-*): una búsqueda de 5 páginas por la cola de chat y un envío que
 * se encola cuando va la petición `sendAtRequest` (o durante la espera del hueco nº `sendAtSleep`).
 */
async function measure(opts: {
  acc: string;
  /** El /users/list trae nombres (caso normal) o no (peor caso: una ficha por fan sin nombre). */
  names: boolean;
  sendAtRequest?: number;
  sendAtSleep?: number;
  sendBeforeStart?: boolean;
  maxTotalMs?: number;
  shouldAbort?: () => boolean;
  useFix?: boolean;
}) {
  clearAccountChatPace();
  let virtual = 1_700_000_000_000;
  const now = () => virtual;
  let sleeps = 0;
  const t0 = virtual;
  const log: string[] = [];
  let requests = 0;
  let sendEnqueued: { at: number; requests: number } | null = null;
  let sendStarted: { at: number; requests: number } | null = null;
  let send: Promise<void> | null = null;
  const enqueue = () => {
    sendEnqueued = { at: virtual - t0, requests };
    send = withAccountApiSend(opts.acc, async () => { sendStarted = { at: virtual - t0, requests }; });
  };
  const sleep = async (ms: number) => {
    sleeps += 1;
    virtual += ms;
    if (opts.sendAtSleep === sleeps && !send) enqueue();
  };
  const fetchFn = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requests += 1;
    const kind = kindOf(url);
    log.push(`${requests}:${kind}@${Math.round((virtual - t0) / 100) / 10}s`);
    if (opts.sendAtRequest === requests && !send) enqueue();
    if (kind === "users/list") {
      if (!opts.names) return json({});
      return json(url.searchParams.getAll("cl[]").map((id) => ({ id: Number(id), name: "Fan " + id, username: "fan" + id })));
    }
    if (kind === "ficha") return json({});
    const start = Number(url.searchParams.get("offset"));
    return json({ list: Array.from({ length: 10 }, (_, i) => bare(1000 + start + i)), hasMore: true });
  }) as typeof fetch;
  const result = await withAccountApiChat(opts.acc, async () => {
    if (opts.sendBeforeStart) enqueue();
    return fetchSignedChatSearch(state(), {
      rules, now, fetch: fetchFn, accountId: opts.acc, sleep,
      usersGap: () => awaitAccountGap(opts.acc, now, sleep, REQUEST_GAP_MS),
      ...(opts.useFix === false ? {} : { shouldYield: () => accountApiYieldWaiting(opts.acc) }),
      ...(opts.shouldAbort ? { shouldAbort: opts.shouldAbort } : {}),
      ...(opts.maxTotalMs ? { maxTotalMs: opts.maxTotalMs } : {}),
    }, { query: "ana", offset: 0 });
  });
  await send;
  const enq = sendEnqueued as { at: number; requests: number } | null;
  const started = sendStarted as { at: number; requests: number } | null;
  return { result, requests, log, searchSeconds: (virtual - t0) / 1000, enq, started, waitedMs: enq && started ? started.at - enq.at : null, requestsBeforeSend: enq && started ? started.requests - enq.requests : null };
}

test("MEDICIÓN peor caso (sin arreglo: sin ceder ni tope, como en main 8c816d6): el envío espera hasta que acaba toda la búsqueda", async () => {
  const before = await measure({ acc: "acc-pc-antes", names: false, sendAtRequest: 6, useFix: false, maxTotalMs: 1e12 });
  console.log("ANTES peor caso " + JSON.stringify({ requests: before.requests, searchSeconds: before.searchSeconds, sendEnqueuedAt: before.enq, sendStartedAt: before.started, waitedMs: before.waitedMs, requestsBeforeSend: before.requestsBeforeSend }));
  assert.equal(before.requests, 35);
  assert.equal(before.waitedMs, 43_500);
});

test("peor caso con arreglo: un envío encolado a mitad de la búsqueda arranca antes de la siguiente petición y la búsqueda devuelve lo parcial", async () => {
  const after = await measure({ acc: "acc-pc-despues", names: false, sendAtRequest: 6 });
  console.log("DESPUÉS peor caso " + JSON.stringify({ requests: after.requests, searchSeconds: after.searchSeconds, sendEnqueuedAt: after.enq, sendStartedAt: after.started, waitedMs: after.waitedMs, requestsBeforeSend: after.requestsBeforeSend, log: after.log.join(" ") }));
  assert.equal(after.requests, 6, "no sale ninguna petición después de que el envío se encoló");
  assert.equal(after.requestsBeforeSend, 0, "el envío espera 0 peticiones más");
  assert.equal(after.waitedMs, 0);
  assert.equal(after.result.threads.length, 10, "devuelve lo reunido");
  assert.equal(after.result.hasMore, true);
  assert.equal(after.result.partialReason, "yielded");
  assert.equal(after.result.reason, null, "ceder no es un error");
});

test("caso normal: el envío se encola en la petición 3 (justo al pedir la página 2) y arranca antes de la siguiente", async () => {
  const before = await measure({ acc: "acc-n-antes", names: true, sendAtRequest: 3, useFix: false, maxTotalMs: 1e12 });
  console.log("ANTES caso normal " + JSON.stringify({ requests: before.requests, searchSeconds: before.searchSeconds, waitedMs: before.waitedMs }));
  assert.equal(before.waitedMs, 10_500);
  const after = await measure({ acc: "acc-n-despues", names: true, sendAtRequest: 3 });
  console.log("DESPUÉS caso normal " + JSON.stringify({ requests: after.requests, searchSeconds: after.searchSeconds, waitedMs: after.waitedMs, requestsBeforeSend: after.requestsBeforeSend, log: after.log.join(" ") }));
  assert.equal(after.requests, 3);
  assert.equal(after.requestsBeforeSend, 0);
  assert.equal(after.result.threads.length, 20);
  assert.equal(after.result.hasMore, true);
  assert.equal(after.result.partialReason, "yielded");
});

test("un envío que llega mientras se espera el hueco de 1,5 s tampoco deja salir la petición siguiente", async () => {
  // sleep nº 3 = hueco antes de la petición nº 4 del peor caso (ficha).
  const run = await measure({ acc: "acc-hueco", names: false, sendAtSleep: 3 });
  assert.equal(run.enq?.requests, 3);
  assert.equal(run.requests, 3, "la petición que iba a salir tras el hueco no sale");
  assert.equal(run.requestsBeforeSend, 0);
  assert.equal(run.result.partialReason, "yielded");
});

test("la primera petición siempre sale aunque ya haya un envío esperando (no se queda sin avanzar)", async () => {
  const run = await measure({ acc: "acc-primera", names: false, sendBeforeStart: true });
  assert.equal(run.requests, 1, "solo la página 1");
  assert.equal(run.requestsBeforeSend, 1, "el envío espera como mucho esa petición");
  assert.equal(run.result.threads.length, 10);
  assert.equal(run.result.partialReason, "yielded");
});

test("sin envíos esperando la búsqueda sigue como antes hasta el tope de tiempo de ~12 s", async () => {
  assert.equal(CHAT_SEARCH_MAX_TOTAL_MS, 12_000);
  const run = await measure({ acc: "acc-tope", names: false });
  assert.equal(run.result.partialReason, "time_limit");
  assert.equal(run.result.hasMore, true);
  assert.ok(run.result.threads.length >= 10 && run.result.threads.length < 50);
  assert.ok(run.searchSeconds <= 12 + REQUEST_GAP_MS / 1000, `paró a ${run.searchSeconds} s`);
  assert.ok(run.requests < 35, `${run.requests} peticiones en vez de 35`);
  // Con un tope más largo vuelve a llegar a las 5 páginas.
  const long = await measure({ acc: "acc-tope-largo", names: true, maxTotalMs: 120_000 });
  assert.equal(long.result.threads.length, 50);
  assert.equal(long.result.partialReason, "page_limit");
});

test("una búsqueda sin envíos ni tope (caso normal) termina completa y no marca parcial salvo por el tope de páginas", async () => {
  clearAccountChatPace();
  let virtual = 1_700_000_000_000;
  const now = () => virtual;
  const sleep = async (ms: number) => { virtual += ms; };
  const read = await fetchSignedChatSearch(state(), {
    rules, now, accountId: "acc-corta", sleep, shouldYield: () => accountApiYieldWaiting("acc-corta"), usersGap: () => awaitAccountGap("acc-corta", now, sleep, REQUEST_GAP_MS),
    fetch: (async () => json({ list: [bare(1, 0), bare(2, 0)], hasMore: false })) as typeof fetch,
  }, { query: "ana", offset: 0 });
  assert.equal(read.partialReason, null);
  assert.equal(read.hasMore, false);
});

test("la búsqueda de otro chatter en la misma cuenta no corta la mía; la mía sí corta la anterior mía", () => {
  const mine = startAccountChatSearch("acc-cambia", "chatter-1");
  const theirs = startAccountChatSearch("acc-cambia", "chatter-2");
  assert.equal(mine.superseded(), false);
  assert.equal(theirs.superseded(), false);
  const newer = startAccountChatSearch("acc-cambia", "chatter-1");
  assert.equal(mine.superseded(), true);
  assert.equal(newer.superseded(), false);
  assert.equal(theirs.superseded(), false);
  assert.equal(startAccountChatSearch("otra-cuenta", "chatter-1").superseded(), false);
  assert.equal(newer.superseded(), false);
});

test("al cambiar la consulta, la búsqueda vieja se corta antes de su siguiente petición", async () => {
  clearAccountChatPace();
  let virtual = 1_700_000_000_000;
  const now = () => virtual;
  const sleep = async (ms: number) => { virtual += ms; };
  const acc = "acc-supersede";
  const first = startAccountChatSearch(acc, "chatter-1");
  const urls: string[] = [];
  const read = await withAccountApiChat(acc, () => fetchSignedChatSearch(state(), {
    rules, now, accountId: acc, sleep, usersGap: () => awaitAccountGap(acc, now, sleep, REQUEST_GAP_MS),
    shouldAbort: () => first.superseded(),
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(kindOf(url));
      if (urls.length === 2) startAccountChatSearch(acc, "chatter-1"); // el chatter cambió la consulta
      if (kindOf(url) === "users/list") return json(url.searchParams.getAll("cl[]").map((id) => ({ id: Number(id), name: "Fan " + id })));
      return json({ list: Array.from({ length: 10 }, (_, i) => bare(3000 + i)), hasMore: true });
    }) as typeof fetch,
  }, { query: "ana", offset: 0 }));
  assert.deepEqual(urls, ["search0", "users/list"], "tras cambiar la consulta no sale otra página");
  assert.equal(read.partialReason, "superseded");
  assert.equal(read.threads.length, 10);
  // Si ya estaba cambiada antes de empezar, no sale ninguna petición.
  const stale = startAccountChatSearch(acc, "chatter-9");
  startAccountChatSearch(acc, "chatter-9");
  const none = await fetchSignedChatSearch(state(), {
    rules, now, accountId: acc, sleep, shouldAbort: () => stale.superseded(),
    fetch: (async () => { throw new Error("no debía pedir"); }) as typeof fetch,
  }, { query: "ana", offset: 0 });
  assert.equal(none.partialReason, "superseded");
  assert.equal(none.threads.length, 0);
});

test("partialReason cuando OnlyFans corta la página 2 con 429, 401 o 503 (y el aviso no es técnico)", async () => {
  const expected: Record<string, ChatSearchPartialReason> = { "429": "rate_limited", "401": "session_rejected", "503": "unavailable", "400": "signature_rejected" };
  for (const mode of Object.keys(expected)) {
    clearAccountChatPace();
    let virtual = 1_700_000_000_000;
    const now = () => virtual;
    const sleep = async (ms: number) => { virtual += ms; };
    const acc = "acc-" + mode;
    const read = await fetchSignedChatSearch(state(), {
      rules, now, accountId: acc, sleep, usersGap: () => awaitAccountGap(acc, now, sleep, REQUEST_GAP_MS),
      fetch: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (kindOf(url) === "users/list") return json(url.searchParams.getAll("cl[]").map((id) => ({ id: Number(id), name: "Fan " + id })));
        if (Number(url.searchParams.get("offset")) >= 10) return failing(Number(mode), mode === "429" ? { "retry-after": "30" } : {});
        return json({ list: Array.from({ length: 10 }, (_, i) => bare(2000 + i)), hasMore: true });
      }) as typeof fetch,
    }, { query: "ana", offset: 0 });
    assert.equal(read.threads.length, 10, mode);
    assert.equal(read.hasMore, true, mode);
    assert.equal(read.partialReason, expected[mode], mode);
  }
});

test("partialReason: corte de red a mitad es «unavailable» y las páginas que llegaron se conservan", async () => {
  clearAccountChatPace();
  let virtual = 1_700_000_000_000;
  const now = () => virtual;
  const sleep = async (ms: number) => { virtual += ms; };
  let n = 0;
  const read = await fetchSignedChatSearch(state(), {
    rules, now, accountId: "acc-red", sleep, usersGap: () => awaitAccountGap("acc-red", now, sleep, REQUEST_GAP_MS),
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (kindOf(url) === "users/list") return json(url.searchParams.getAll("cl[]").map((id) => ({ id: Number(id), name: "Fan " + id })));
      n += 1;
      if (n === 2) throw new Error("ECONNRESET");
      return json({ list: Array.from({ length: 10 }, (_, i) => bare(4000 + i)), hasMore: true });
    }) as typeof fetch,
  }, { query: "ana", offset: 0 });
  assert.equal(read.threads.length, 10);
  assert.equal(read.partialReason, "unavailable");
});

test("el aviso al chatter dice el motivo en lenguaje sencillo, sin códigos ni nombres técnicos", () => {
  const reasons: Array<ChatSearchPartialReason | null> = ["yielded", "time_limit", "superseded", "rate_limited", "session_rejected", "signature_rejected", "unavailable", "page_limit", null];
  for (const reason of reasons) {
    const note = chatSearchPartialNote(reason);
    assert.match(note, /\S/);
    assert.doesNotMatch(note, /\b(429|401|400|50\d|HTTP|API|JSON|offset|users\/list|timeout|firma)\b/i, `${reason}: ${note}`);
  }
  assert.equal(chatSearchPartialNote("page_limit"), "Hay más resultados en OnlyFans.");
  assert.equal(chatSearchPartialNote(null), "Hay más resultados en OnlyFans.");
  for (const reason of ["yielded", "time_limit", "rate_limited", "session_rejected", "unavailable"] as const) {
    assert.ok(chatSearchPartialNote(reason).startsWith("Hay más resultados en OnlyFans."), reason);
  }
  assert.notEqual(chatSearchPartialNote("yielded"), chatSearchPartialNote("rate_limited"));
});

test("cableado: la lupa pasa shouldYield con la cuenta, shouldAbort y el contrato lleva partialReason", async () => {
  const source = await readFile(path.join(root, "server/of-sessions/sync/signed-views.ts"), "utf8");
  const call = source.slice(source.indexOf("withAccountApiChat(account.id, () => fetchSignedChatSearch"));
  const block = call.slice(0, call.indexOf("{ query: input.query"));
  assert.match(block, /shouldYield: \(\) => accountApiYieldWaiting\(account\.id\)/);
  assert.match(block, /shouldAbort: \(\) => search\.superseded\(\)/);
  assert.match(source, /startAccountChatSearch\(account\.id, userId\)/);
  assert.match(source, /partialReason: ChatSearchPartialReason \| null;/);
});

const CHAT_SCHEMA = ["0007_of_reads.sql", "0008_sync_schedule.sql", "0009_of_chats.sql", "0013_chat_price.sql", "0018_chat_preview.sql", "0019_chat_author.sql", "0063_staff_employees.sql", "0065_staff_roles.sql", "0064_outbound_author_name.sql", "0020_chat_card.sql", "0021_fan_profile.sql", "0022_message_media.sql", "0024_outbound_schedule.sql", "0025_outbound_send.sql", "0026_chat_history.sql", "0045_chat_unread_null.sql"];
async function withChatDb(run: (sql: ReadSql) => Promise<void>): Promise<void> {
  const pg = new PGlite();
  const dir = path.resolve(root, "migrations");
  try {
    for (const name of CHAT_SCHEMA) await pg.exec(await readFile(path.join(dir, name), "utf8"));
    await run({ async query<T>(text: string, params?: unknown[]): Promise<T[]> { return (await pg.query<T>(text, params)).rows; } });
  } finally {
    await pg.close();
  }
}

async function searchAndGuardar(sql: ReadSql, acc: string, body: unknown): Promise<void> {
  clearAccountChatPace();
  let virtual = 1_700_000_000_000;
  const now = () => virtual;
  const sleep = async (ms: number) => { virtual += ms; };
  const read = await fetchSignedChatSearch(state(), {
    rules, now, accountId: acc, sleep, usersGap: () => awaitAccountGap(acc, now, sleep, REQUEST_GAP_MS),
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (kindOf(url) === "users/list") return json(url.searchParams.getAll("cl[]").map((id) => ({ id: Number(id), name: "Fan " + id })));
      return json(body);
    }) as typeof fetch,
  }, { query: "fan", offset: 0 });
  await saveChatRead(sql, "c-unread", { reason: null, jsonPaths: [], threads: read.threads, messages: [], list: "head" });
}

test("la búsqueda con un 0 real de OnlyFans limpia el contador de no leídos; si OnlyFans no lo manda, se conserva", async () => {
  await withChatDb(async (sql) => {
    const unread = async () => (await listChats(sql, ["c-unread"])).threads.find((row) => row.threadKey === "9")?.unread;
    await searchAndGuardar(sql, "acc-u1", { list: [bare(9, 3)], hasMore: false });
    assert.equal(await unread(), 3);
    // La búsqueda no trae el campo: no se inventa un 0, se conserva el 3.
    assert.equal(parseChatList({ list: [bare(9, null)] }, "42")[0]?.unread, null);
    await searchAndGuardar(sql, "acc-u2", { list: [bare(9, null)], hasMore: false });
    assert.equal(await unread(), 3, "sin campo no se pisa");
    // OnlyFans manda un 0 real: el contador se limpia.
    await searchAndGuardar(sql, "acc-u3", { list: [bare(9, 0)], hasMore: false });
    assert.equal(await unread(), 0, "un 0 real limpia el contador");
  });
});
