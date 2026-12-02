import assert from "node:assert/strict";
import { test } from "node:test";
import { listsDebugEnabled } from "../sync/lists-debug.ts";
import { readOfList, syncOfUserLists, type OfGet } from "../sync/of-user-lists.ts";
import type { ReadSql } from "../sync/store.ts";

const now = new Date("2026-12-01T12:00:00Z");
const SECRETS = ["usuario_secreto", "Nombre Secreto", "777123", "12.34", "valor_secreto"];

const page = (body: unknown): ReturnType<OfGet> => Promise.resolve({ ok: true, status: 200, body, reason: null, stop: false });

test("FANLINK_LISTS_DEBUG solo se enciende con true o 1", () => {
  assert.equal(listsDebugEnabled({}), false);
  assert.equal(listsDebugEnabled({ FANLINK_LISTS_DEBUG: "false" }), false);
  assert.equal(listsDebugEnabled({ FANLINK_LISTS_DEBUG: "true" }), true);
  assert.equal(listsDebugEnabled({ FANLINK_LISTS_DEBUG: "1" }), true);
});

test("el log de diagnóstico dice la forma y por qué hay 0 filas, sin ningún valor del usuario", async () => {
  const items = [
    { id: 777123, username: "usuario_secreto", name: "Nombre Secreto", isPerformer: true, subscribedOnData: { totalSumm: 12.34, nota: "valor_secreto" } },
    { id: 777124, username: "usuario_secreto", isPerformer: true },
    "texto_secreto",
    { sinNada: "valor_secreto" },
  ];
  const lines: string[] = [];
  const get: OfGet = (path) => (path.includes("offset=0") ? page({ list: items, hasMore: true, extra: [1, 2, 3] }) : page({ list: [], hasMore: false }));
  const read = await readOfList(get, "following", now, { debug: (line) => lines.push(line) });
  assert.equal(read.fans.length, 0);
  assert.equal(read.pages, 2);
  assert.equal(lines.length, 2);
  const first = lines[0]!;
  assert.match(first, /lista=following pagina=1 ruta=\/api2\/v2\/subscriptions\/subscribes status=200 raiz=objeto claves=list\|hasMore\|extra arrays=list:4,extra:3 hasMore=true/);
  assert.match(first, /elementos=4 filas=0 veredicto=ok:0,no-objeto:1,isAuth:0,isPerformer:2,sin-identidad:1/);
  assert.match(first, /elemento=id\|username\|name\|isPerformer\|subscribedOnData anidados=subscribedOnData\(totalSumm\|nota\)/);
  assert.equal(first.includes("?"), false, "sin query");
  for (const line of lines) for (const secret of SECRETS) assert.equal(line.includes(secret), false, `el log no debe llevar ${secret}`);
  assert.match(lines[1]!, /pagina=2 .* hasMore=false elementos=0/);
});

test("lista ausente, raíz distinta y errores HTTP salen como forma, no como contenido", async () => {
  const lines: string[] = [];
  const debug = (line: string) => lines.push(line);
  await readOfList(() => page("texto_secreto"), "following", now, { debug });
  await readOfList(() => page([1, 2]), "expired", now, { debug });
  await readOfList(() => Promise.resolve({ ok: false, status: 404, body: null, reason: "x", stop: false }), "rebill_on", now, { ids: { rebill_on: "111" }, debug });
  assert.match(lines[0]!, /lista=following pagina=1 ruta=\/api2\/v2\/subscriptions\/subscribes status=200 raiz=string .* elementos=sin-lista/);
  assert.match(lines[1]!, /lista=expired .* raiz=array\(2\)/);
  assert.match(lines[2]!, /lista=rebill_on pagina=1 ruta=\/api2\/v2\/lists\/111\/users status=404 sin-cuerpo/);
  assert.equal(lines.join("\n").includes("texto_secreto"), false);
});

test("sin FANLINK_LISTS_DEBUG no sale ninguna línea de diagnóstico; con él, también el índice /lists", async () => {
  const sql = {
    query: async () => [],
    isolate: async (work: (sql: ReadSql) => Promise<unknown>) => work(sql),
  } as unknown as ReadSql;
  const get: OfGet = (path) => {
    if (path.startsWith("/api2/v2/lists?")) return page({ list: [{ id: 5, type: "rebill_on", name: "valor_secreto" }, { id: 6, type: "mi_lista_secreta", name: "valor_secreto" }], hasMore: false });
    return page({ list: [], hasMore: false });
  };
  const off: string[] = [];
  await syncOfUserLists(sql, "c1", get, now, (line) => off.push(line), {});
  assert.equal(off.some((line) => line.includes(":debug]")), false);
  const on: string[] = [];
  await syncOfUserLists(sql, "c1", get, now, (line) => on.push(line), { FANLINK_LISTS_DEBUG: "true" });
  const debug = on.filter((line) => line.includes(":debug]"));
  assert.ok(debug.length >= 5, "índice + una página por lista leída (Renew Off no se pide sin id)");
  assert.match(debug[0]!, /\[fanlink:listas-of:debug\] creator=c1 indice ruta=\/api2\/v2\/lists status=200 .* tipos=rebill_on:1,otro:1 id_rebill_on=si id_rebill_off=no/);
  for (const line of debug) for (const secret of [...SECRETS, "mi_lista_secreta"]) assert.equal(line.includes(secret), false);
});
