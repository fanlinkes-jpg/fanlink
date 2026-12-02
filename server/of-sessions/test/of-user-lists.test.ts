import assert from "node:assert/strict";
import { test } from "node:test";
import { followedAtOf, listItems, OF_PAGE_SIZE, ofListsProgress, readOfList, signedGet, syncOfUserLists, systemListsOf, type OfGet } from "../sync/of-user-lists.ts";
import { listFanLists, refreshFanLists } from "../campaigns/fan-lists-store.ts";
import { loadSmartFans } from "../campaigns/smart-data.ts";
import { migratedDb } from "./pg-all.ts";

const now = new Date("2026-11-29T12:00:00Z");

type Fake = { paths: string[]; get: OfGet };

/**
 * Un OnlyFans de mentira con las rutas de la web: subscribers?type=active|expired, subscribes (Following),
 * /lists (índice con los ids reales) y /lists/{id}/users. Cada lista se pagina de 10 en 10 como la web.
 */
function fakeOf(
  data: Record<string, Array<Record<string, unknown>>>,
  opts: { failAt?: { key: string; offset: number; status: number }; index?: unknown; ids?: Record<string, string> } = {},
): Fake {
  const paths: string[] = [];
  const byId = new Map(Object.entries(opts.ids ?? {}).map(([key, id]) => [id, key]));
  const get: OfGet = async (path) => {
    paths.push(path);
    const url = new URL(`https://x${path}`);
    if (url.pathname === "/api2/v2/lists") return { ok: true, status: 200, body: opts.index ?? { list: [], hasMore: false }, reason: null, stop: false };
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    let key: string;
    if (url.pathname === "/api2/v2/subscriptions/subscribes") key = "following";
    else if (url.pathname.startsWith("/api2/v2/lists/")) {
      const id = decodeURIComponent(url.pathname.split("/")[4]!);
      key = byId.get(id) ?? (opts.ids ? `sin-id:${id}` : id);
    } else key = url.searchParams.get("type") as string;
    if (opts.failAt && opts.failAt.key === key && opts.failAt.offset === offset) {
      const status = opts.failAt.status;
      return { ok: false, status, body: null, reason: status === 429 ? "OnlyFans pide esperar (429)." : `OnlyFans respondió ${status}.`, stop: status === 429 || status === 401 };
    }
    if (key.startsWith("sin-id:")) return { ok: false, status: 404, body: null, reason: "OnlyFans respondió 404.", stop: false };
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
    }, {
      index: { list: [{ id: 11, type: "rebill_on", usersCount: 20 }, { id: 12, type: "rebill_off", usersCount: 5 }], hasMore: false },
      ids: { rebill_on: "11", rebill_off: "12" },
    });
    // Estado previo: la lectura antigua solo conocía algunos activos y los daba a todos con renovación.
    await sql.query("insert into of_fan_read (creator_id, fan_key, display_name, status, spent_cents, renew_auto, synced_at) values ('c-1','1','Fan 1','active',1100,true,now())");
    const summary = await syncOfUserLists(sql, "c-1", of.get, now);
    assert.deepEqual(summary.map((item) => [item.key, item.fans, item.complete]), [["active", 25, true], ["expired", 12, true], ["rebill_on", 20, true], ["rebill_off", 5, true], ["following", 38, true]]);
    assert.ok(of.paths.every((path) => /^\/api2\/v2\/(lists\?|subscriptions\/subscribers\?type=(active|expired)|subscriptions\/subscribes\?|lists\/(11|12)\/users\?)/.test(path)), "solo rutas de lectura");

    const fans = await loadSmartFans(sql, "c-1");
    assert.equal(fans.length, 38, "25 activos, 12 caducados y el 999 de Following (seguido y no activo = caducado)");
    assert.equal(fans.filter((fan) => fan.status === "active").length, 25);
    assert.equal(fans.filter((fan) => fan.status === "expired").length, 13);
    assert.equal(fans.find((fan) => fan.fanKey === "1")?.renewAuto, true);
    assert.equal(fans.find((fan) => fan.fanKey === "22")?.renewAuto, false);
    assert.equal(fans.find((fan) => fan.fanKey === "30")?.renewAuto, null, "un caducado no está en Renew On ni Off");

    const lists = await refreshFanLists(sql, "c-1", now);
    const count = (key: string) => lists.find((item) => item.baseKey === key)!;
    assert.equal(count("renovacion-on").count, 20);
    assert.equal(count("renovacion-off").count, 5);
    assert.equal(count("fans").count, 25);
    assert.equal(count("caducados").count, 13, "Caducados = Seguidos − Activos (más los de la lista expired)");
    assert.equal(count("seguidos").count, 38);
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
    assert.equal(by("fans").count, 2, "Fans sale de los activos ya conocidos");
    assert.equal(by("renovacion-on").noData, 2);
    assert.equal(by("seguidos").noData, 2);
    // Una lectura cortada guarda lo leído pero no cuenta como completa.
    const of = fakeOf({ active: range(1, 40) }, { failAt: { key: "active", offset: 20, status: 429 } });
    const summary = await syncOfUserLists(sql, "c-1", of.get, now);
    assert.equal(summary.length, 1, "tras un 429 no sigue con las demás listas");
    assert.equal(summary[0]!.complete, false);
    lists = await refreshFanLists(sql, "c-1", now);
    // «Fans» (activos) sale de los activos ya conocidos aunque la lectura se cortara.
    assert.equal(lists.find((item) => item.baseKey === "fans")!.count, 20);
    assert.equal(lists.find((item) => item.baseKey === "fans")!.noData, 0);
    assert.equal(lists.find((item) => item.baseKey === "caducados")!.noData, 20, "sin Caducados ni Seguidos leídos, no se sabe cuántos caducados hay");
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

test("caso tipo Allison: 67 activos, Renew On/Off con id real de /lists, Caducados da 400 y Seguidos completa el total", async () => {
  const { db, sql } = await migratedDb();
  try {
    // Lo que ya tenía el CRM: los 67 activos de la lectura normal, sin desglose ni listas.
    for (let id = 1; id <= 67; id += 1) {
      await sql.query("insert into of_fan_read (creator_id, fan_key, display_name, status, spent_cents, subscribed_at, synced_at) values ('u1fpdnp',$1,$2,'active',$3,$4,now())", [String(id), `Fan ${id}`, id === 67 ? 0 : 799, new Date(now.getTime() - id * 86_400_000).toISOString()]);
    }
    let lists = await refreshFanLists(sql, "u1fpdnp", now);
    const by = (key: string) => lists.find((item) => item.baseKey === key)!;
    assert.equal(by("fans").count, 67, "antes de leer listas, Fans ya sale de los activos conocidos (no «Sin datos»)");
    assert.equal(by("freeloader").count, 1);
    assert.equal(by("low").count, 66, "7,99 $ netos de suscripción = 9,99 $ brutos: es gasto real, Low spender");

    const sub = (id: number, extra: Record<string, unknown> = {}) => ({
      id, username: `u${id}`, name: `Fan ${id}`,
      subscribedOnData: { totalSumm: id === 67 ? 0 : 7.99, subscribesSumm: id === 67 ? 0 : 7.99, tipsSumm: 0, messagesSumm: 0, postsSumm: 0, subscribeAt: new Date(now.getTime() - id * 86_400_000).toISOString() },
      ...extra,
    });
    const following = [
      ...Array.from({ length: 67 }, (_, i) => sub(i + 1)),
      // Antiguos fans que la creadora sigue: no están en activos. La fila trae subscribedByData (la suscripción de la creadora AL fan).
      ...Array.from({ length: 50 }, (_, i) => ({
        id: 500 + i, username: `old${i}`, name: `Antiguo ${i}`,
        subscribedByData: { totalSumm: 999, subscribeAt: now.toISOString(), expiredAt: "2099-01-01T00:00:00Z" },
        subscribedOnData: { totalSumm: 12, subscribesSumm: 12, tipsSumm: i === 0 ? 5 : 0, messagesSumm: i < 3 ? 20 : 0, postsSumm: 0, subscribeAt: "2025-01-01T00:00:00Z", expiredAt: "2025-02-01T00:00:00Z" },
      })),
      { id: 9999, username: "otra_creadora", name: "Otra", isPerformer: true },
    ];
    const of = fakeOf(
      {
        active: Array.from({ length: 67 }, (_, i) => sub(i + 1)),
        following,
        rebill_on: Array.from({ length: 44 }, (_, i) => sub(i + 1)),
        rebill_off: Array.from({ length: 23 }, (_, i) => sub(i + 45)),
      },
      {
        index: { list: [{ id: 111, type: "rebill_on", usersCount: 44 }, { id: 222, type: "rebill_off", usersCount: 23 }, { id: "following", type: "following", usersCount: 117 }, { id: 333, type: "custom", name: "VIP" }], hasMore: false },
        ids: { rebill_on: "111", rebill_off: "222" },
        failAt: { key: "expired", offset: 0, status: 400 },
      },
    );
    const summary = await syncOfUserLists(sql, "u1fpdnp", of.get, now);
    assert.deepEqual(summary.map((item) => [item.key, item.fans, item.complete]), [["active", 67, true], ["expired", 0, false], ["rebill_on", 44, true], ["rebill_off", 23, true], ["following", 117, true]]);
    assert.equal(summary[1]!.reason, "Error 400 en Caducados", "el 400 de una lista se ve y no corta las demás");
    assert.ok(of.paths.some((path) => path.startsWith("/api2/v2/lists/111/users?")), "Renew On con el id real");
    assert.ok(of.paths.some((path) => path.startsWith("/api2/v2/subscriptions/subscribes?")), "Seguidos por la ruta de la web");
    const progress = ofListsProgress("u1fpdnp")!;
    assert.equal(progress.running, false);
    assert.equal(progress.done.find((item) => item.key === "expired")?.reason, "Error 400 en Caducados");

    const fans = await loadSmartFans(sql, "u1fpdnp");
    assert.equal(fans.length, 117, "67 activos + 50 antiguos de Seguidos; la otra creadora no");
    const old = fans.find((fan) => fan.fanKey === "500")!;
    assert.equal(old.status, "expired");
    assert.equal(old.spentCents, 1500, "gasto del fan (12 $ netos → 15 $), no lo que la creadora le pagó");
    assert.equal(old.subscribedAt, "2025-01-01T00:00:00.000Z");

    lists = await refreshFanLists(sql, "u1fpdnp", now);
    assert.equal(by("fans").count, 67);
    assert.equal(by("seguidos").count, 117);
    assert.equal(by("caducados").count, 50, "Caducados = Seguidos − Activos");
    assert.equal(by("caducados").noData, 0);
    assert.equal(by("caducados-con-gasto").count, 50);
    assert.equal(by("renovacion-on").count, 44);
    assert.equal(by("renovacion-off").count, 23);
    assert.equal(by("freeloader").count, 1);
    assert.equal(by("ppv-sin-propinas").count, 2, "2 antiguos compraron PPV y nunca dieron propina (el 500 sí dio)");
    assert.equal(by("ppv-sin-propinas").noData, 0);
    // Con el desglose, quien solo pagó suscripción no tiene «última compra»: Inactivos ya no es «Sin datos» para ellos.
    assert.equal(by("inactivos").noData, 3, "solo los 3 que compraron algo sin fecha conocida");
  } finally {
    await db.close();
  }
});

test("systemListsOf encuentra los ids reales por tipo y signedGet no revienta si fallan las reglas de firma", async () => {
  const found = systemListsOf({ list: [{ id: 41, type: "rebill_on", usersCount: 3 }, { id: "x y", type: "rebill_off" }, { id: 7, type: "custom" }] });
  assert.deepEqual(found.ids, { rebill_on: "41" });
  assert.equal(found.totals.rebill_on, 3);
  const state = {
    cookies: [
      { name: "auth_id", value: "1", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const },
      { name: "sess", value: "s", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const },
      { name: "fp", value: "f", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const },
    ],
    origins: [],
  };
  const get = signedGet(state as never, { fetch: (async () => { throw new Error("red"); }) as typeof fetch, now: () => now.getTime() });
  const page = await get("/api2/v2/lists?limit=100&offset=0&format=infinite");
  assert.equal(page.ok, false);
  assert.equal(page.stop, true);
  assert.match(page.reason ?? "", /firma|conectar/);
});


test("la fecha del follow sale de subscribedByData y se guarda en Seguidos; sin esa fecha no se inventa", async () => {
  assert.equal(followedAtOf({
    subscribedByData: { subscribeAt: "2026-11-30T23:30:00.000Z" },
    subscribedOnData: { subscribeAt: "2025-01-01T00:00:00Z" },
  }), "2026-11-30T23:30:00.000Z");
  assert.equal(followedAtOf({ subscribedOnData: { subscribeAt: "2025-01-01T00:00:00Z" } }), null);

  const { db, sql } = await migratedDb();
  try {
    const of = fakeOf({
      following: [
        {
          id: 7, username: "confecha", name: "Con fecha",
          subscribedByData: { subscribeAt: "2026-11-30T23:30:00.000Z" },
          subscribedOnData: { subscribeAt: "2025-01-01T00:00:00Z", totalSumm: 0 },
        },
        {
          id: 8, username: "sinfecha", name: "Sin fecha",
          subscribedOnData: { subscribeAt: "2025-01-01T00:00:00Z", totalSumm: 0 },
        },
      ],
    });
    const summary = await syncOfUserLists(sql, "c-follow", of.get, now);
    assert.equal(summary.find((item) => item.key === "following")?.complete, true);
    const rows = await sql.query<{ fan_key: string; followed_at: Date | string | null }>(
      "select fan_key, followed_at from of_list_member where creator_id = $1 and list_key = $2 order by fan_key",
      ["c-follow", "following"],
    );
    assert.equal(rows.length, 2);
    const withDate = rows.find((row) => row.fan_key === "7");
    const without = rows.find((row) => row.fan_key === "8");
    const stamp = withDate?.followed_at instanceof Date ? withDate.followed_at.toISOString() : withDate?.followed_at;
    assert.equal(stamp, "2026-11-30T23:30:00.000Z");
    assert.equal(without?.followed_at ?? null, null);
  } finally {
    await db.close();
  }
});

test("si OnlyFans duplica usuarios entre páginas, se registra total-menor y la lista no queda en Sin datos", async () => {
  const page1 = range(1, 10);
  const page2 = range(8, 12);
  let calls = 0;
  const get: OfGet = async () => {
    calls += 1;
    if (calls === 1) return { ok: true, status: 200, body: { list: page1, hasMore: true }, reason: null, stop: false };
    return { ok: true, status: 200, body: { list: page2, hasMore: false }, reason: null, stop: false };
  };
  const warnings: string[] = [];
  const read = await readOfList(get, "active", now, { expectedTotal: 15, warn: (line) => warnings.push(line) });
  assert.equal(read.complete, true);
  assert.equal(read.declared, 15);
  assert.match(read.reason ?? "", /OnlyFans declara 15/);
  assert.equal(read.fans.length, 12);
  assert.equal(warnings.some((line) => line.includes("total-menor") && line.includes("declarado=15") && line.includes("leidos=12")), true, warnings.join("\n"));
});
