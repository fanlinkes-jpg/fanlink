import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { notificationPageFor, saveNotificationRead } from "../sync/notification-store.ts";
import {
  applyNoticeFanTargets,
  clearNoticeFanCache,
  noticeUserFromBody,
  noticeUserPath,
  resolveNoticeFan,
} from "../sync/notice-fan-resolve.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("GET /users/{usuario} solo acepta un handle de OnlyFans", () => {
  assert.equal(noticeUserPath("@U453632410"), "/api2/v2/users/u453632410");
  assert.equal(noticeUserPath("nope/../x"), null);
  assert.equal(noticeUserFromBody({ id: 453632410, username: "u453632410" })?.fanKey, "453632410");
  assert.equal(noticeUserFromBody({ username: "u453632410" }), null);
});

test("applyNoticeFanTargets rellena fan y hilo en una suscripción que solo traía el @", () => {
  const rows = applyNoticeFanTargets(
    [{ kind: "subscription" as const, fanKey: null, threadKey: null, fanHandle: "@u453632410" }],
    new Map([["u453632410", { fanKey: "453632410", threadKey: "453632410", fanHandle: "u453632410", source: "thread" }]]),
  );
  assert.equal(rows[0]?.fanKey, "453632410");
  assert.equal(rows[0]?.threadKey, "453632410");
});

test("una suscripción solo con @usuario resuelve el fan en el CRM y, si hace falta, en OnlyFans con caché", async () => {
  const { pg, sql } = await database();
  clearNoticeFanCache();
  try {
    await sql.query(
      `insert into of_chat_thread (creator_id, thread_key, fan_key, fan_handle, fan_name, last_message_at, excerpt, unread, synced_at, origin)
       values ('jose', '453632410', '453632410', 'u453632410', 'Alex', now(), 'hola', 0, now(), 'onlyfans')`,
    );
    const fromThread = await resolveNoticeFan(sql, "jose", "@U453632410");
    assert.equal(fromThread?.fanKey, "453632410");
    assert.equal(fromThread?.threadKey, "453632410");
    assert.equal(fromThread?.source, "thread");

    await sql.query(
      `insert into of_fan_read (creator_id, fan_key, handle, display_name, status, spent_cents, synced_at, origin)
       values ('jose', '99', 'nora_fan', 'Nora', 'active', 0, now(), 'onlyfans')`,
    );
    const fromFan = await resolveNoticeFan(sql, "jose", "nora_fan");
    assert.equal(fromFan?.fanKey, "99");
    assert.equal(fromFan?.source, "fan");

    let calls = 0;
    const request = async (path: string) => {
      calls += 1;
      assert.equal(path, "/api2/v2/users/solo_of");
      return { ok: true, status: 200, body: { id: 777, username: "solo_of" } };
    };
    const first = await resolveNoticeFan(sql, "jose", "solo_of", { request, now: 1_000 });
    assert.equal(first?.fanKey, "777");
    assert.equal(first?.source, "onlyfans");
    const second = await resolveNoticeFan(sql, "jose", "solo_of", { request, now: 2_000 });
    assert.equal(second?.fanKey, "777");
    assert.equal(calls, 1);

    const missed = await resolveNoticeFan(sql, "jose", "nadie", {
      request: async () => ({ ok: false, status: 404, body: null }),
      now: 3_000,
    });
    assert.equal(missed, null);
  } finally {
    await pg.close();
  }
});

test("el panel de avisos rellena fan y hilo de una suscripción que solo traía el @usuario", async () => {
  const { pg, sql } = await database();
  try {
    await sql.query(
      `insert into of_chat_thread (creator_id, thread_key, fan_key, fan_handle, fan_name, last_message_at, excerpt, unread, synced_at, origin)
       values ('jose', '453632410', '453632410', 'u453632410', 'Alex', now(), 'hola', 0, now(), 'onlyfans')`,
    );
    await saveNotificationRead(sql, "jose", {
      captured: true,
      reason: null,
      items: [{
        key: "sub-alex",
        kind: "subscription",
        body: "acaba de reiniciar su suscripción",
        fanKey: null,
        fanName: null,
        fanHandle: "u453632410",
        threadKey: null,
        amountCents: null,
        occurredAt: "2026-12-05T12:00:00.000Z",
        pending: false,
      }],
    });
    const access = { userId: "dueña", role: "owner" as const, creatorIds: ["jose"] };
    const page = await notificationPageFor(sql, access, "jose", "all");
    const row = page.items.find((item) => item.key === "sub-alex");
    assert.equal(row?.fanKey, "453632410");
    assert.equal(row?.threadKey, "453632410");
    assert.equal(row?.labels.destination, "thread");
  } finally {
    await pg.close();
  }
});

async function database() {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-notice-fan-"));
  const pg = new PGlite(dir);
  await pg.waitReady;
  const folder = path.join(root, "migrations");
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    await pg.exec(await readFile(path.join(folder, name), "utf8"));
  }
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows,
  };
  return { pg, sql };
}
