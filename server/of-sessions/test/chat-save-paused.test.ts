import assert from "node:assert/strict";
import { test } from "node:test";
import { saveChatRead } from "../sync/chat-store.ts";
import { isPausedCreator, rememberAccountPause, resetPausedCreators } from "../store/creator-pause.ts";
import { migratedDb } from "./pg-all.ts";

const thread = {
  threadKey: "t1",
  fanKey: "t1",
  fanHandle: "fan",
  fanName: "Fan",
  lastMessageAt: "2026-12-01T10:00:00.000Z",
  excerpt: "hola",
  unread: 0,
  lastFromUserId: null,
  lastFromFan: true,
  spentCents: null,
  subscribesCents: null,
  tipsCents: null,
  postsCents: null,
  messagesCents: null,
  avatarUrl: null,
  online: null,
  subPriceCents: null,
  subExpiresAt: null,
  renewAuto: null,
};

test("saveChatRead no escribe si la creadora está en pausa o ya se borró", async () => {
  const { db, sql } = await migratedDb();
  resetPausedCreators();
  try {
    const read = { threads: [thread], messages: [], reason: null, jsonPaths: [] };
    await saveChatRead(sql, "c-viva", read);
    const ok = await sql.query<{ n: number | string }>("select count(*) as n from of_chat_thread where creator_id = $1", ["c-viva"]);
    assert.equal(Number(ok[0]?.n), 1);

    rememberAccountPause("acc-pausa", "c-pausa", true);
    assert.equal(isPausedCreator("c-pausa"), true);
    await saveChatRead(sql, "c-pausa", read);
    const paused = await sql.query<{ n: number | string }>("select count(*) as n from of_chat_thread where creator_id = $1", ["c-pausa"]);
    assert.equal(Number(paused[0]?.n), 0, "en pausa no se inserta el hilo");
    resetPausedCreators();

    await sql.query("insert into of_deleted_creator (creator_id, name, deleted_at) values ($1, $2, now())", ["c-borrada", "Borrada"]);
    await saveChatRead(sql, "c-borrada", read);
    const gone = await sql.query<{ n: number | string }>("select count(*) as n from of_chat_thread where creator_id = $1", ["c-borrada"]);
    assert.equal(Number(gone[0]?.n), 0, "si ya está en of_deleted_creator no se inserta el hilo");
  } finally {
    resetPausedCreators();
    await db.close();
  }
});
