import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { ReadSql } from "../sync/store.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** PGlite en memoria con todas las migraciones, para pruebas. Nunca abre la base de datos en vivo. */
export async function migratedDb(): Promise<{ db: PGlite; sql: ReadSql }> {
  const db = new PGlite();
  await db.waitReady;
  const folder = path.join(root, "migrations");
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) await db.exec(await readFile(path.join(folder, name), "utf8"));
  const sql: ReadSql = {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
  return { db, sql };
}
