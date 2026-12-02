import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { fansFromSubscribersJson } from "../sync/collect.ts";
import { earningsOutcomeFor, isAuthFlag, outcomeFromParsed, parseEarningsJson, parseFansJson } from "../sync/parse.ts";
import { confirmFansFromLists, reasonWithoutFans, saveCreatorRead, type ReadSql } from "../sync/store.ts";

const NOW = new Date("2026-12-02T08:00:00.000Z");
const here = path.dirname(fileURLToPath(import.meta.url));

test("la lectura pasiva cuenta como fans a las suscriptoras que son creadoras (Jose) y no a la propia cuenta", () => {
  const body = {
    list: [
      { id: 11, username: "creadora_a", isPerformer: true },
      { id: 12, username: "creadora_b", isPerformer: true },
      { id: 99, username: "yo", isAuth: true },
    ],
  };
  const fans = fansFromSubscribersJson(body, NOW);
  assert.deepEqual(fans.map((fan) => fan.handle).sort(), ["creadora_a", "creadora_b"]);
  assert.equal(outcomeFromParsed(fans.length, body), "ok");
});

test("0 ventas: un gráfico con días a 0 o vacío es una lectura válida, no un error", () => {
  const zeros = { chartAmount: [{ date: "2026-12-01", count: 0 }, { date: "2026-12-02", count: 0 }], total: 0, gross: 0 };
  const rows = parseEarningsJson(zeros, NOW, { by: "total" });
  assert.equal(rows.length, 2);
  assert.equal(earningsOutcomeFor("https://onlyfans.com/api2/v2/earnings/chart", rows.length, zeros), "ok");
  assert.equal(earningsOutcomeFor("https://onlyfans.com/api2/v2/earnings/chart", 0, { chartAmount: [], total: 0 }), "empty");
});

test("reasonWithoutFans quita solo la parte de fans", () => {
  assert.equal(reasonWithoutFans("sin datos todavía (ingresos). sin datos todavía (fans)"), "sin datos todavía (ingresos)");
  assert.equal(reasonWithoutFans("sin datos todavía (fans)"), null);
  assert.equal(reasonWithoutFans("página cambiada (fans). página cambiada (ingresos)"), "página cambiada (ingresos)");
  assert.equal(reasonWithoutFans(null), null);
});

async function database(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  for (const file of ["0007_of_reads.sql", "0008_sync_schedule.sql", "0012_extended_read.sql", "0017_tx_cursor_key.sql"]) {
    await pg.exec(await readFile(path.resolve(here, "../../../migrations", file), "utf8"));
  }
  const sql: ReadSql = {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      return (await pg.query<T>(text, params)).rows;
    },
  };
  return { pg, sql };
}

const failedRead = (reason: string) => ({ earnings: [], fans: [], transactions: [], earningsCaptured: false, fansCaptured: false, reason, jsonPaths: [] });

async function state(sql: ReadSql, id: string) {
  const [row] = await sql.query<{ last_status: string; consecutive_failures: number; last_reason: string | null; fans_synced_at: string | null }>(
    "select last_status, consecutive_failures, last_reason, fans_synced_at from of_sync_state where creator_id = $1",
    [id],
  );
  return row;
}

test("Activos entera por la API firmada confirma los fans: sin «sin datos (fans)» y, si no queda otra razón, estado ok", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c-fans", failedRead("sin datos todavía (fans)"), NOW);
    assert.equal((await state(sql, "c-fans"))?.last_status, "error");
    assert.equal(await confirmFansFromLists(sql, "c-fans", true, NOW), true);
    const ok = await state(sql, "c-fans");
    assert.equal(ok?.last_status, "ok");
    assert.equal(ok?.consecutive_failures, 0);
    assert.equal(ok?.last_reason, null);
    assert.ok(ok?.fans_synced_at);
  } finally {
    await pg.close();
  }
});

test("si falla también ingresos, el estado sigue en error solo por ingresos; lista incompleta o sin fila no toca nada", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c-mix", failedRead("sin datos todavía (ingresos). sin datos todavía (fans)"), NOW);
    assert.equal(await confirmFansFromLists(sql, "c-mix", false, NOW), false);
    const untouched = await state(sql, "c-mix");
    assert.equal(untouched?.fans_synced_at, null);
    assert.equal(untouched?.last_reason, "sin datos todavía (ingresos). sin datos todavía (fans)");
    assert.equal(await confirmFansFromLists(sql, "c-mix", true, NOW), true);
    const after = await state(sql, "c-mix");
    assert.equal(after?.last_status, "error");
    assert.equal(after?.consecutive_failures, 1);
    assert.equal(after?.last_reason, "sin datos todavía (ingresos)");
    assert.ok(after?.fans_synced_at);
    assert.equal(await confirmFansFromLists(sql, "c-sin-fila", true, NOW), false);
  } finally {
    await pg.close();
  }
});

test("isAuth también cuenta como propia cuenta con \"true\" o 1", () => {
  assert.equal(isAuthFlag(true), true);
  assert.equal(isAuthFlag("true"), true);
  assert.equal(isAuthFlag("TRUE"), true);
  assert.equal(isAuthFlag(1), true);
  assert.equal(isAuthFlag("1"), true);
  assert.equal(isAuthFlag(false), false);
  assert.equal(isAuthFlag("false"), false);
  assert.equal(isAuthFlag(0), false);
  assert.equal(isAuthFlag(null), false);
  const fans = parseFansJson({
    list: [
      { id: 1, username: "yo_texto", isAuth: "true" },
      { id: 2, username: "yo_num", isAuth: 1 },
      { id: 3, username: "fan_ok", isAuth: false },
    ],
  }, NOW);
  assert.deepEqual(fans.map((fan) => fan.handle), ["fan_ok"]);
});

test("confirmFansFromLists no pisa un error más nuevo que ya no habla de fans (login)", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c-login", failedRead("sin datos todavía (fans)"), NOW);
    await sql.query(
      "update of_sync_state set last_reason = $2, last_status = 'error', consecutive_failures = 4, fans_synced_at = null where creator_id = $1",
      ["c-login", "Sesión caducada: pulsa Reconectar"],
    );
    assert.equal(await confirmFansFromLists(sql, "c-login", true, NOW), false);
    const after = await state(sql, "c-login");
    assert.equal(after?.last_reason, "Sesión caducada: pulsa Reconectar");
    assert.equal(after?.last_status, "error");
    assert.equal(Number(after?.consecutive_failures), 4);
    assert.equal(after?.fans_synced_at, null);
  } finally {
    await pg.close();
  }
});
