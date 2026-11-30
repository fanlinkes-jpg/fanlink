import assert from "node:assert/strict";
import { test } from "node:test";
import { listItems, OF_PAGE_SIZE, readOfList, syncOfUserLists, type OfGet } from "../sync/of-user-lists.ts";
import { listFanLists, refreshFanLists } from "../campaigns/fan-lists-store.ts";
import { loadSmartFans } from "../campaigns/smart-data.ts";
import { migratedDb } from "./pg-all.ts";

const now = new Date("2026-11-29T12:00:00Z");

type Fake = { paths: string[]; get: OfGet };

/** Un OnlyFans de mentira: cada lista es un array de usuarios y se pagina de 10 en 10 como la web. */
function fakeOf(data: Record<string, Array<Record<string, unknown>>>, opts: { failAt?: { key: string; offset: number; status: number } } = {}): Fake {
  const paths: string[] = [];
  const get: OfGet = async (path) => {
    paths.push(path);
    const url = new URL(`https://x${path}`);
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    const key = url.pathname.includes("/lists/")
      ? url.pathname.split("/")[4]!
      : (url.searchParams.get("type") as string);
    if (opts.failAt && opts.failAt.key === key && opts.failAt.offset === offset) {
      return { ok: false, status: opts.failAt.status, body: null, reason: "OnlyFans pide esperar.", stop: true };
    }
    const all = data[key] ?? [];
    const list = all.slice(offset, offset + limit);
    return { ok: true, status: 200, body: { list, hasMore: offset + limit < all.length }, reason: null, stop: false };
  };
  return { paths, get };
}

const user = (id: number, patch: Record<string, unknown> = {}) => ({
  id, username: `u${id}`, name: `Fan ${id}`,
  subscribedOnData: { totalSumm: 10 + id, tipsSumm: id % 2 === 0 ? 5 : 0, messagesSumm: 4, subscribesSumm: 3, postsSumm: 0, subscribedOnExpiredNow: false },
  ...patch,
});
const range = (from: number, to: number, patch: Record<string, unknown> = {}) => Array.from({ length: to - from + 1 }, (_, i) => user(from + i, patch));

test("readOfList pagina de 10 en 10 hasta el final y no se queda en la primera pantalla", async () => {
  const of = fakeOf({ active: range(1, 66) });
  const read = await readOfList(of.get, "active", now);
  assert.equal(read.complete, true);
  assert.equal(read.fans.length, 66);
  assert.equal(read.pages, 7);
  assert.equal(of.paths.length, 7);
  assert.ok(of.paths.every((path) => path.includes(`limit=${OF_PAGE_SIZE}`) && path.includes("format=infinite")));
  assert.equal(read.fans[0]!.status, "active");
  assert.equal(read.fans[1]!.tipsCents, 500, "propinas del desglose de la propia fila");
  assert.equal(read.fans[0]!.tipsCents, 0);
  assert.equal(read.fans[0]!.messagesCents, 400);
});

test("los caducados de la ruta expired salen como caducados aunque la fila no lo diga", async () => {
  const of = fakeOf({ expired: range(100, 114) });
  const read = await readOfList(of.get, "expired", now);
  assert.equal(read.fans.length, 15);
  assert.ok(read.fans.every((fan) => fan.status === "expired"));
});

test("un 429 corta la lectura y la deja incompleta; no se da una lista cortada por buena", async () => {
  const of = fakeOf({ active: range(1, 66) }, { failAt: { key: "active", offset: 30, status: 429 } });
  const read = await readOfList(of.get, "active", now);
  assert.equal(read.complete, false);
  assert.equal(read.fans.length, 30);
  assert.match(read.reason ?? "", /esperar/);
});

test("formato inesperado: incompleta y con motivo, sin inventar fans", async () => {
  const read = await readOfList(async () => ({ ok: true, status: 200, body: { error: "x" }, reason: null, stop: false }), "following", now);
  assert.equal(read.complete, false);
  assert.equal(read.fans.length, 0);
  assert.equal(listItems({ list: [1] })?.length, 1);
  assert.equal(listItems("nada"), null);
});

test("sincronización completa: activos, caducados, Renew On/Off y Following; solo GET; las listas cuadran con lo que da OnlyFans", async () => {
  const { db, sql } = await migratedDb();
  try {
    const of = fakeOf({
      active: range(1, 25),
      expired: range(26, 37),
      rebill_on: range(1, 20),
      rebill_off: range(21, 25),
      following: [...range(1, 37), user(999)],
    });
    // Estado previo: la lectura antigua solo conocía algunos activos y los daba a todos con renovación.
    await sql.query("insert into of_fan_read (creator_id, fan_key, display_name, status, spent_cents, renew_auto, synced_at) values ('c-1','1','Fan 1','active',1100,true,now())");
    const summary = await syncOfUserLists(sql, "c-1", of.get, now);
    assert.deepEqual(summary.map((item) => [item.key, item.fans, item.complete]), [["active", 25, true], ["expired", 12, true], ["rebill_on", 20, true], ["rebill_off", 5, true], ["following", 38, true]]);
    assert.ok(of.paths.every((path) => /^\/api2\/v2\/(subscriptions\/subscribers\?type=(active|expired)|lists\/(rebill_on|rebill_off|following)\/users\?)/.test(path)), "solo rutas de lectura");

    const fans = await loadSmartFans(sql, "c-1");
    assert.equal(fans.length, 37, "los 25 activos y los 12 caducados; el 999 de Following no es fan y no se inventa");
    assert.equal(fans.filter((fan) => fan.status === "active").length, 25);
    assert.equal(fans.filter((fan) => fan.status === "expired").length, 12);
    assert.equal(fans.find((fan) => fan.fanKey === "1")?.renewAuto, true);
    assert.equal(fans.find((fan) => fan.fanKey === "22")?.renewAuto, false);
    assert.equal(fans.find((fan) => fan.fanKey === "30")?.renewAuto, null, "un caducado no está en Renew On ni Off");

    const lists = await refreshFanLists(sql, "c-1", now);
    const count = (key: string) => lists.find((item) => item.baseKey === key)!;
    assert.equal(count("renovacion-on").count, 20);
    assert.equal(count("renovacion-off").count, 5);
    assert.equal(count("fans").count, 25);
    assert.equal(count("caducados").count, 12);
    assert.equal(count("seguidos").count, 37);
    assert.equal(count("renovacion-on").noData, 0);
    // Nada de lo que ya estaba se pierde ni se pisa con vacío.
    const stats = await sql.query<{ tips_cents: number | null; spent_cents: number }>("select tips_cents, spent_cents from of_fan_read where creator_id = 'c-1' and fan_key = '2'");
    assert.equal(stats[0]?.tips_cents, 500);
  } finally {
    await db.close();
  }
});

test("hasta que OnlyFans no da la lista completa, las listas que dependen de ella dicen Sin datos y no 0", async () => {
  const { db, sql } = await migratedDb();
  try {
    await sql.query("insert into of_fan_read (creator_id, fan_key, display_name, status, spent_cents, synced_at) values ('c-1','1','A','active',100,now()), ('c-1','2','B','active',100,now())");
    let lists = await refreshFanLists(sql, "c-1", now);
    const by = (key: string) => lists.find((item) => item.baseKey === key)!;
    assert.equal(by("caducados").count, 0);
    assert.equal(by("caducados").noData, 2, "sin la lista expired leída, los 2 son Sin datos");
    assert.equal(by("renovacion-on").noData, 2);
    assert.equal(by("seguidos").noData, 2);
    // Una lectura cortada guarda lo leído pero no cuenta como completa.
    const of = fakeOf({ active: range(1, 40) }, { failAt: { key: "active", offset: 20, status: 429 } });
    const summary = await syncOfUserLists(sql, "c-1", of.get, now);
    assert.equal(summary.length, 1, "tras un 429 no sigue con las demás listas");
    assert.equal(summary[0]!.complete, false);
    lists = await refreshFanLists(sql, "c-1", now);
    assert.equal(lists.find((item) => item.baseKey === "fans")!.noData, 20, "los 20 fans leídos: activo/caducado sigue sin ser fiable");
    assert.equal(lists.find((item) => item.baseKey === "fans")!.count, 0);
  } finally {
    await db.close();
  }
});

test("las listas base nuevas se crean en creadoras que ya tenían las anteriores y las de OnlyFans no se editan", async () => {
  const { db, sql } = await migratedDb();
  try {
    await sql.query("insert into fan_list (id, creator_id, kind, base_key, name, criteria, sort) values ('c-1:renovacion-on','c-1','base','renovacion-on','Con renovación activa','{\"status\":\"active\",\"renewal\":\"on\"}'::jsonb,90)");
    const lists = await listFanLists(sql, "c-1");
    const on = lists.find((item) => item.baseKey === "renovacion-on")!;
    assert.deepEqual(on.criteria, { ofList: "rebill_on" });
    assert.ok(lists.some((item) => item.baseKey === "seguidos") && lists.some((item) => item.baseKey === "caducados"));
  } finally {
    await db.close();
  }
});

test("el autofollow queda apagado por defecto y no hay ninguna ruta de escritura de follow en el código de sincronización", async () => {
  const { db, sql } = await migratedDb();
  try {
    assert.equal((await sql.query("select * from fan_autofollow")).length, 0);
    const { readFile } = await import("node:fs/promises");
    const code = await readFile(new URL("../sync/of-user-lists.ts", import.meta.url), "utf8");
    assert.equal(/method:\s*"(POST|PUT|DELETE|PATCH)"/.test(code), false);
  } finally {
    await db.close();
  }
});
