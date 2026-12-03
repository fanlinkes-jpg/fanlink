import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { chartEarningsFromResponse } from "../sync/collect.ts";
import { readSignedEarnings, saveSignedEarnings } from "../sync/earnings-signed.ts";
import { saveCreatorRead, type ReadSql } from "../sync/store.ts";

const NOW = new Date("2026-12-02T08:00:00.000Z");
const here = path.dirname(fileURLToPath(import.meta.url));

async function database(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  for (const file of ["0007_of_reads.sql", "0008_sync_schedule.sql", "0012_extended_read.sql", "0017_tx_cursor_key.sql", "0069_earning_kinds.sql", "0081_of_deleted_creator.sql"]) {
    await pg.exec(await readFile(path.resolve(here, "../../../migrations", file), "utf8"));
  }
  return { pg, sql: { async query<T>(text: string, params?: unknown[]): Promise<T[]> { return (await pg.query<T>(text, params)).rows; } } };
}

const passive = (earnings: Parameters<typeof saveCreatorRead>[2]["earnings"]) => ({
  earnings,
  fans: [],
  transactions: [],
  earningsCaptured: true,
  fansCaptured: false,
  reason: null,
  jsonPaths: [],
});

async function rows(sql: ReadSql, id: string) {
  return sql.query<{ day: string; kind: string; amount_cents: number }>(
    "select to_char(day, 'YYYY-MM-DD') as day, kind, amount_cents from of_earning where creator_id = $1 order by day, kind",
    [id],
  );
}

test("un gráfico pasivo de propinas (by=tips) no borra el total de la lectura firmada de esos días; solo reemplaza las propinas", async () => {
  const { pg, sql } = await database();
  try {
    const signed = await readSignedEarnings({
      get: async () => ({ ok: true as const, status: 200, body: { chartAmount: [{ date: "2026-12-01", count: 20 }, { date: "2026-12-02", count: 5 }], gross: 25 }, reason: null, stop: false }),
      now: NOW,
    });
    assert.equal((await saveSignedEarnings(sql, "c1", signed, NOW)).written, true);
    const url = "https://onlyfans.com/api2/v2/earnings/chart?startDate=2026-12-01&endDate=2026-12-02&by=tips";
    const tips = chartEarningsFromResponse(url, { chartAmount: [{ date: "2026-12-01", count: 3 }, { date: "2026-12-02", count: 1 }] }, NOW);
    assert.deepEqual([...new Set(tips.map((row) => row.kind))], ["tip"]);
    await saveCreatorRead(sql, "c1", passive(tips), NOW);
    // Una segunda captura de propinas reemplaza las suyas sin duplicar ni tocar el total.
    await saveCreatorRead(sql, "c1", passive(tips.map((row) => ({ ...row, amountCents: row.amountCents * 2 }))), NOW);
    assert.deepEqual(await rows(sql, "c1"), [
      { day: "2026-12-01", kind: "tip", amount_cents: 600 },
      { day: "2026-12-01", kind: "total", amount_cents: 2000 },
      { day: "2026-12-02", kind: "tip", amount_cents: 200 },
      { day: "2026-12-02", kind: "total", amount_cents: 500 },
    ]);
    // Un gráfico pasivo de total sí reemplaza el total de esos días (y deja las propinas).
    await saveCreatorRead(sql, "c1", passive([{ day: "2026-12-02", kind: "total", amountCents: 900, currency: "USD" }]), NOW);
    assert.deepEqual(await rows(sql, "c1"), [
      { day: "2026-12-01", kind: "tip", amount_cents: 600 },
      { day: "2026-12-01", kind: "total", amount_cents: 2000 },
      { day: "2026-12-02", kind: "tip", amount_cents: 200 },
      { day: "2026-12-02", kind: "total", amount_cents: 900 },
    ]);
  } finally {
    await pg.close();
  }
});
