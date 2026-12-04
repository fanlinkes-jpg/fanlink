import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { saveChatRead } from "../sync/chat-store.ts";
import { markChatMessageUnsent } from "../sync/message-actions.ts";
import { keepUnsentThumbs, KEPT_THUMB_MAX_BYTES, readKeptThumb } from "../sync/unsend-media.ts";
import { handleChatMedia } from "../http/vault-http.ts";
import type { ChatMessage } from "../sync/chats.ts";
import type { ReadSql } from "../sync/store.ts";

// Sin llamadas a OnlyFans: los bytes y las lecturas son simulados.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
const owner = { userId: "dueña", role: "owner" as const, perms: [] as string[], creatorIds: [] as string[] };
const PREVIEW = "https://cdn2.onlyfans.com/files/thumb.jpg";

async function database(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  const dir = path.join(root, "migrations");
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort()) {
    await pg.exec(await readFile(path.join(dir, file), "utf8"));
  }
  return { pg, sql: { query: async (text, params) => (await pg.query(text, params)).rows as never } };
}

function message(partial: Partial<ChatMessage>): ChatMessage {
  return {
    messageKey: "m1", threadKey: "77", fanKey: "77", fromFan: false, body: "desbloquea bb", sentAt: "2026-12-04T20:00:00.000Z",
    priceCents: 4000, purchased: false, fromUserId: null, seen: null, automatic: false,
    mediaCount: 1, mediaSeconds: null, mediaPreview: PREVIEW,
    media: [{ kind: "foto", seconds: null, preview: PREVIEW, full: null, locked: true, priceCents: 4000, paid: false, opened: null }],
    ...partial,
  };
}

const empty = { threads: [], reason: null, jsonPaths: [], list: "none" as const };

async function row(sql: ReadSql) {
  const rows = await sql.query<Record<string, unknown>>(
    "select body, price_cents, media_count, media_seconds, media_preview, media_json, unsended from of_chat_message where creator_id = 'jose' and message_key = 'm1'",
  );
  return rows[0]!;
}

test("un mensaje anulado conserva body, precio y media al resincronizar sin media", async () => {
  const db = await database();
  try {
    await saveChatRead(db.sql, "jose", { ...empty, messages: [message({})] });
    await markChatMessageUnsent(db.sql, { creatorId: "jose", messageId: "m1", byId: "u", byName: "Ana", at: "2026-12-04T21:00:00.000Z" });
    const before = await row(db.sql);
    await saveChatRead(db.sql, "jose", { ...empty, messages: [message({ body: "", priceCents: null, mediaCount: 0, mediaPreview: null, media: null })] });
    const after = await row(db.sql);
    assert.equal(after.unsended, true);
    assert.equal(after.body, "desbloquea bb");
    assert.equal(Number(after.price_cents), 4000);
    assert.equal(Number(after.media_count), 1);
    assert.equal(after.media_preview, PREVIEW);
    assert.equal(after.media_json, before.media_json);
    assert.ok(String(after.media_json).includes("thumb.jpg"));
  } finally {
    await db.pg.close();
  }
});

test("un mensaje no anulado sí se actualiza con lo que manda OnlyFans", async () => {
  const db = await database();
  try {
    await saveChatRead(db.sql, "jose", { ...empty, messages: [message({})] });
    await saveChatRead(db.sql, "jose", { ...empty, messages: [message({ body: "nuevo", priceCents: null, mediaCount: 0, mediaPreview: null, media: null })] });
    const after = await row(db.sql);
    assert.equal(after.body, "nuevo");
    assert.equal(after.price_cents, null);
    assert.equal(Number(after.media_count), 0);
    assert.equal(after.media_preview, null);
  } finally {
    await db.pg.close();
  }
});

test("al anular se guarda la miniatura y /api/chat-media la sirve aunque OnlyFans ya no la dé", async () => {
  const db = await database();
  try {
    await saveChatRead(db.sql, "jose", { ...empty, messages: [message({})] });
    const asked: string[] = [];
    const kept = await keepUnsentThumbs(db.sql, { creatorId: "jose", messageKey: "m1" }, async (url) => {
      asked.push(url);
      return { status: 200, body: jpeg, contentType: "image/jpeg" };
    });
    assert.equal(kept, 1);
    assert.deepEqual(asked, [PREVIEW]);
    const stored = await readKeptThumb(db.sql, "jose", "m1", 0);
    assert.deepEqual(stored && [...stored.body], [...jpeg]);
    const deps = {
      session: async () => owner,
      findMedia: async () => ({ url: PREVIEW }),
      fetchBytes: async () => ({ status: 403, body: new Uint8Array(), contentType: "text/plain" }),
      kept: (creator: string, key: string, index: number) => readKeptThumb(db.sql, creator, key, index),
    };
    const preview = await handleChatMedia(new Request("http://local/api/chat-media?creatorId=jose&threadKey=77&messageKey=m1&index=0&variant=preview"), deps);
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/jpeg");
    assert.deepEqual([...new Uint8Array(await preview.arrayBuffer())], [...jpeg]);
    const full = await handleChatMedia(new Request("http://local/api/chat-media?creatorId=jose&threadKey=77&messageKey=m1&index=0"), deps);
    assert.equal(full.status, 200);
    const other = await handleChatMedia(new Request("http://local/api/chat-media?creatorId=jose&threadKey=77&messageKey=m1&index=3&variant=preview"), deps);
    assert.notEqual(other.status, 200);
  } finally {
    await db.pg.close();
  }
});

test("no guarda lo que no es imagen, lo que pasa del tope ni falla si la descarga lanza", async () => {
  const db = await database();
  try {
    await saveChatRead(db.sql, "jose", { ...empty, messages: [message({})] });
    assert.equal(await keepUnsentThumbs(db.sql, { creatorId: "jose", messageKey: "m1" }, async () => ({ status: 200, body: jpeg, contentType: "text/html" })), 0);
    assert.equal(await keepUnsentThumbs(db.sql, { creatorId: "jose", messageKey: "m1" }, async () => ({ status: 200, body: new Uint8Array(KEPT_THUMB_MAX_BYTES + 1), contentType: "image/jpeg" })), 0);
    assert.equal(await keepUnsentThumbs(db.sql, { creatorId: "jose", messageKey: "m1" }, async () => { throw new Error("red"); }), 0);
    assert.equal(await keepUnsentThumbs(db.sql, { creatorId: "jose", messageKey: "no-existe" }, async () => ({ status: 200, body: jpeg, contentType: "image/jpeg" })), 0);
    assert.equal(await readKeptThumb(db.sql, "jose", "m1", 0), null);
  } finally {
    await db.pg.close();
  }
});
