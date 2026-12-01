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
 *
 * node-pg trata un array de JavaScript como array nativo de Postgres (`{a,b}`),
 * no como JSON. Si una columna json/jsonb trae un array u objeto, hay que
 * serializarlo con JSON.stringify. Los text[] (y resto de arrays nativos) se
 * dejan tal cual. Los tipos se leen del esquema del destino, no a mano por tabla.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { attachPoolErrorHandler } from "../scripts/pg-pool-error.mjs";

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

export function isJsonColumnType(dataType, udtName) {
  const dt = String(dataType || "").toLowerCase();
  const udt = String(udtName || "").toLowerCase();
  return dt === "json" || dt === "jsonb" || udt === "json" || udt === "jsonb";
}

export function isPgArrayColumnType(dataType, udtName) {
  if (isJsonColumnType(dataType, udtName)) return false;
  const dt = String(dataType || "").toLowerCase();
  const udt = String(udtName || "");
  return dt === "array" || udt.startsWith("_");
}

/**
 * Prepara un valor para node-pg según el tipo de la columna en el destino.
 * @param {unknown} value
 * @param {{ data_type?: string, udt_name?: string }} colType
 */
export function serializeCell(value, colType = {}) {
  if (value === undefined || value === null) return null;
  if (isJsonColumnType(colType.data_type, colType.udt_name)) {
    // Una cadena ya es JSON textual (o un valor json de tipo string).
    if (typeof value === "string") return value;
    return JSON.stringify(value);
  }
  // text[], integer[], etc.: node-pg ya serializa el array JS como array nativo.
  return value;
}

export function typesByColumn(rows) {
  const map = new Map();
  for (const row of rows) {
    map.set(row.column_name, { data_type: row.data_type, udt_name: row.udt_name });
  }
  return map;
}

export function serializeRow(row, cols, typeMap) {
  return cols.map((col) => serializeCell(row[col], typeMap.get(col) || {}));
}

export async function loadColumnTypes(query, table) {
  const result = await query(
    `select column_name, data_type, udt_name
       from information_schema.columns
      where table_schema = 'public' and table_name = $1`,
    [table],
  );
  const rows = Array.isArray(result) ? result : result.rows || [];
  return typesByColumn(rows);
}

export function isDirectRun(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return metaUrl === pathToFileURL(path.resolve(argv1)).href;
  } catch {
    return false;
  }
}

export async function copyPgliteToPostgres({ src, dest }) {
  const tables = await src.query(
    `select tablename from pg_tables where schemaname = 'public' and tablename <> '_migrations' order by tablename`,
  );
  await dest.query("begin");
  await dest.query("set session_replication_role = replica");
  try {
    for (const { tablename } of tables.rows) {
      const data = await src.query(`select * from ${ident(tablename)}`);
      if (data.rows.length === 0) {
        console.log(`[pglite-to-postgres] ${tablename}: 0 filas`);
        continue;
      }
      const typeMap = await loadColumnTypes((text, params) => dest.query(text, params), tablename);
      const destCols = new Set(typeMap.keys());
      const cols = Object.keys(data.rows[0]).filter((col) => destCols.has(col));
      if (cols.length === 0) {
        console.log(`[pglite-to-postgres] ${tablename}: sin columnas comunes, se omite`);
        continue;
      }
      const colList = cols.map(ident).join(", ");
      let copied = 0;
      for (const row of data.rows) {
        const values = serializeRow(row, cols, typeMap);
        const placeholders = values.map((_, i) => `$${i + 1}`).join(", ");
        await dest.query(
          `insert into ${ident(tablename)} (${colList}) values (${placeholders}) on conflict do nothing`,
          values,
        );
        copied += 1;
      }
      console.log(`[pglite-to-postgres] ${tablename}: ${copied} filas`);
    }
    await dest.query("set session_replication_role = origin");
    await dest.query("commit");
  } catch (err) {
    try {
      await dest.query("rollback");
    } catch {
      // Conservar el error original.
    }
    throw err;
  }
}

async function main() {
  const srcDir = process.env.FANLINK_PGLITE_DIR?.trim();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!srcDir || !databaseUrl) {
    console.error("Faltan FANLINK_PGLITE_DIR y/o DATABASE_URL");
    process.exit(1);
  }

  const src = new PGlite(srcDir);
  await src.waitReady;
  const pool = attachPoolErrorHandler(new pg.Pool({ connectionString: databaseUrl, max: 1 }));
  const client = await pool.connect();

  try {
    await copyPgliteToPostgres({ src, dest: client });
    console.log("[pglite-to-postgres] hecho. Comprueba los recuentos antes de borrar el origen.");
  } catch (err) {
    console.error("[pglite-to-postgres] falló:", err?.message || err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
    await src.close();
  }
}

if (isDirectRun()) {
  await main();
}
