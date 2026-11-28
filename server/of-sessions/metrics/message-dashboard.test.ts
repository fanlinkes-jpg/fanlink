import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { loadMessageDashboard, madridDateTime, type MessageScope } from "./message-dashboard.ts";
import { defaultMessageQuery, formatResponse, messagesCsv, normalizeMessageQuery, plainText, safeCell } from "../../../src/lib/message-dashboard.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-11-28T21:00:00Z");

async function database() {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-msgdash-"));
  const pg = new PGlite(dir);
  const files = (await readdir(path.join(root, "migrations"))).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) await pg.exec(await readFile(path.join(root, "migrations", name), "utf8"));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows };
  return { pg, sql };
}

const CREATORS = [
  { id: "c-alba", name: "Alba", avatar: null },
  { id: "c-lucia", name: "Lucía", avatar: "https://example.com/l.jpg" },
];
const AGENCY: MessageScope = { creators: CREATORS, selfId: "owner", agency: true };

async function seed(sql: Awaited<ReturnType<typeof database>>["sql"]) {
  for (const [id, name] of [["u-ana", "Ana"], ["u-leo", "Leo"]] as const) {
    await sql.query(`insert into staff_profile (user_id, display_name, role, perms) values ($1, $2, 'member', '[]'::jsonb)`, [id, name]);
  }
  const base = { synced: "2026-11-28T20:00:00Z" };
  const thread = (creator: string, key: string, fan: string, name: string) =>
    sql.query(`insert into of_chat_thread (creator_id, thread_key, fan_key, fan_name, last_message_at, synced_at) values ($1, $2, $3, $4, $5, $6)`, [creator, key, fan, name, "2026-11-28T19:00:00Z", base.synced]);
  await thread("c-alba", "t1", "f1", "Marta");
  await thread("c-alba", "t2", "f2", "Pablo");
  await thread("c-lucia", "t1", "f1", "Otra Marta");
  type M = { c: string; k: string; t: string; fan: string; fromFan: boolean; body: string; at: string; price?: number; bought?: boolean; author?: string | null; name?: string | null; mass?: string | null; seen?: boolean | null; media?: number; auto?: boolean; event?: string | null };
  const msgs: M[] = [
    { c: "c-alba", k: "a1", t: "t1", fan: "f1", fromFan: true, body: "hola guapa", at: "2026-11-28T10:00:00Z" },
    { c: "c-alba", k: "a2", t: "t1", fan: "f1", fromFan: false, body: "<b>Hola</b> cielo", at: "2026-11-28T10:03:00Z", author: "u-ana", name: "Ana", seen: true },
    { c: "c-alba", k: "a3", t: "t1", fan: "f1", fromFan: false, body: "mira esto", at: "2026-11-28T10:30:00Z", author: "u-ana", name: "Ana", price: 2000, bought: true, media: 3, seen: false },
    { c: "c-alba", k: "a4", t: "t1", fan: "f1", fromFan: false, body: "buenos días", at: "2026-11-28T11:00:00Z", author: null, seen: null },
    { c: "c-alba", k: "a5", t: "t2", fan: "f2", fromFan: false, body: "te escribo yo primero", at: "2026-11-28T12:00:00Z", author: "u-leo", name: "Leo" },
    { c: "c-alba", k: "a6", t: "t2", fan: "f2", fromFan: false, body: "masivo", at: "2026-11-28T12:05:00Z", author: "u-leo", name: "Leo", mass: "m1" },
    { c: "c-alba", k: "a7", t: "t2", fan: "f2", fromFan: false, body: "bienvenida automática", at: "2026-11-28T12:06:00Z", auto: true },
    { c: "c-alba", k: "a8", t: "t2", fan: "f2", fromFan: false, body: "propina", at: "2026-11-28T12:07:00Z", event: "tip" },
    { c: "c-lucia", k: "l1", t: "t1", fan: "f1", fromFan: true, body: "=SUMA(1)", at: "2026-11-28T09:00:00Z" },
    { c: "c-lucia", k: "l2", t: "t1", fan: "f1", fromFan: false, body: "=HYPERLINK(\"x\")", at: "2026-11-28T09:00:30Z", author: "u-ana", name: "Ana", media: 1 },
  ];
  for (const m of msgs) {
    await sql.query(
      `insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, price_cents, purchased, author_id, author_name, mass_id, seen, media_count, automatic, event_kind)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [m.c, m.k, m.t, m.fan, m.fromFan, m.body, m.at, base.synced, m.price ?? null, m.bought ?? null, m.author ?? null, m.name ?? null, m.mass ?? null, m.seen ?? null, m.media ?? null, m.auto ?? null, m.event ?? null],
    );
  }
}

const query = (patch: Record<string, unknown> = {}) => normalizeMessageQuery({ from: "2026-11-28T00:00", to: "2026-11-28T23:59", ...patch }, NOW);

test("solo mensajes directos: sin masivos, automáticos ni eventos; cada fila es de una sola creadora", async () => {
  const { pg, sql } = await database();
  try {
    await seed(sql);
    const view = await loadMessageDashboard(sql, AGENCY, query(), NOW);
    assert.deepEqual(view.rows.map((row) => row.messageKey).sort(), ["a2", "a3", "a4", "a5", "l2"]);
    assert.equal(view.total, 5);
    for (const row of view.rows) assert.equal(row.creatorName, row.creatorId === "c-alba" ? "Alba" : "Lucía");
    assert.deepEqual(view.senders?.map((s) => s.name), ["Ana", "Leo"]);
    const lucia = view.rows.find((row) => row.messageKey === "l2");
    assert.equal(lucia?.replyTo?.text, "=SUMA(1)", "el mensaje del fan sale de la misma creadora, no de Alba");
    assert.equal(lucia?.creatorAvatar, "https://example.com/l.jpg");
  } finally {
    await pg.close();
  }
});

test("mensaje del fan al que responde y tiempo de respuesta solo en la primera respuesta", async () => {
  const { pg, sql } = await database();
  try {
    await seed(sql);
    const view = await loadMessageDashboard(sql, AGENCY, query({ creatorId: "c-alba" }), NOW);
    const by = (key: string) => view.rows.find((row) => row.messageKey === key)!;
    assert.equal(by("a2").text, "Hola cielo");
    assert.equal(by("a2").replyTo?.text, "hola guapa");
    assert.equal(by("a2").responseSeconds, 180);
    assert.equal(formatResponse(by("a2").responseSeconds), "3 min");
    assert.equal(by("a3").replyTo?.text, "hola guapa");
    assert.equal(by("a3").responseSeconds, null, "ya se había respondido: sin tiempo");
    assert.equal(by("a5").replyTo, null, "sin mensaje previo del fan: --");
    assert.equal(by("a5").responseSeconds, null);
    assert.equal(formatResponse(null), "--");
    assert.equal(by("a4").senderName, "Alba", "lo envió la creadora: sale su nombre");
    assert.equal(by("a4").senderId, null);
  } finally {
    await pg.close();
  }
});

test("filtros: remitente, texto, precio, comprado, estado y tipo", async () => {
  const { pg, sql } = await database();
  try {
    await seed(sql);
    const keys = async (patch: Record<string, unknown>) => (await loadMessageDashboard(sql, AGENCY, query(patch), NOW)).rows.map((row) => row.messageKey).sort();
    assert.deepEqual(await keys({ senderId: "u-leo" }), ["a5"]);
    assert.deepEqual(await keys({ senderId: "creator" }), ["a4"]);
    assert.deepEqual(await keys({ text: "cielo" }), ["a2"]);
    assert.deepEqual(await keys({ text: "100%" }), [], "el % no es comodín");
    assert.deepEqual(await keys({ priceMin: 10, priceMax: 30 }), ["a3"]);
    assert.deepEqual(await keys({ priceMin: 25 }), []);
    assert.deepEqual(await keys({ purchased: "yes" }), ["a3"]);
    assert.deepEqual(await keys({ purchased: "no" }), []);
    assert.deepEqual(await keys({ status: "read" }), ["a2"]);
    assert.deepEqual(await keys({ status: "unread" }), ["a3"]);
    assert.deepEqual(await keys({ status: "unknown" }), ["a4", "a5", "l2"]);
    assert.deepEqual(await keys({ type: "ppv" }), ["a3"]);
    assert.deepEqual(await keys({ type: "media" }), ["l2"]);
    assert.deepEqual(await keys({ type: "text" }), ["a2", "a4", "a5"]);
    assert.deepEqual(await keys({ fan: "c-alba|f2" }), ["a5"]);
    assert.deepEqual(await keys({ creatorId: "c-lucia" }), ["l2"]);
    assert.deepEqual(await keys({ from: "2026-11-28T11:10", to: "2026-11-28T12:30" }), ["a3", "a4"]);
    assert.equal(madridDateTime("2026-11-28T10:10").toISOString(), "2026-11-28T09:10:00.000Z");
  } finally {
    await pg.close();
  }
});

test("el chatter solo ve sus mensajes y sus creadoras; el filtro de remitente no amplía", async () => {
  const { pg, sql } = await database();
  try {
    await seed(sql);
    const ana: MessageScope = { creators: [CREATORS[0]!], selfId: "u-ana", agency: false };
    const view = await loadMessageDashboard(sql, ana, query({ senderId: "u-leo" }), NOW);
    assert.deepEqual(view.rows.map((row) => row.messageKey).sort(), ["a2", "a3"]);
    assert.equal(view.senders, null);
    assert.deepEqual(view.fans.map((fan) => fan.value), ["c-alba|f1"], "solo los fans a los que escribió ella");
    assert.ok(view.rows.every((row) => row.creatorId === "c-alba"), "Lucía no está asignada");
    const forced = await loadMessageDashboard(sql, ana, query({ creatorId: "c-lucia" }), NOW);
    assert.equal(forced.rows.length, 0);
    const none = await loadMessageDashboard(sql, { creators: [], selfId: "u-ana", agency: false }, query(), NOW);
    assert.equal(none.total, 0);
  } finally {
    await pg.close();
  }
});

test("paginación estable y consulta ligera sin selectores", async () => {
  const { pg, sql } = await database();
  try {
    await seed(sql);
    const first = await loadMessageDashboard(sql, AGENCY, query({ limit: 2 }), NOW);
    assert.equal(first.rows.length, 2);
    assert.equal(first.hasMore, true);
    const second = await loadMessageDashboard(sql, AGENCY, query({ limit: 2, offset: 2 }), NOW);
    const third = await loadMessageDashboard(sql, AGENCY, query({ limit: 2, offset: 4 }), NOW);
    const all = [...first.rows, ...second.rows, ...third.rows].map((row) => row.messageKey);
    assert.equal(new Set(all).size, 5);
    assert.equal(third.hasMore, false);
    assert.equal(second.fans.length, 0);
    const light = await loadMessageDashboard(sql, AGENCY, query({ limit: 1 }), NOW);
    assert.equal(light.total, 5);
    assert.deepEqual(light.fans, []);
  } finally {
    await pg.close();
  }
});

test("normalización, texto plano y CSV sin fórmulas", () => {
  const q = normalizeMessageQuery({ from: "basura", priceMin: "30", priceMax: "10", limit: 99999, offset: -4, status: "x", text: "  hola  " }, NOW);
  assert.equal(q.from, defaultMessageQuery(NOW).from);
  assert.equal(q.priceMin, 10);
  assert.equal(q.priceMax, 30);
  assert.equal(q.limit, 5000);
  assert.equal(q.offset, 0);
  assert.equal(q.status, "all");
  assert.equal(q.text, "hola");
  assert.equal(plainText("<p>Hola&nbsp;<b>mundo</b><br/>ok</p>"), "Hola mundo ok");
  assert.equal(safeCell("=1+1"), "'=1+1");
  assert.equal(safeCell("hola"), "hola");
  const csv = messagesCsv([{ creatorId: "c", creatorName: "Alba", creatorAvatar: null, messageKey: "k", threadKey: "t", fanKey: "f", fanName: "Marta", senderId: null, senderName: "Alba", text: "=cmd()", mediaCount: 2, priceCents: 500, purchased: true, status: "read", type: "ppv", sentAt: "2026-11-28T10:03:00Z", replyTo: { text: "hola", at: "2026-11-28T10:00:00Z" }, responseSeconds: 180 }]);
  assert.match(csv, /'=cmd\(\)/);
  assert.match(csv, /5,00;Sí;Leído;28\/11\/2026 11:03;3 min/);
  assert.match(csv.split("\n")[0]!, /^Remitente;Creadora;Fan;/);
});
