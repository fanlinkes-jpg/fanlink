import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { creatorReadLogLine } from "../sync/read-log.ts";
import { confirmFansFromLists, saveCreatorRead, type ReadSql } from "../sync/store.ts";

const NOW = new Date("2026-12-02T09:00:00.000Z");
const here = path.dirname(fileURLToPath(import.meta.url));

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

const failedRead = (reason: string) => ({
  earnings: [],
  fans: [],
  transactions: [],
  earningsCaptured: false,
  fansCaptured: false,
  reason,
  jsonPaths: [],
});

async function lastReason(sql: ReadSql, id: string): Promise<string | null> {
  const [row] = await sql.query<{ last_reason: string | null }>(
    "select last_reason from of_sync_state where creator_id = $1",
    [id],
  );
  return row?.last_reason ?? null;
}

test("el log de la lectura usa el estado final tras confirmFansFromLists, no el motivo pasivo", async () => {
  const { pg, sql } = await database();
  try {
    const passive = failedRead("sin datos todavía (fans)");
    await saveCreatorRead(sql, "c-fans", passive, NOW);
    const early = creatorReadLogLine("c-fans", { reason: passive.reason, earnings: [], transactions: [] });
    assert.match(early, /resultado=error/);
    assert.match(early, /motivo=sin datos todavía \(fans\)/);

    assert.equal(await confirmFansFromLists(sql, "c-fans", true, NOW), true);
    const line = creatorReadLogLine("c-fans", { reason: await lastReason(sql, "c-fans"), earnings: [], transactions: [] });
    assert.equal(
      line,
      "[fanlink:lectura] cuenta=c-fans resultado=ok tipos=subscribes:0,messages:0,tips:0,posts:0,streams:0,referrals:0,total:0 ranking=no",
    );
    assert.doesNotMatch(line, /motivo=/);
    assert.doesNotMatch(line, /sin datos todavía \(fans\)/);
  } finally {
    await pg.close();
  }
});

test("si quedan ingresos pendientes, el log sigue en error solo por ingresos", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c-mix", failedRead("sin datos todavía (ingresos). sin datos todavía (fans)"), NOW);
    assert.equal(await confirmFansFromLists(sql, "c-mix", true, NOW), true);
    const line = creatorReadLogLine("c-mix", { reason: await lastReason(sql, "c-mix"), earnings: [], transactions: [] });
    assert.match(line, /resultado=error/);
    assert.match(line, /motivo=sin datos todavía \(ingresos\)/);
    assert.doesNotMatch(line, /\(fans\)/);
  } finally {
    await pg.close();
  }
});

test("lectura en curso no espera al estado de la BD", () => {
  assert.equal(creatorReadLogLine("c1", { reason: "sin datos todavía (fans)", alreadyRunning: true }), "[fanlink:lectura] cuenta=c1 resultado=en curso");
});

test("el resultado lo decide el last_status de la BD: un aviso guardado con estado ok no es error", async () => {
  const warned = creatorReadLogLine("c-aviso", { reason: "Atención: 40 fans activos no aparecen en la lectura", status: "ok", earnings: [], transactions: [] });
  assert.match(warned, /resultado=ok/);
  assert.match(warned, / aviso=Atención/);
  assert.doesNotMatch(warned, /motivo=/);
  const failed = creatorReadLogLine("c-error", { reason: "sin datos todavía (ingresos)", status: "error", earnings: [], transactions: [] });
  assert.match(failed, /resultado=error/);
  assert.match(failed, / motivo=sin datos todavía \(ingresos\)/);
  // Sin estado guardado («idle» o ausente) se decide por la razón de la lectura, como antes.
  assert.match(creatorReadLogLine("c-idle", { reason: "x", status: "idle", earnings: [], transactions: [] }), /resultado=error/);
  assert.match(creatorReadLogLine("c-none", { reason: null, earnings: [], transactions: [] }), /resultado=ok/);
});
