import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAlertFeed } from "../notify/live-feed.ts";
import { migratedDb } from "./pg-all.ts";

test("el feed de avisos solo trae lo nuevo, de las creadoras permitidas y sin tipos que no avisan", async () => {
  const { db, sql } = await migratedDb();
  try {
    const baseline = await loadAlertFeed(sql, { creatorIds: null, since: null, allowMessages: true });
    assert.deepEqual(baseline.events, []);
    const since = new Date(Date.now() - 60_000).toISOString();
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const notif = (creator: string, key: string, kind: string, amount: number | null, seen: string) =>
      sql.query("insert into of_notification (creator_id, notification_key, kind, fan_key, fan_name, thread_key, amount_cents, occurred_at, first_seen_at, synced_at) values ($1,$2,$3,'f1','Ana','f1',$4,now(),$5,now())", [creator, key, kind, amount, seen]);
    const now = new Date().toISOString();
    await notif("c-1", "n1", "ppv", 2500, now);
    await notif("c-1", "n2", "subscription", 999, now);
    await notif("c-1", "n3", "renewal", 999, now);
    await notif("c-1", "n4", "tip", 500, now);
    await notif("c-1", "n5", "ppv", 700, old);
    await notif("c-2", "n6", "ppv", 800, now);
    await sql.query("insert into of_fan_message_event (id, creator_id, fan_key, fan_name, excerpt, sent_at) values ('e1','c-1','f9','Bea','hola guapa',now()), ('e2','c-2','f8','Cris','otra',now())");

    const owner = await loadAlertFeed(sql, { creatorIds: null, since, allowMessages: true });
    assert.deepEqual(owner.events.map((e) => e.kind).sort(), ["compra", "compra", "mensaje", "mensaje", "propina", "suscripcion"]);
    const chatter = await loadAlertFeed(sql, { creatorIds: ["c-1"], since, allowMessages: true });
    assert.equal(chatter.events.every((e) => e.creatorId === "c-1"), true);
    assert.equal(chatter.events.length, 4);
    assert.equal(chatter.events.find((e) => e.kind === "compra")?.amountCents, 2500);
    assert.equal(chatter.events.find((e) => e.kind === "mensaje")?.amountCents, null);
    const noMessages = await loadAlertFeed(sql, { creatorIds: ["c-1"], since, allowMessages: false });
    assert.equal(noMessages.events.some((e) => e.kind === "mensaje"), false);
    assert.deepEqual((await loadAlertFeed(sql, { creatorIds: [], since, allowMessages: true })).events, []);
    // Una pestaña que estuvo cerrada horas no recibe lo viejo.
    const stale = await loadAlertFeed(sql, { creatorIds: null, since: new Date(Date.now() - 86_400_000).toISOString(), allowMessages: true });
    assert.equal(stale.events.some((e) => e.id.endsWith(":n5")), false);
  } finally {
    await db.close();
  }
});

test("un mensaje antiguo recién guardado no avisa, y el nombre sale del hilo si faltaba", async () => {
  const { db, sql } = await migratedDb();
  try {
    const since = new Date(Date.now() - 60_000).toISOString();
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const now = new Date().toISOString();
    await sql.query(
      "insert into of_fan_message_event (id, creator_id, fan_key, fan_name, excerpt, sent_at, created_at) values ('old-sent','c-1','f9',null,'Cuando estaba suscrito',$1,now())",
      [old],
    );
    const stale = await loadAlertFeed(sql, { creatorIds: ["c-1"], since, allowMessages: true });
    assert.equal(stale.events.some((event) => event.id === "m:old-sent"), false);
    await sql.query(
      `insert into of_chat_thread (creator_id, thread_key, fan_key, fan_name, last_message_at, excerpt, unread, synced_at, origin)
       values ('c-1','t9','f9','Nadia',now(),'hola',0,now(),'onlyfans')`,
    );
    await sql.query(
      "insert into of_fan_message_event (id, creator_id, fan_key, fan_name, excerpt, sent_at) values ('new-sent','c-1','f9',null,'Pussy baby',$1)",
      [now],
    );
    const fresh = await loadAlertFeed(sql, { creatorIds: ["c-1"], since, allowMessages: true });
    const message = fresh.events.find((event) => event.id === "m:new-sent");
    assert.equal(message?.fanName, "Nadia");
    assert.equal(message?.threadKey, "t9");
    assert.equal(message?.excerpt, "Pussy baby");
  } finally {
    await db.close();
  }
});
