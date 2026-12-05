import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { notificationSyncState, countFanlinkUnread, countUnseenByTab, listNotificationRows, listUnseenNoticeBadges, markNotificationPage, markNotificationsSeen, notificationPageFor, saveNotificationRead } from "../sync/notification-store.ts";
import { dashboardCreatorIds } from "../../../src/lib/dashboard-config.ts";
import { chatNotificationPanelAfterOpen, mergeExpandedNoticeList, panelNoticeRows } from "../../../src/lib/notifications.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("guardar no borra lo ya leído y no inventa un cuerpo", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        { key: "n1", kind: "like", body: "hola", fanKey: "7", fanName: "Ana", threadKey: null, amountCents: null, occurredAt: "2026-11-04T10:00:00.000Z", pending: false },
        { key: "n2", kind: "ppv", body: null, fanKey: null, fanName: null, threadKey: "77", amountCents: null, occurredAt: "2026-11-05T10:00:00.000Z", pending: false },
      ],
    });
    assert.equal(await markNotificationsSeen(sql, "c-alba", "dueña", ["n1"]), 1);
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        { key: "n1", kind: "like", body: null, fanKey: null, fanName: null, threadKey: null, amountCents: null, occurredAt: null, pending: false },
        { key: "n2", kind: "other", body: null, fanKey: null, fanName: null, threadKey: null, amountCents: null, occurredAt: "2026-11-05T10:00:00.000Z", pending: false },
      ],
    });
    const rows = (await listNotificationRows(sql, "c-alba", "dueña")).rows;
    const first = rows.find((row) => row.key === "n1");
    assert.equal(first?.body, "hola");
    assert.equal(first?.fanName, "Ana");
    assert.ok(first?.seenAt);
    const second = rows.find((row) => row.key === "n2");
    assert.equal(second?.kind, "ppv");
    assert.equal(second?.body, null);
    assert.equal(second?.seenAt, null);
    // El visto es compartido: otra persona de la creadora también la ve como vista.
    const otherPerson = (await listNotificationRows(sql, "c-alba", "chatter")).rows.find((row) => row.key === "n1");
    assert.ok(otherPerson?.seenAt);
  } finally {
    await pg.close();
  }
});

test("la lista pagina y olvida lo que pasa de 90 días", async () => {
  const { pg, sql } = await database();
  try {
    const old = new Date(Date.now() - 100 * 86_400_000).toISOString();
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        { key: "vieja", kind: "like", body: "antigua", fanKey: null, fanName: null, threadKey: null, amountCents: null, occurredAt: old, pending: false },
        { key: "a", kind: "like", body: "a", fanKey: null, fanName: null, threadKey: null, amountCents: null, occurredAt: "2026-11-03T10:00:00.000Z", pending: false },
        { key: "b", kind: "like", body: "b", fanKey: null, fanName: null, threadKey: null, amountCents: null, occurredAt: "2026-11-04T10:00:00.000Z", pending: false },
        { key: "c", kind: "like", body: "c", fanKey: null, fanName: null, threadKey: null, amountCents: null, occurredAt: "2026-11-05T10:00:00.000Z", pending: false },
      ],
    });
    const first = await listNotificationRows(sql, "c-alba", "dueña", { limit: 2 });
    assert.deepEqual(first.rows.map((row) => row.key), ["c", "b"]);
    const withCursor = await listNotificationRows(sql, "c-alba", "dueña", { limit: 10 });
    assert.deepEqual(withCursor.rows.map((row) => row.key), ["c", "b", "a"]);
    assert.equal(withCursor.rows.some((row) => row.key === "vieja"), false);
  } finally {
    await pg.close();
  }
});

test("agencia y desconocido no pasan a un tipo que vea el chatter", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        item("ag", "agency", "2026-11-05T10:00:00.000Z"),
        item("un", "other", "2026-11-05T09:00:00.000Z"),
      ],
    });
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [item("ag", "tip", "2026-11-05T10:00:00.000Z"), item("un", "like", "2026-11-05T09:00:00.000Z")],
    });
    const stored = await pg.query<{ notification_key: string; kind: string }>("select notification_key, kind from of_notification");
    assert.equal(stored.rows.find((row) => row.notification_key === "ag")?.kind, "agency");
    assert.equal(stored.rows.find((row) => row.notification_key === "un")?.kind, "other");
    assert.equal((await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" })).rows.length, 0);
  } finally {
    await pg.close();
  }
});

test("el chatter no recibe páginas vacías ni la cuenta de otra persona", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        item("ag1", "agency", "2026-11-05T12:00:00.000Z"),
        item("ag2", "agency", "2026-11-05T11:00:00.000Z"),
        item("tip", "tip", "2026-11-05T10:00:00.000Z"),
        item("ppv", "ppv", "2026-11-04T10:00:00.000Z"),
      ],
    });
    await saveNotificationRead(sql, "c-nora", {
      captured: true,
      reason: null,
      items: [item("ajena", "tip", "2026-11-05T10:00:00.000Z")],
    });
    const page = await listNotificationRows(sql, "c-alba", "chatter", { role: "member", limit: 2 });
    assert.deepEqual(page.rows.map((row) => row.kind), ["tip", "ppv"]);
    const chatter = { userId: "chatter", role: "member" as const, creatorIds: ["c-alba"] };
    const foreign = await notificationPageFor(sql, chatter, "c-nora");
    assert.deepEqual(foreign.items, []);
    await assert.rejects(() => markNotificationPage(sql, chatter, "c-nora", ["tip"]), /cuenta/);
    const own = await notificationPageFor(sql, chatter, "c-alba");
    assert.deepEqual(own.items.map((row) => row.kind), ["tip", "ppv"]);
    assert.equal(own.items[0]?.amountCents, 500);
    const still = (await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" })).rows.find((row) => row.key === "tip");
    assert.equal(still?.seenAt, null);
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      counts: { all: 0, subscriptions: 0, purchases: 0, tips: 0, tags: 0, comments: 0, mentions: 0, likes: 0, promotions: 0, onlyfans: 0 },
      items: [item("tip", "tip", "2026-11-05T10:00:00.000Z")],
    });
    const cleared = (await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" })).rows.find((row) => row.key === "tip");
    assert.equal(cleared?.ofUnread, false);
    assert.deepEqual(dashboardCreatorIds(chatter, [{ creatorId: "c-alba" }, { creatorId: "c-nora" }]), ["c-alba"]);
    const first = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" });
    const clean = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" });
    assert.deepEqual(first.rows.map((row) => row.key), clean.rows.map((row) => row.key));
  } finally {
    await pg.close();
  }
});

test("el total de Fanlink no es la página y una lista caída no es 0", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      status: 200,
      motivo: "ok",
      reason: null,
      counts: { all: 3, subscriptions: 0, purchases: 0, tips: 0, tags: 0, comments: 0, mentions: 0, likes: 3, promotions: 0, onlyfans: 0 },
      items: [1, 2, 3].map((n) => ({
        key: `n${n}`,
        kind: "like" as const,
        body: "hola",
        fanKey: String(n),
        fanName: "Ana",
        threadKey: null,
        amountCents: null,
        occurredAt: `2026-11-1${n}T10:00:00.000Z`,
        pending: false,
      })),
    });
    const page = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner", limit: 1 });
    assert.equal(page.rows.length, 1);
    assert.equal(await countFanlinkUnread(sql, "c-alba", "dueña", "owner"), 3);
    const listed = await notificationPageFor(sql, { userId: "dueña", role: "owner", creatorIds: ["c-alba"] }, "c-alba");
    assert.equal(listed.fanlinkUnread, 3);
    await saveNotificationRead(sql, "c-alba", { captured: false, motivo: "no se pudo leer", reason: "no se pudo leer", status: 429, items: [] });
    const limited = await notificationPageFor(sql, { userId: "dueña", role: "owner", creatorIds: ["c-alba"] }, "c-alba");
    assert.equal(limited.fanlinkUnread, 3);
    await saveNotificationRead(sql, "c-alba", { captured: false, motivo: "no se pudo leer", reason: "no se pudo leer", status: 500, items: [] });
    const failed = await notificationPageFor(sql, { userId: "dueña", role: "owner", creatorIds: ["c-alba"] }, "c-alba");
    assert.equal(failed.fanlinkUnread, null);
  } finally {
    await pg.close();
  }
});

test("un chatter no cuenta la agencia en el total de Fanlink", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      status: 200,
      motivo: "ok",
      reason: null,
      items: [
        item("ag", "agency", "2026-11-13T10:00:00.000Z"),
        item("lk", "like", "2026-11-13T11:00:00.000Z"),
      ],
    });
    // Agency no entra ni para la dueña: las pastillas y el panel la ocultan.
    assert.equal(await countFanlinkUnread(sql, "c-alba", "dueña", "owner"), 1);
    assert.equal(await countFanlinkUnread(sql, "c-alba", "chatter", "member"), 1);
  } finally {
    await pg.close();
  }
});

test("una 0046 ya aplicada recibe el enlace del comentario y el insert sigue", async () => {
  const pg = new PGlite();
  const oldCard = `
    alter table of_notification add column if not exists fan_handle text;
    alter table of_notification add column if not exists avatar_url text;
    alter table of_notification add column if not exists fan_lists text;
    alter table of_notification add column if not exists renew_auto boolean;
    alter table of_notification add column if not exists fan_seen_at timestamptz;
    alter table of_notification add column if not exists post_ref text;
  `;
  try {
    await pg.exec(await readFile(path.join(root, "migrations/0034_notifications.sql"), "utf8"));
    await pg.exec(await readFile(path.join(root, "migrations/0047_notification_counts.sql"), "utf8"));
    await pg.exec(oldCard);
    await pg.exec(await readFile(path.join(root, "migrations/0048_notification_post.sql"), "utf8"));
    await pg.exec(await readFile(path.join(root, "migrations/0048_notification_post.sql"), "utf8"));
    await pg.exec(await readFile(path.join(root, "migrations/0055_notification_of_type.sql"), "utf8"));
    const sql = {
      query: async <T>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows,
    };
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      status: 200,
      motivo: "ok",
      reason: null,
      items: [{
        key: "com",
        kind: "comment",
        body: "qué buen post",
        fanKey: "4",
        fanName: "Cleo",
        threadKey: null,
        amountCents: null,
        occurredAt: "2026-11-13T10:00:00.000Z",
        pending: false,
        postLink: "https://onlyfans.com/99887766",
        postText: "mira esta foto",
      }],
    });
    const row = (await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" })).rows.find((item) => item.key === "com");
    assert.equal(row?.postLink, "https://onlyfans.com/99887766");
    assert.equal(row?.postText, "mira esta foto");
  } finally {
    await pg.close();
  }
});

test("la ficha guarda listas y renovación y deja null lo que no vino", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      status: 200,
      motivo: "ok",
      reason: null,
      counts: null,
      items: [{
        key: "ficha",
        kind: "subscription",
        body: "se ha suscrito a tu perfil",
        fanKey: "9",
        fanName: "Ana",
        threadKey: null,
        amountCents: null,
        occurredAt: "2026-11-13T10:00:00.000Z",
        pending: false,
        fanHandle: "ana",
        avatarUrl: "https://cdn.example/a.jpg",
        lists: ["Low Spenders-CVI"],
        renewAuto: true,
        fanSeenAt: "2026-11-13T11:00:00.000Z",
        postRef: null,
      }, {
        key: "vacia",
        kind: "comment",
        body: "solo texto",
        fanKey: "5",
        fanName: "Dio",
        threadKey: null,
        amountCents: null,
        occurredAt: "2026-11-13T10:00:00.000Z",
        pending: false,
      }],
    });
    const rows = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" });
    const card = rows.rows.find((row) => row.key === "ficha");
    const bare = rows.rows.find((row) => row.key === "vacia");
    assert.equal(card?.fanHandle, "ana");
    assert.deepEqual(card?.lists, ["Low Spenders-CVI"]);
    assert.equal(card?.renewAuto, true);
    assert.equal(card?.avatarUrl, "https://cdn.example/a.jpg");
    assert.ok(card?.fanSeenAt);
    assert.equal(bare?.lists, null);
    assert.equal(bare?.renewAuto, null);
    assert.equal(bare?.postRef, null);
    assert.equal(bare?.fanSeenAt, null);
  } finally {
    await pg.close();
  }
});

test("las migraciones de notificaciones se aplican dos veces", async () => {
  const pg = new PGlite();
  try {
    for (const name of ["0034_notifications.sql", "0035_notification_first_seen.sql", "0036_notification_key_text.sql", "0047_notification_counts.sql", "0046_notification_fan_card.sql", "0048_notification_post.sql", "0055_notification_of_type.sql"]) {
      const sql = await readFile(path.join(root, "migrations", name), "utf8");
      await pg.exec(sql);
      await pg.exec(sql);
    }
    const column = await pg.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'of_notification' and column_name = 'first_seen_at'",
    );
    assert.equal(column.rows[0]?.column_name, "first_seen_at");
  } finally {
    await pg.close();
  }
});

test("una tabla anterior recibe first_seen_at", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      create table of_notification (
        creator_id text not null,
        notification_key text not null,
        kind text not null,
        body text,
        fan_key text,
        fan_name text,
        thread_key text,
        amount_cents integer,
        occurred_at timestamptz,
        pending boolean not null default false,
        synced_at timestamptz not null,
        origin text not null default 'onlyfans',
        primary key (creator_id, notification_key)
      );
    `);
    await pg.exec(
      "insert into of_notification (creator_id, notification_key, kind, synced_at) values ('c-alba', 'vieja', 'like', '2026-08-01T00:00:00Z')",
    );
    await pg.exec(await readFile(path.join(root, "migrations/0034_notifications.sql"), "utf8"));
    await pg.exec(await readFile(path.join(root, "migrations/0034_notifications.sql"), "utf8"));
    const row = await pg.query<{ first_seen_at: Date | string }>(
      "select first_seen_at from of_notification where notification_key = 'vieja'",
    );
    assert.equal(new Date(row.rows[0]?.first_seen_at ?? "").toISOString(), "2026-08-01T00:00:00.000Z");
  } finally {
    await pg.close();
  }
});

test("0035 añade first_seen_at a una tabla que ya existía", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      create table of_notification (
        creator_id text not null,
        notification_key text not null,
        kind text not null,
        occurred_at timestamptz,
        synced_at timestamptz not null,
        primary key (creator_id, notification_key)
      );
    `);
    await pg.exec(
      "insert into of_notification (creator_id, notification_key, kind, occurred_at, synced_at) values ('c-alba', 'vieja', 'like', '2026-07-01T00:00:00Z', '2026-08-01T00:00:00Z')",
    );
    const repair = await readFile(path.join(root, "migrations/0035_notification_first_seen.sql"), "utf8");
    await pg.exec(repair);
    await pg.exec(repair);
    const row = await pg.query<{ first_seen_at: Date | string }>(
      "select first_seen_at from of_notification where notification_key = 'vieja'",
    );
    assert.equal(new Date(row.rows[0]?.first_seen_at ?? "").toISOString(), "2026-07-01T00:00:00.000Z");
  } finally {
    await pg.close();
  }
});

test("0036 quita el hash del texto y deja una sola clave", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(await readFile(path.join(root, "migrations/0034_notifications.sql"), "utf8"));
    const bare = `like\u001flike\u001f2026-11-05T10:00:00.000Z\u001f7\u001f`;
    const older = `${bare}\u001f${"a".repeat(32)}`;
    const newer = `${bare}\u001f${"b".repeat(32)}`;
    await pg.query(
      `insert into of_notification (creator_id, notification_key, kind, body, synced_at) values
       ('c-alba', $1, 'like', 'uno', now()),
       ('c-alba', $2, 'like', 'uno retocado', now())`,
      [older, newer],
    );
    await pg.query(
      "insert into of_notification_seen (creator_id, notification_key, user_id, seen_at) values ('c-alba', $1, 'dueña', now())",
      [older],
    );
    const repair = await readFile(path.join(root, "migrations/0036_notification_key_text.sql"), "utf8");
    await pg.exec(repair);
    await pg.exec(repair);
    const rows = await pg.query<{ notification_key: string }>("select notification_key from of_notification");
    assert.deepEqual(rows.rows.map((row) => row.notification_key), [bare]);
    const seen = await pg.query<{ notification_key: string }>("select notification_key from of_notification_seen");
    assert.deepEqual(seen.rows.map((row) => row.notification_key), [bare]);
  } finally {
    await pg.close();
  }
});

test("0036 conserva la marca de leído de la fila que se borra", async () => {
  const pg = await migrated();
  try {
    const bare = `like\u001flike\u001f2026-11-05T10:00:00.000Z\u001f7\u001f`;
    const kept = `${bare}\u001f${"b".repeat(32)}`;
    const dropped = `${bare}\u001f${"a".repeat(32)}`;
    await pg.query(
      `insert into of_notification (creator_id, notification_key, kind, first_seen_at, synced_at) values
       ('c-alba', $1, 'like', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
       ('c-alba', $2, 'like', '2026-11-05T00:00:00Z', '2026-11-05T00:00:00Z')`,
      [kept, dropped],
    );
    await pg.query(
      "insert into of_notification_seen (creator_id, notification_key, user_id, seen_at) values ('c-alba', $1, 'chatter', '2026-11-06T00:00:00Z')",
      [dropped],
    );
    await applyTwice(pg);
    const seen = await pg.query<{ notification_key: string; user_id: string }>(
      "select notification_key, user_id from of_notification_seen",
    );
    assert.deepEqual(seen.rows, [{ notification_key: bare, user_id: "chatter" }]);
  } finally {
    await pg.close();
  }
});

test("0036 choca con una clave nueva que ya existe", async () => {
  const pg = await migrated();
  try {
    const bare = `like\u001flike\u001f2026-11-05T10:00:00.000Z\u001f7\u001f`;
    const hashed = `${bare}\u001f${"c".repeat(32)}`;
    await pg.query(
      `insert into of_notification (creator_id, notification_key, kind, body, first_seen_at, synced_at) values
       ('c-alba', $1, 'like', 'nueva', '2026-11-05T00:00:00Z', '2026-11-05T00:00:00Z'),
       ('c-alba', $2, 'like', 'vieja', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      [bare, hashed],
    );
    await pg.query(
      "insert into of_notification_seen (creator_id, notification_key, user_id, seen_at) values ('c-alba', $1, 'chatter', '2026-10-02T00:00:00Z')",
      [hashed],
    );
    await applyTwice(pg);
    const rows = await pg.query<{ notification_key: string; body: string; first_seen_at: Date | string }>(
      "select notification_key, body, first_seen_at from of_notification",
    );
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0]?.notification_key, bare);
    assert.equal(rows.rows[0]?.body, "vieja");
    assert.equal(new Date(rows.rows[0]?.first_seen_at ?? "").toISOString(), "2026-10-01T00:00:00.000Z");
    const seen = await pg.query<{ notification_key: string }>("select notification_key from of_notification_seen");
    assert.deepEqual(seen.rows.map((row) => row.notification_key), [bare]);
  } finally {
    await pg.close();
  }
});

test("0036 conserva el first_seen_at más antiguo", async () => {
  const pg = await migrated();
  try {
    const bare = `like\u001flike\u001f2026-11-05T10:00:00.000Z\u001f7\u001f`;
    const laterHash = `${bare}\u001f${"a".repeat(32)}`;
    const earlierHash = `${bare}\u001f${"f".repeat(32)}`;
    await pg.query(
      `insert into of_notification (creator_id, notification_key, kind, first_seen_at, synced_at) values
       ('c-alba', $1, 'like', '2026-11-05T00:00:00Z', '2026-11-05T00:00:00Z'),
       ('c-alba', $2, 'like', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
      [laterHash, earlierHash],
    );
    await applyTwice(pg);
    const rows = await pg.query<{ notification_key: string; first_seen_at: Date | string }>(
      "select notification_key, first_seen_at from of_notification",
    );
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0]?.notification_key, bare);
    assert.equal(new Date(rows.rows[0]?.first_seen_at ?? "").toISOString(), "2026-10-01T00:00:00.000Z");
  } finally {
    await pg.close();
  }
});

test("reaplicar 0036 no recorta una clave nueva de más de 120 caracteres", async () => {
  const pg = await migrated();
  try {
    const full = ["like", "lk", "2026-11-05T10:00:00.000Z", "fan", "t".repeat(100)].join("\u001f");
    assert.ok(full.length > 120);
    const stored = `${full.slice(0, 80)}\u001f${"d".repeat(32)}`;
    assert.equal(stored.length, 113);
    assert.equal(stored[80], "\u001f");
    await pg.query(
      "insert into of_notification (creator_id, notification_key, kind, synced_at) values ('c-alba', $1, 'like', now())",
      [stored],
    );
    await applyTwice(pg);
    const rows = await pg.query<{ notification_key: string }>("select notification_key from of_notification");
    assert.deepEqual(rows.rows.map((row) => row.notification_key), [stored]);
  } finally {
    await pg.close();
  }
});

test("un aviso sin fecha caduca desde la primera vez que se vio", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [item("suelto", "like", null)],
    });
    const old = new Date(Date.now() - 100 * 86_400_000).toISOString();
    await sql.query("update of_notification set first_seen_at = $2 where creator_id = $1 and notification_key = $3", [
      "c-alba",
      old,
      "suelto",
    ]);
    await saveNotificationRead(sql, "c-alba", { captured: true, reason: null, items: [] });
    const rows = (await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" })).rows;
    assert.equal(rows.some((row) => row.key === "suelto"), false);
  } finally {
    await pg.close();
  }
});

test("0058 une u7022542 y 129795686060 en sus dos variantes", async () => {
  const pg = new PGlite();
  for (const name of ["0034_notifications.sql", "0046_notification_fan_card.sql", "0047_notification_counts.sql", "0048_notification_post.sql", "0055_notification_of_type.sql", "0057_notification_message_ref.sql"]) {
    await pg.exec(await readFile(path.join(root, "migrations", name), "utf8"));
  }
  await pg.exec(`
    insert into of_notification (creator_id, notification_key, kind, body, synced_at, origin, of_type)
    values
      ('allison', 'u7022542', 'tip', 'base', now(), 'onlyfans', null),
      ('allison', E'u7022542\\x1ftip', 'tip', 'copia', now(), 'onlyfans', 'tip'),
      ('allison', '129795686060', 'comment', 'base', now(), 'onlyfans', null),
      ('allison', E'129795686060\\x1fcommented', 'comment', 'copia', now(), 'onlyfans', 'commented');
    insert into of_notification_seen (creator_id, notification_key, user_id, seen_at)
    values ('allison', E'u7022542\\x1ftip', 'ana', now());
  `);
  const file = await readFile(path.join(root, "migrations/0058_notification_tab_keys.sql"), "utf8");
  await pg.exec(file);
  await pg.exec(file);
  const rows = await pg.query<{ notification_key: string; of_type: string | null }>(
    "select notification_key, of_type from of_notification where creator_id = 'allison' order by notification_key",
  );
  assert.deepEqual(rows.rows.map((row) => row.notification_key), ["129795686060", "u7022542"]);
  assert.equal(rows.rows.find((row) => row.notification_key === "u7022542")?.of_type, "tip");
  assert.equal(rows.rows.find((row) => row.notification_key === "129795686060")?.of_type, "commented");
  const seen = await pg.query<{ notification_key: string }>("select notification_key from of_notification_seen where creator_id = 'allison'");
  assert.equal(seen.rows[0]?.notification_key, "u7022542");
  await pg.close();
});

test("las propinas de Allison salen aunque haya más de 50 avisos más nuevos", async () => {
  const { pg, sql } = await database();
  try {
    const likes = Array.from({ length: 60 }, (_, index) => ({
      key: `like-${index}`,
      kind: "like" as const,
      body: "like",
      fanKey: "7",
      fanName: "Ana",
      threadKey: null,
      amountCents: null,
      occurredAt: new Date(Date.UTC(2026, 10, 20, 0, index)).toISOString(),
      pending: false,
      ofType: null,
    }));
    const tips = Array.from({ length: 10 }, (_, index) => ({
      key: `tip-${index}`,
      kind: "tip" as const,
      body: `propina ${index}`,
      fanKey: "7",
      fanName: "Ana",
      threadKey: null,
      amountCents: 500,
      occurredAt: new Date(Date.UTC(2026, 9, index + 1, 12, 0)).toISOString(),
      pending: false,
      ofType: "tip",
    }));
    await saveNotificationRead(sql, "allison", { captured: true, reason: null, items: [...likes, ...tips] });
    const page = await listNotificationRows(sql, "allison", "ana", { tab: "tips", role: "owner" });
    assert.equal(page.rows.length, 10);
    assert.equal(page.rows.every((row) => row.kind === "tip"), true);
    const everything = await listNotificationRows(sql, "allison", "ana", { tab: "all", role: "owner", limit: 50 });
    assert.equal(everything.rows.length, 10);
    assert.equal(everything.rows.some((row) => row.kind === "tip"), false);
  } finally {
    await pg.close();
  }
});

test("0060 borra solo los avisos de pantalla", async () => {
  const pg = new PGlite();
  await pg.exec(await readFile(path.join(root, "migrations/0034_notifications.sql"), "utf8"));
  await pg.exec(`
    insert into of_notification (creator_id, notification_key, kind, synced_at, origin) values
      ('jose', 'pantalla:10', 'tip', now(), 'onlyfans'),
      ('jose', '129795686060', 'tip', now(), 'onlyfans');
    insert into of_notification_seen (creator_id, notification_key, user_id, seen_at)
    values ('jose', 'pantalla:10', 'ana', now());
  `);
  const file = await readFile(path.join(root, "migrations/0060_drop_screen_notifications.sql"), "utf8");
  await pg.exec(file);
  await pg.exec(file);
  const rows = await pg.query<{ notification_key: string }>("select notification_key from of_notification where creator_id = 'jose'");
  assert.deepEqual(rows.rows.map((row) => row.notification_key), ["129795686060"]);
  const seen = await pg.query("select notification_key from of_notification_seen where creator_id = 'jose'");
  assert.equal(seen.rows.length, 0);
  await pg.close();
});

async function migrated() {
  const pg = new PGlite();
  await pg.exec(await readFile(path.join(root, "migrations/0034_notifications.sql"), "utf8"));
  return pg;
}

async function applyTwice(pg: PGlite) {
  const repair = await readFile(path.join(root, "migrations/0036_notification_key_text.sql"), "utf8");
  await pg.exec(repair);
  await pg.exec(repair);
}

function item(key: string, kind: "agency" | "other" | "tip" | "ppv" | "like" | "subscription", occurredAt: string | null) {
  return {
    key,
    kind,
    body: kind,
    fanKey: "7",
    fanName: "Ana",
    threadKey: null,
    amountCents: 500,
    occurredAt,
    pending: false,
  };
}


test("la dueña no cuenta avisos de agencia: el panel tampoco los muestra", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        item("ag1", "agency", "2026-11-05T12:00:00.000Z"),
        item("tip1", "tip", "2026-11-05T11:00:00.000Z"),
      ],
    });
    const owner = await countUnseenByTab(sql, "c-alba", "dueña", "owner");
    assert.equal(owner.all, 1);
    assert.equal(owner.tips, 1);
    assert.equal(owner.onlyfans, 0);
    const access = { userId: "dueña", role: "owner" as const, creatorIds: ["c-alba"] };
    const page = await notificationPageFor(sql, access, "c-alba", "all", true);
    assert.equal(page.unseenCounts?.all, 1);
    assert.equal(page.unseenCounts?.tips, 1);
    const rows = (await listNotificationRows(sql, "c-alba", "dueña", { role: "owner" })).rows.map((row) => ({
      creatorId: "c-alba",
      key: row.key,
      kind: row.kind,
      seen: Boolean(row.seenAt),
      ofType: row.ofType ?? null,
    }));
    assert.deepEqual(panelNoticeRows(rows, "c-alba", "all").map((row) => row.key), ["tip1"]);
  } finally {
    await pg.close();
  }
});

test("el visto de una creadora no afecta a otra", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [item("tip1", "tip", "2026-11-05T12:00:00.000Z")],
    });
    await saveNotificationRead(sql, "c-nora", {
      captured: true,
      reason: null,
      items: [item("tip1", "tip", "2026-11-05T12:00:00.000Z")],
    });
    await markNotificationsSeen(sql, "c-alba", "ana", ["tip1"]);
    const alba = await countUnseenByTab(sql, "c-alba", "ana", "member");
    const nora = await countUnseenByTab(sql, "c-nora", "bea", "member");
    assert.equal(alba.all, 0);
    assert.equal(alba.tips, 0);
    assert.equal(nora.all, 1);
    assert.equal(nora.tips, 1);
    const accessNora = { userId: "bea", role: "member" as const, creatorIds: ["c-nora"] };
    const page = await notificationPageFor(sql, accessNora, "c-nora", "all", true);
    assert.deepEqual(page.items.map((row) => row.key), ["tip1"]);
    assert.equal(page.unseenCounts?.all, 1);
  } finally {
    await pg.close();
  }
});


test("una notificación marcada como vista sigue en la lista pero no cuenta", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        item("tip1", "tip", "2026-11-05T12:00:00.000Z"),
        item("tip2", "tip", "2026-11-05T11:00:00.000Z"),
      ],
    });
    const access = { userId: "ana", role: "member" as const, creatorIds: ["c-alba"] };
    await markNotificationPage(sql, access, "c-alba", ["tip1"]);
    const page = await notificationPageFor(sql, access, "c-alba", "tips", false, 10);
    assert.deepEqual(page.items.map((row) => ({ key: row.key, seen: row.seen })), [
      { key: "tip1", seen: true },
      { key: "tip2", seen: false },
    ]);
    assert.equal(page.unseenCounts?.tips, 1);
    assert.equal(page.unseenCounts?.all, 1);
    assert.equal(await countFanlinkUnread(sql, "c-alba", "ana", "member"), 1);
  } finally {
    await pg.close();
  }
});

async function database() {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-notifications-"));
  const pg = new PGlite(dir);
  await pg.exec(await readFile(path.join(root, "migrations/0034_notifications.sql"), "utf8"));
  await pg.exec(await readFile(path.join(root, "migrations/0047_notification_counts.sql"), "utf8"));
  await pg.exec(await readFile(path.join(root, "migrations/0046_notification_fan_card.sql"), "utf8"));
  await pg.exec(await readFile(path.join(root, "migrations/0048_notification_post.sql"), "utf8"));
  await pg.exec(await readFile(path.join(root, "migrations/0055_notification_of_type.sql"), "utf8"));
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows,
  };
  return { pg, sql };
}


test("el total y los chats de OnlyFans se guardan, se mezclan sin perder claves y mandan sobre la BD local", async () => {
  const { pg, sql } = await database();
  try {
    const all = { all: 10, subscriptions: 0, purchases: 0, tips: 0, tags: 9, comments: 0, mentions: 0, likes: 0, promotions: 1, onlyfans: 0 };
    await saveNotificationRead(sql, "3zk7kbr", {
      captured: true,
      reason: null,
      counts: all,
      chatUnread: 6,
      items: [item("local-1", "like", "2026-11-05T10:00:00.000Z"), item("local-2", "tip", "2026-11-05T11:00:00.000Z")],
    });
    const first = await notificationSyncState(sql, "3zk7kbr");
    assert.equal(first.counts?.all, 10);
    assert.equal(first.counts?.tags, 9);
    assert.equal(first.counts?.promotions, 1);
    assert.equal(first.chatUnread, 6);
    // El badge y la campana usan las no vistas del CRM (2), no el 10 de OnlyFans.
    const access = { userId: "dueña", role: "owner" as const, creatorIds: ["3zk7kbr"] };
    const page = await notificationPageFor(sql, access, "3zk7kbr");
    assert.equal(page.fanlinkUnread, 2);
    assert.equal(page.unseenCounts?.all, 2);
    assert.equal(page.counts?.tags, 9);
    // Una lectura que solo trae el total y no trae chats ni el resto no borra lo anterior.
    await saveNotificationRead(sql, "3zk7kbr", {
      captured: true,
      reason: null,
      counts: { all: 9, subscriptions: null, purchases: null, tips: null, tags: null, comments: null, mentions: null, likes: null, promotions: null, onlyfans: null },
      items: [],
    });
    const second = await notificationSyncState(sql, "3zk7kbr");
    assert.equal(second.counts?.all, 9);
    assert.equal(second.counts?.tags, 9);
    assert.equal(second.counts?.promotions, 1);
    assert.equal(second.chatUnread, 6);
    // Un 0 de OnlyFans sí pisa.
    await saveNotificationRead(sql, "3zk7kbr", { captured: true, reason: null, counts: { ...all, all: 0, tags: 0 }, chatUnread: 0, items: [] });
    const third = await notificationSyncState(sql, "3zk7kbr");
    assert.equal(third.counts?.tags, 0);
    assert.equal(third.chatUnread, 0);
  } finally {
    await pg.close();
  }
});

test("vista en el CRM sale de Todo y de su categoría, baja los dos contadores y no borra el historial", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      counts: { all: 40, subscriptions: 0, purchases: 0, tips: 30, tags: 0, comments: 0, mentions: 0, likes: 10, promotions: 0, onlyfans: 0 },
      items: [
        item("tip1", "tip", "2026-11-05T12:00:00.000Z"),
        item("tip2", "tip", "2026-11-05T11:00:00.000Z"),
        item("like1", "like", "2026-11-05T10:00:00.000Z"),
      ],
    });
    const before = await countUnseenByTab(sql, "c-alba", "chatter", "member");
    assert.equal(before.all, 3);
    assert.equal(before.tips, 2);
    assert.equal(before.likes, 1);
    await markNotificationsSeen(sql, "c-alba", "chatter", ["tip1"]);
    const after = await countUnseenByTab(sql, "c-alba", "chatter", "member");
    // Bajan a la vez Todo y Propinas; el resto no cambia. No es el contador de OnlyFans (40/30).
    assert.equal(after.all, 2);
    assert.equal(after.tips, 1);
    assert.equal(after.likes, 1);
    const access = { userId: "chatter", role: "member" as const, creatorIds: ["c-alba"] };
    const todo = await notificationPageFor(sql, access, "c-alba", "all");
    assert.deepEqual(todo.items.map((row) => ({ key: row.key, seen: row.seen })), [
      { key: "tip1", seen: true },
      { key: "tip2", seen: false },
      { key: "like1", seen: false },
    ]);
    const tips = await notificationPageFor(sql, access, "c-alba", "tips");
    assert.deepEqual(tips.items.map((row) => ({ key: row.key, seen: row.seen })), [
      { key: "tip1", seen: true },
      { key: "tip2", seen: false },
    ]);
    assert.equal(tips.unseenCounts?.all, 2);
    assert.equal(tips.unseenCounts?.tips, 1);
    // El visto es compartido: otro chatter de la misma creadora también la deja de ver.
    const other = await countUnseenByTab(sql, "c-alba", "otro", "member");
    assert.equal(other.all, 2);
    // El historial sigue guardado.
    const history = await listNotificationRows(sql, "c-alba", "chatter", { role: "member" });
    assert.deepEqual(history.rows.map((row) => row.key).sort(), ["like1", "tip1", "tip2"]);
    assert.notEqual(history.rows.find((row) => row.key === "tip1")?.seenAt, null);
  } finally {
    await pg.close();
  }
});

test("dos chatters: uno marca la notificación y al otro le sigue en la lista, marcada, y le baja el contador", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [item("tip1", "tip", "2026-11-05T12:00:00.000Z"), item("tip2", "tip", "2026-11-05T11:00:00.000Z")],
    });
    const ana = { userId: "ana", role: "member" as const, creatorIds: ["c-alba"] };
    const bea = { userId: "bea", role: "member" as const, creatorIds: ["c-alba"] };
    const beforeBea = await notificationPageFor(sql, bea, "c-alba", "tips");
    assert.deepEqual(beforeBea.items.map((row) => row.key), ["tip1", "tip2"]);
    assert.equal(beforeBea.unseenCounts?.tips, 2);
    await markNotificationPage(sql, ana, "c-alba", ["tip1"]);
    const afterBea = await notificationPageFor(sql, bea, "c-alba", "tips");
    assert.deepEqual(afterBea.items.map((row) => ({ key: row.key, seen: row.seen })), [
      { key: "tip1", seen: true },
      { key: "tip2", seen: false },
    ]);
    assert.equal(afterBea.unseenCounts?.tips, 1);
    assert.equal(afterBea.unseenCounts?.all, 1);
    const todoBea = await notificationPageFor(sql, bea, "c-alba", "all");
    assert.deepEqual(todoBea.items.map((row) => ({ key: row.key, seen: row.seen })), [
      { key: "tip1", seen: true },
      { key: "tip2", seen: false },
    ]);
    assert.equal(await countFanlinkUnread(sql, "c-alba", "bea", "member"), 1);
    // Se guarda quién la vio y cuándo, solo como dato.
    const seen = await pg.query<{ user_id: string }>("select user_id from of_notification_seen where notification_key = 'tip1'");
    assert.deepEqual(seen.rows.map((row) => row.user_id), ["ana"]);
    // Que bea la marque después no la duplica en la lista ni la devuelve.
    await markNotificationPage(sql, bea, "c-alba", ["tip1"]);
    const all = await listNotificationRows(sql, "c-alba", "bea", { role: "member" });
    assert.equal(all.rows.filter((row) => row.key === "tip1").length, 1);
  } finally {
    await pg.close();
  }
});

test("12 avisos de agencia y 2 propinas: la dueña ve las 2 propinas, no una página vacía", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: [
        ...Array.from({ length: 12 }, (_, i) => item(`ag${i}`, "agency", `2026-11-05T12:${String(i).padStart(2, "0")}:00.000Z`)),
        item("tip1", "tip", "2026-11-05T10:00:00.000Z"),
        item("tip2", "tip", "2026-11-05T09:00:00.000Z"),
      ],
    });
    const access = { userId: "dueña", role: "owner" as const, creatorIds: ["c-alba"] };
    const page = await notificationPageFor(sql, access, "c-alba", "all", false, 10);
    assert.deepEqual(page.items.map((row) => row.key), ["tip1", "tip2"]);
  } finally {
    await pg.close();
  }
});

test("si la cuenta sincronizó, las pestañas sin avisos son 0; si no, Sin datos", async () => {
  const { pg, sql } = await database();
  try {
    const access = { userId: "dueña", role: "owner" as const, creatorIds: ["c-alba"] };
    const never = await notificationPageFor(sql, access, "c-alba");
    assert.equal(never.unseenCounts?.all, null);
    assert.equal(never.unseenCounts?.tips, null);
    assert.equal(never.fanlinkUnread, null);
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      status: 200,
      motivo: "ok",
      reason: null,
      items: [item("tip1", "tip", "2026-11-05T10:00:00.000Z")],
    });
    const ok = await notificationPageFor(sql, access, "c-alba");
    assert.equal(ok.unseenCounts?.all, 1);
    assert.equal(ok.unseenCounts?.tips, 1);
    assert.equal(ok.unseenCounts?.likes, 0);
    assert.equal(ok.unseenCounts?.onlyfans, 0);
    assert.equal(ok.fanlinkUnread, 1);
    await saveNotificationRead(sql, "c-alba", { captured: false, motivo: "no se pudo leer", reason: "no se pudo leer", status: 500, items: [] });
    const failed = await notificationPageFor(sql, access, "c-alba");
    assert.equal(failed.unseenCounts?.all, null);
    assert.equal(failed.fanlinkUnread, null);
  } finally {
    await pg.close();
  }
});

test("el panel pide como mucho 10 por pestaña, no deja cargar más y no las marca vistas", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: Array.from({ length: 15 }, (_, i) => item(`tip${String(i).padStart(2, "0")}`, "tip", `2026-11-05T12:${String(i).padStart(2, "0")}:00.000Z`)),
    });
    const access = { userId: "chatter", role: "member" as const, creatorIds: ["c-alba"] };
    const page = await notificationPageFor(sql, access, "c-alba", "tips", false, 10);
    assert.equal(page.items.length, 10);
    assert.equal(page.items.every((row) => row.seen === false), true);
    const stored = await listNotificationRows(sql, "c-alba", "chatter", { role: "member", tab: "tips", limit: 50 });
    assert.equal(stored.rows.length, 10);
    assert.equal(stored.rows.every((row) => row.seenAt == null), true);
    assert.equal(page.unseenCounts?.tips, 15);
  } finally {
    await pg.close();
  }
});

test("la ruta del panel, con limit 20 o 50, devuelve como máximo 10 y sin cursor", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: Array.from({ length: 15 }, (_, i) => item(`tip${String(i).padStart(2, "0")}`, "tip", `2026-11-05T12:${String(i).padStart(2, "0")}:00.000Z`)),
    });
    const access = { userId: "dueña", role: "owner" as const, creatorIds: ["c-alba"] };
    const rows20 = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner", tab: "tips", limit: 20 });
    const rows50 = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner", tab: "tips", limit: 50 });
    assert.equal(rows20.rows.length, 10);
    assert.equal(rows50.rows.length, 10);
    const page20 = await notificationPageFor(sql, access, "c-alba", "tips", false, 20);
    const page50 = await notificationPageFor(sql, access, "c-alba", "tips", false, 50);
    assert.equal(page20.items.length, 10);
    assert.equal(page50.items.length, 10);
    // Ignora el cursor: sigue siendo la primera página (las más nuevas), no una página posterior.
    assert.deepEqual(page20.items.map((row) => row.key), page50.items.map((row) => row.key));
    assert.deepEqual(rows20.rows.map((row) => row.key), page20.items.map((row) => row.key));
    assert.equal(page20.items[0]?.key, "tip14");
  } finally {
    await pg.close();
  }
});



test("listNotificationRows con limit 0 o negativo devuelve 10", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: Array.from({ length: 15 }, (_, i) => item(`tip${String(i).padStart(2, "0")}`, "tip", `2026-11-05T12:${String(i).padStart(2, "0")}:00.000Z`)),
    });
    const zero = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner", tab: "tips", limit: 0 });
    const neg = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner", tab: "tips", limit: -3 });
    const unset = await listNotificationRows(sql, "c-alba", "dueña", { role: "owner", tab: "tips" });
    assert.equal(zero.rows.length, 10);
    assert.equal(neg.rows.length, 10);
    assert.equal(unset.rows.length, 10);
    assert.deepEqual(zero.rows.map((row) => row.key), unset.rows.map((row) => row.key));
    assert.equal(zero.rows[0]?.key, "tip14");
  } finally {
    await pg.close();
  }
});

test("al marcar las visibles del panel, el contador baja, la lista sigue y otro dispositivo lo ve", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-gaby", {
      captured: true,
      reason: null,
      items: [
        item("sub1", "subscription", "2026-11-05T16:00:00.000Z"),
        item("ppv1", "ppv", "2026-11-05T15:00:00.000Z"),
        item("ppv2", "ppv", "2026-11-05T14:00:00.000Z"),
        item("ppv3", "ppv", "2026-11-05T13:00:00.000Z"),
        item("tip1", "tip", "2026-11-05T12:00:00.000Z"),
        item("tip2", "tip", "2026-11-05T11:00:00.000Z"),
      ],
    });
    const ana = { userId: "ana", role: "member" as const, creatorIds: ["c-gaby"] };
    const before = await notificationPageFor(sql, ana, "c-gaby", "all");
    assert.equal(before.unseenCounts?.all, 6);
    assert.equal(before.unseenCounts?.subscriptions, 1);
    assert.equal(before.unseenCounts?.purchases, 3);
    assert.equal(before.unseenCounts?.tips, 2);
    // Sin esta marca (abrir el panel), el botón se queda en 6: ese era el fallo.
    const opened = chatNotificationPanelAfterOpen(
      before.items.map((row) => ({ ...row, creatorId: "c-gaby" })),
      before.unseenCounts,
      "c-gaby",
      "all",
    );
    assert.equal(opened.buttonCount, 0);
    assert.equal(opened.keysToMark.length, 6);
    await markNotificationPage(sql, ana, "c-gaby", opened.keysToMark);
    const after = await notificationPageFor(sql, ana, "c-gaby", "all");
    assert.equal(after.items.length, 6);
    assert.equal(after.items.every((row) => row.seen), true);
    assert.equal(after.unseenCounts?.all, 0);
    assert.equal(after.unseenCounts?.subscriptions, 0);
    assert.equal(after.unseenCounts?.purchases, 0);
    assert.equal(after.unseenCounts?.tips, 0);
    assert.equal(await countFanlinkUnread(sql, "c-gaby", "ana", "member"), 0);
    // Mismo usuario en otro dispositivo, y otro chatter de la misma creadora.
    const anaOtraSesion = await notificationPageFor(sql, ana, "c-gaby", "all");
    assert.equal(anaOtraSesion.unseenCounts?.all, 0);
    const bea = { userId: "bea", role: "member" as const, creatorIds: ["c-gaby"] };
    const forBea = await notificationPageFor(sql, bea, "c-gaby", "all");
    assert.equal(forBea.items.length, 6);
    assert.equal(forBea.items.every((row) => row.seen), true);
    assert.equal(forBea.unseenCounts?.all, 0);
    const badges = await listUnseenNoticeBadges(sql, ["c-gaby"]);
    assert.equal(badges[0]?.unread, 0);
  } finally {
    await pg.close();
  }
});

test("si el panel solo muestra 10 de 15, «Ver más» deja el recuento en 0 y las filas siguen en la lista", async () => {
  const { pg, sql } = await database();
  try {
    await saveNotificationRead(sql, "c-alba", {
      captured: true,
      reason: null,
      items: Array.from({ length: 15 }, (_, i) => item(`tip${String(i).padStart(2, "0")}`, "tip", `2026-11-05T12:${String(i).padStart(2, "0")}:00.000Z`)),
    });
    const access = { userId: "chatter", role: "member" as const, creatorIds: ["c-alba"] };
    const page = await notificationPageFor(sql, access, "c-alba", "all");
    assert.equal(page.items.length, 10);
    assert.equal(page.unseenCounts?.all, 15);
    assert.equal(page.hasMoreUnseen, true);
    const opened = chatNotificationPanelAfterOpen(
      page.items.map((row) => ({ ...row, creatorId: "c-alba" })),
      page.unseenCounts,
      "c-alba",
      "all",
    );
    assert.equal(opened.keysToMark.length, 10);
    assert.equal(opened.buttonCount, 5);
    await markNotificationPage(sql, access, "c-alba", opened.keysToMark);
    const after = await notificationPageFor(sql, access, "c-alba", "all");
    assert.equal(after.items.length, 10);
    assert.equal(after.items.every((row) => row.seen), true);
    assert.equal(after.unseenCounts?.all, 5);
    assert.equal(after.unseenCounts?.tips, 5);
    assert.equal(after.hasMoreUnseen, true);

    const expanded = await notificationPageFor(sql, access, "c-alba", "all", false, undefined, true);
    assert.equal(expanded.items.length, 15);
    assert.equal(expanded.unseenCounts?.all, 5);
    assert.equal(expanded.items.filter((row) => !row.seen).length, 5);
    assert.equal(expanded.hasMoreUnseen, false);
    const rest = expanded.items.filter((row) => !row.seen).map((row) => row.key);
    const afterMore = chatNotificationPanelAfterOpen(
      expanded.items.map((row) => ({ ...row, creatorId: "c-alba" })),
      expanded.unseenCounts,
      "c-alba",
      "all",
    );
    assert.equal(afterMore.keysToMark.length, 5);
    assert.equal(afterMore.buttonCount, 0);
    await markNotificationPage(sql, access, "c-alba", rest);
    const done = await notificationPageFor(sql, access, "c-alba", "all", false, undefined, true);
    assert.equal(done.unseenCounts?.all, 0);
    assert.equal(done.unseenCounts?.tips, 0);
    assert.equal(done.hasMoreUnseen, false);
    assert.equal(done.items.every((row) => row.seen), true);
    const kept = mergeExpandedNoticeList(
      done.items,
      expanded.items.map((row) => ({ ...row, seen: true })),
    );
    assert.equal(kept.length, 15);
    assert.equal(kept.every((row) => row.seen), true);
  } finally {
    await pg.close();
  }
});
