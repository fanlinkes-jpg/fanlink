import assert from "node:assert/strict";
import { test } from "node:test";
import { declaredTotalOf, readOfList, syncOfUserLists, systemListsOf, type OfGet } from "../sync/of-user-lists.ts";
import { parseFansJson } from "../sync/parse.ts";
import type { ReadSql } from "../sync/store.ts";

const now = new Date("2026-12-01T12:00:00Z");
const ok = (body: unknown): ReturnType<OfGet> => Promise.resolve({ ok: true, status: 200, body, reason: null, stop: false });
const SECRETS = ["usuario_secreto", "Nombre Secreto", "777123", "valor_secreto"];

test("en las listas de suscriptores un fan que también es creadora cuenta; en Seguidos no", async () => {
  const rows = [
    { id: 1, username: "a", isPerformer: true, subscribedOnData: { totalSumm: 5 } },
    { id: 2, username: "b", isPerformer: true, subscribedOnData: { totalSumm: 7 } },
    { id: 3, username: "yo", isAuth: true },
  ];
  const active = await readOfList(() => ok({ list: rows, hasMore: false }), "active", now);
  assert.equal(active.complete, true);
  assert.deepEqual(active.fans.map((fan) => fan.fanKey).sort(), ["1", "2"], "isAuth sigue fuera");
  assert.equal(active.fans[0]!.spentCents, 500);
  const following = await readOfList(() => ok({ list: rows, hasMore: false }), "following", now);
  assert.equal(following.complete, true, "todas son creadoras o la propia cuenta: la forma es válida, lista de fans vacía (0 de verdad)");
  assert.equal(following.fans.length, 0);
  const warnsFollowing: string[] = [];
  await readOfList(() => ok({ list: rows, hasMore: false }), "following", now, { warn: (line) => warnsFollowing.push(line), expectedTotal: 3 });
  assert.equal(warnsFollowing.length, 0, "sin forma-no-reconocida");
  const mixed = await readOfList(() => ok({ list: [...rows, { sinNada: 1 }], hasMore: false }), "following", now);
  assert.equal(mixed.complete, false, "un elemento que no se explica sigue siendo forma no reconocida");
  // parseFansJson sigue descartando isPerformer por defecto (otros lectores no cambian).
  assert.equal(parseFansJson([rows[0]], now).length, 0);
  assert.equal(parseFansJson([rows[0]], now, { keepPerformers: true }).length, 1);
});

test("filas envueltas: la persona va en un hijo y la suscripción fuera", async () => {
  const wrapped = [
    { user: { id: 10, username: "w10", name: "W 10" }, subscribedOnData: { totalSumm: 12, subscribesSumm: 12 } },
    { fan: { id: 11, username: "w11" }, subscribedOnData: { totalSumm: 3 } },
    { id: 12, username: "plano", subscribedOnData: { totalSumm: 4 } },
    { user: { id: 13, username: "w13", subscribedOnData: null, subscribedByData: undefined }, subscribedOnData: { totalSumm: 9 } },
  ];
  const lines: string[] = [];
  const read = await readOfList(() => ok({ list: wrapped, hasMore: false }), "expired", now, { debug: (line) => lines.push(line) });
  assert.equal(read.complete, true);
  assert.deepEqual(read.fans.map((fan) => fan.fanKey).sort(), ["10", "11", "12", "13"]);
  assert.equal(read.fans.find((fan) => fan.fanKey === "13")?.spentCents, 900, "subscribedOnData:null de dentro no pisa el de fuera");
  assert.equal(read.fans.find((fan) => fan.fanKey === "10")?.spentCents, 1200, "los datos de suscripción de fuera se conservan");
  assert.equal(read.fans.find((fan) => fan.fanKey === "10")?.status, "expired");
  assert.match(lines[0]!, /envueltas=3 envuelta-en=user/);
  assert.equal(lines.join("\n").includes("w10"), false);
});

test("elementos que no dan fila: lista incompleta («Sin datos», no 0) y log de la forma sin valores, con o sin debug", async () => {
  const items = [{ nombreRaro: "valor_secreto", datos: { alias: "usuario_secreto", importe: 777123 } }, { otro: "Nombre Secreto" }];
  const warns: string[] = [];
  const read = await readOfList(() => ok({ list: items, hasMore: false }), "active", now, { warn: (line) => warns.push(line) });
  assert.equal(read.complete, false);
  assert.equal(read.fans.length, 0);
  assert.match(read.reason ?? "", /formato que no se reconoce/);
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /lista=active forma-no-reconocida elementos=2 filas=0 performers=0 envueltas=0 declarado=sin elemento=nombreRaro\|datos anidados=datos\(alias\|importe\)/);
  for (const secret of SECRETS) assert.equal(warns[0]!.includes(secret), false);
});

test("una lista vacía de verdad sigue siendo 0 completa; con un total declarado > 0 y sin filas es «Sin datos»", async () => {
  const empty = await readOfList(() => ok({ list: [], hasMore: false }), "active", now, { expectedTotal: 0 });
  assert.equal(empty.complete, true);
  assert.equal(empty.fans.length, 0);
  const none = await readOfList(() => ok({ list: [], hasMore: false }), "following", now);
  assert.equal(none.complete, true, "sin total declarado no hay motivo para dudar");
  const warns: string[] = [];
  const declared = await readOfList(() => ok({ list: [], hasMore: false }), "following", now, { expectedTotal: 117, warn: (line) => warns.push(line) });
  assert.equal(declared.complete, false);
  assert.match(warns[0]!, /declarado=117/);
});

test("Renew On/Off sin id real en /lists no se piden: sin 404 y sin 0, con su línea de log", async () => {
  const paths: string[] = [];
  const saved: unknown[][] = [];
  const sql = {
    query: async (text: string, params?: unknown[]) => {
      if (text.includes("into of_list_sync")) saved.push(params ?? []);
      return [];
    },
    isolate: async (work: (sql: ReadSql) => Promise<unknown>) => work(sql),
  } as unknown as ReadSql;
  const get: OfGet = (path) => {
    paths.push(path);
    if (path.startsWith("/api2/v2/lists?")) return ok({ list: [{ id: 9, type: "custom" }], hasMore: false });
    return ok({ list: [], hasMore: false });
  };
  const logs: string[] = [];
  const summary = await syncOfUserLists(sql, "c1", get, now, (line) => logs.push(line), {});
  assert.equal(paths.some((path) => path.startsWith("/api2/v2/lists/")), false, "ni rebill_on ni rebill_off como id");
  const byKey = new Map(summary.map((item) => [item.key, item]));
  assert.equal(byKey.get("rebill_on")?.complete, false);
  assert.match(byKey.get("rebill_on")?.reason ?? "", /no ha dado el id de la lista/);
  assert.equal(byKey.get("rebill_off")?.complete, false);
  assert.equal(byKey.get("active")?.complete, true);
  assert.equal(logs.filter((line) => line.includes("sin-id-en-indice")).length, 2);
  assert.ok(logs.every((line) => !line.includes(":debug]")), "el aviso sale sin FANLINK_LISTS_DEBUG");
  assert.equal(saved.length, 5, "las cinco listas dejan su estado (las dos sin id, incompletas)");
});

test("systemListsOf: reconoce el tipo por type, por listType o porque el id sea el tipo; sin id real no hay ruta", () => {
  const found = systemListsOf({ list: [
    { id: 41, type: "rebill_on", usersCount: 3 },
    { id: 42, listType: "rebill_off" },
    { id: "following" },
    { type: "rebill_on" },
  ] });
  assert.deepEqual(found.ids, { rebill_on: "41", rebill_off: "42" });
  const byId = systemListsOf({ list: [{ id: "rebill_on", usersCount: 8 }] });
  assert.deepEqual(byId.ids, { rebill_on: "rebill_on" }, "si el id de la lista es ese texto, es su id real");
  assert.equal(byId.totals.rebill_on, 8);
});

test("si OnlyFans declara más usuarios de los que se leyeron se registra total-menor y la lista no queda en Sin datos", async () => {
  const rows = [{ id: 1, username: "a" }, { id: 2, username: "b" }, { id: 3, username: "c" }];
  const warns: string[] = [];
  const short = await readOfList(() => ok({ list: rows, hasMore: false }), "rebill_on", now, { expectedTotal: 5, warn: (line) => warns.push(line) });
  assert.equal(short.complete, true);
  assert.equal(short.declared, 5);
  assert.equal(declaredTotalOf(short.reason), 5);
  assert.match(short.reason ?? "", /OnlyFans declara 5/);
  assert.equal(short.fans.length, 3, "las filas leídas se conservan");
  assert.match(warns.join("\n"), /total-menor declarado=5 leidos=3/);
  const exact = await readOfList(() => ok({ list: rows, hasMore: false }), "rebill_on", now, { expectedTotal: 3 });
  assert.equal(exact.complete, true);
  assert.equal(exact.reason, null);
  assert.equal(exact.declared ?? null, null);
  const more = await readOfList(() => ok({ list: rows, hasMore: false }), "rebill_on", now, { expectedTotal: 2 });
  assert.equal(more.complete, true, "leer más de lo declarado no es «Sin datos»");
  const none = await readOfList(() => ok({ list: rows, hasMore: false }), "rebill_on", now);
  assert.equal(none.complete, true, "sin total declarado no hay con qué comparar");
  // En Seguidos las creadoras y la propia cuenta descartadas sí explican la diferencia.
  const withPerformers = [{ id: 1, username: "a" }, { id: 2, isPerformer: true }, { id: 3, isAuth: true }];
  const following = await readOfList(() => ok({ list: withPerformers, hasMore: false }), "following", now, { expectedTotal: 3 });
  assert.equal(following.complete, true);
});
