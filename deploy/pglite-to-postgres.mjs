#!/usr/bin/env node
/**
 * Punto de partida: copia las tablas de un directorio PGlite a Postgres.
 * NO ejecutarlo contra el único original. Probar antes en una copia.
 *
 * Requisitos: migraciones ya aplicadas en DATABASE_URL
 *   (el destino tiene el esquema; este script no corre migrations/*.sql).
 *
 *   FANLINK_PGLITE_DIR=/ruta/data/pglite DATABASE_URL=postgres://… node deploy/pglite-to-postgres.mjs
 *
 * Omite _migrations. Usa session_replication_role = replica para no chocar con las FK.
 * No toca data/sessions ni data/profiles (viven en el volumen, no en SQL).
 */
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const srcDir = process.env.FANLINK_PGLITE_DIR?.trim();
const databaseUrl = process.env.DATABASE_URL?.trim();
if (!srcDir || !databaseUrl) {
  console.error("Faltan FANLINK_PGLITE_DIR y/o DATABASE_URL");
  process.exit(1);
}

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

const src = new PGlite(srcDir);
await src.waitReady;
const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
const client = await pool.connect();

try {
  const tables = await src.query(
    `select tablename from pg_tables where schemaname = 'public' and tablename <> '_migrations' order by tablename`,
  );
  await client.query("begin");
  await client.query("set session_replication_role = replica");
  for (const { tablename } of tables.rows) {
    const data = await src.query(`select * from ${ident(tablename)}`);
    if (data.rows.length === 0) {
      console.log(`[pglite-to-postgres] ${tablename}: 0 filas`);
      continue;
    }
    const cols = Object.keys(data.rows[0]);
    const colList = cols.map(ident).join(", ");
    let copied = 0;
    for (const row of data.rows) {
      const values = cols.map((c) => row[c]);
      const placeholders = values.map((_, i) => `$${i + 1}`).join(", ");
      await client.query(
        `insert into ${ident(tablename)} (${colList}) values (${placeholders}) on conflict do nothing`,
        values,
      );
      copied += 1;
    }
    console.log(`[pglite-to-postgres] ${tablename}: ${copied} filas`);
  }
  await client.query("set session_replication_role = origin");
  await client.query("commit");
  console.log("[pglite-to-postgres] hecho. Comprueba los recuentos antes de borrar el origen.");
} catch (err) {
  try {
    await client.query("rollback");
  } catch {
    // keep original error
  }
  console.error("[pglite-to-postgres] falló:", err?.message || err);
  process.exit(1);
} finally {
  client.release();
  await pool.end();
  await src.close();
}
