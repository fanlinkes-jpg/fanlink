import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { listThreadHistory, markHistory, saveChatRead } from "../sync/chat-store.ts";
import type { ChatMessage } from "../sync/chats.ts";
import { fetchOlderChatPage, type SignedChatDeps } from "../sync/of-chat-api.ts";
import { refreshOpenThread, type OpenThreadPage } from "../sync/open-thread-refresh.ts";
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

test("guarda solo los mensajes del hilo pedido y no repite antes de 15 s", async () => {
  let fetches = 0;
  const saved: ChatMessage[][] = [];
  const lastAt = new Map<string, number>();
  let now = 1_000_000;
  const deps = {
    now: () => now,
    lastAt,
    fetchRecent: async (): Promise<OpenThreadPage> => {
      fetches += 1;
      return { messages: [msg("a", FAN, true), msg("b", "otro", true)], retryAfterMs: 0, status: 200, reason: null };
    },
    save: async (messages: ChatMessage[]) => {
      saved.push(messages);
    },
  };
  const first = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.deepEqual(first, { status: "saved", saved: 1, retryAfterMs: 0 });
  assert.deepEqual(saved[0]!.map((message) => message.messageKey), ["a"]);
  now += 5_000;
  const again = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(again.status, "recent");
  assert.equal(fetches, 1);
  now += 11_000;
  await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, deps);
  assert.equal(fetches, 2);
});

test("un 429 deja la espera y no guarda; un 401 avisa de la sesión", async () => {
  const saves: number[] = [];
  let rejected = 0;
  const wait = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, {
    now: () => 0,
    lastAt: new Map(),
    fetchRecent: async () => ({ messages: [], retryAfterMs: 30_000, status: 429, reason: "429" }),
    save: async (messages) => {
      saves.push(messages.length);
    },
  });
  assert.deepEqual(wait, { status: "wait", saved: 0, retryAfterMs: 30_000 });
  const denied = await refreshOpenThread({ creatorId: "c1", threadKey: FAN }, {
    now: () => 0,
    lastAt: new Map(),
    fetchRecent: async () => ({ messages: [], retryAfterMs: 0, status: 401, reason: "401" }),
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

  const calls: Array<{ url: string; method: string }> = [];
  const respond = () => json(200, {
    list: [
      ofMessage("904", "I don't talk about those topics here", CREATOR_OF_ID, "2026-12-03T20:33:30.000Z"),
      ofMessage("903", "Babe, can we talk about this over a video call", CREATOR_OF_ID, "2026-12-03T20:33:00.000Z"),
      ofMessage("902", "We can make some content", FAN, "2026-12-03T20:31:00.000Z"),
    ],
    hasMore: true,
  });
  const run = (now: number) => refreshOpenThread({ creatorId: "c1", threadKey: FAN }, {
    now: () => now,
    lastAt: new Map(),
    fetchRecent: () => fetchOlderChatPage(state(), deps(calls, respond), { threadKey: FAN, fanKey: FAN, accountUserId: CREATOR_OF_ID, oldestMessageId: null }),
    save: async (messages) => {
      await saveChatRead(sql, "c1", { threads: [], messages, reason: null, jsonPaths: [] });
    },
  });
  assert.equal((await run(1)).saved, 3);
  assert.equal((await run(100_000)).saved, 3);
  assert.equal(calls.every((call) => call.method === "GET"), true);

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
