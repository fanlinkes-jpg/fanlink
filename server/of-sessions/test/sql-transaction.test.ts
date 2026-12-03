import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { withSqlTransaction, type ReadSql } from "../sync/store.ts";

type Run = <T>(text: string, params?: unknown[]) => Promise<T[]>;

function toSql(run: Run, pin?: <T>(fn: (sql: ReadSql) => Promise<T>) => Promise<T>): ReadSql {
  const sql: ReadSql = {
    query: <T>(text: string, params: unknown[] = []) => run<T>(text, params),
    isolate: pin ?? (<T>(fn: (inner: ReadSql) => Promise<T>) => fn(sql)),
  };
  return sql;
}

function poolSql(pool: pg.Pool): ReadSql {
  return toSql(
    async <T>(text: string, params: unknown[] = []) => {
      const res = await pool.query(text, params);
      return res.rows as T[];
    },
    async <T>(fn: (sql: ReadSql) => Promise<T>) => {
      const client = await pool.connect();
      try {
        const pinned = toSql(async <R>(text: string, params: unknown[] = []) => {
          const res = await client.query(text, params);
          return res.rows as R[];
        });
        return await fn(pinned);
      } finally {
        client.release();
      }
    },
  );
}

test("en Postgres, begin/commit por el pool no es una transacción; isolate sí", async (t) => {
  const databaseUrl = process.env.FANLINK_TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!databaseUrl?.trim()) {
    t.skip("sin FANLINK_TEST_DATABASE_URL ni DATABASE_URL");
    return;
  }
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
  const table = "sql_tx_demo";
  try {
    await pool.query(`create table if not exists ${table} (id integer primary key, note text)`);
    await pool.query(`truncate ${table}`);

    // El patrón viejo: cada pool.query puede ir a otra conexión.
    // begin en A, insert en B (se confirma solo), rollback en A: la fila sigue.
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("begin");
      await b.query(`insert into ${table} (id, note) values (1, 'por otra conexión')`);
      await a.query("rollback");
    } finally {
      a.release();
      b.release();
    }
    const leaked = await pool.query(`select note from ${table} where id = 1`);
    assert.equal(leaked.rows[0]?.note, "por otra conexión");

    await pool.query(`truncate ${table}`);
    const sql = poolSql(pool);
    await withSqlTransaction(sql, async (tx) => {
      await tx.query(`insert into ${table} (id, note) values (2, 'se deshace')`);
      throw new Error("fuerzo rollback");
    }).catch((error) => {
      if (!(error instanceof Error) || error.message !== "fuerzo rollback") throw error;
    });
    const afterRollback = await pool.query(`select id from ${table} where id = 2`);
    assert.equal(afterRollback.rows.length, 0);

    await withSqlTransaction(sql, async (tx) => {
      await tx.query(`insert into ${table} (id, note) values (3, 'queda')`);
    });
    const kept = await pool.query(`select note from ${table} where id = 3`);
    assert.equal(kept.rows[0]?.note, "queda");
  } finally {
    await pool.query(`drop table if exists ${table}`).catch(() => undefined);
    await pool.end();
  }
});

test("withSqlTransaction también hace rollback en PGlite (una conexión, sin isolate)", async () => {
  const db = new PGlite();
  await db.exec("create table sql_tx_demo (id integer primary key, note text)");
  const sql: ReadSql = {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
  await withSqlTransaction(sql, async (tx) => {
    await tx.query("insert into sql_tx_demo (id, note) values (1, 'se deshace')");
    throw new Error("fuerzo rollback");
  }).catch((error) => {
    if (!(error instanceof Error) || error.message !== "fuerzo rollback") throw error;
  });
  const after = await db.query<{ id: number }>("select id from sql_tx_demo where id = 1");
  assert.equal(after.rows.length, 0);
  await withSqlTransaction(sql, async (tx) => {
    await tx.query("insert into sql_tx_demo (id, note) values (2, 'queda')");
  });
  const kept = await db.query<{ note: string }>("select note from sql_tx_demo where id = 2");
  assert.equal(kept.rows[0]?.note, "queda");
});
