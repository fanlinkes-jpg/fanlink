import type { ReadSql } from "./store.ts";

/**
 * ¿Existe la columna? Solo se recuerda el sí, por conexión (el objeto `sql`).
 * Si la migración aún no llegó, se vuelve a mirar. Así una lectura de chats o un envío
 * no repiten cada vez una consulta a information_schema.
 */
const known = new WeakMap<object, Set<string>>();

export async function columnExists(sql: ReadSql, table: string, column: string): Promise<boolean> {
  const key = `${table}.${column}`;
  let seen = known.get(sql);
  if (seen?.has(key)) return true;
  const rows = await sql.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_name = $1 and column_name = $2",
    [table, column],
  );
  if (rows.length === 0) return false;
  if (!seen) {
    seen = new Set();
    known.set(sql, seen);
  }
  seen.add(key);
  return true;
}
