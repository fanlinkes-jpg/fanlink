/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
/**
 * Lógica compartida para borrar o revisar cuentas de creadoras:
 * inventario real de columnas, limpieza del workspace, accounts.json y ficheros.
 * La usa el script de limpieza (servidor parado) y el borrado en caliente.
 *
 * @typedef {{ table: string, column: string, type?: string }} CreatorColumn
 * @typedef {(text: string, params?: unknown[]) => Promise<unknown>} SqlQueryFn
 * @typedef {{ query: SqlQueryFn }} SqlClient
 * @typedef {SqlQueryFn | SqlClient} SqlSource
 */
import {
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  chmodSync,
  rmSync,
} from "node:fs";
import path from "node:path";

/** @param {unknown} result */
export function rowsOf(result) {
  if (Array.isArray(result)) return result;
  if (result && Array.isArray(result.rows)) return result.rows;
  return [];
}

/** Acepta un `query(text, params)` que ya devuelve filas, o un cliente con `.query` (PGlite o pg). */
/** @param {SqlSource} pgOrQuery
 *  @returns {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} */
export function asQuery(pgOrQuery) {
  if (typeof pgOrQuery === "function") {
    return async (text, params) => rowsOf(await pgOrQuery(text, params));
  }
  if (!pgOrQuery || typeof pgOrQuery.query !== "function") {
    throw new Error("Falta un cliente SQL.");
  }
  return async (text, params) => rowsOf(await pgOrQuery.query(text, params));
}

/** @param {string} value */
function assertIdent(value) {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error("Nombre de tabla o columna no válido.");
  }
  return value;
}

/** Tablas y columnas reales de esta base que apuntan a una creadora. No se inventan nombres. */
/** @param {SqlSource} pgOrQuery
 *  @returns {Promise<CreatorColumn[]>} */
export async function creatorColumns(pgOrQuery) {
  const query = asQuery(pgOrQuery);
  const rows = await query(
    `select c.table_name, c.column_name, c.data_type
       from information_schema.columns c
       join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
        and (c.column_name in ('creator_id', 'creator_ids'))
      order by c.table_name, c.column_name`,
  );
  return rows.map((/** @type {Record<string, unknown>} */ row) => ({
    table: row.table_name,
    column: row.column_name,
    type: row.data_type,
  }));
}

/** @param {unknown} state
 *  @param {readonly string[]} creatorIds */
export function scrubWorkspace(state, creatorIds) {
  if (!state || typeof state !== "object") return state;
  const drop = new Set(creatorIds);
  const next = Array.isArray(state) ? [...state] : { ...state };
  if (Array.isArray(next)) {
    return next
      .filter((item) => !pointsAt(item, drop))
      .map((item) => (item && typeof item === "object" ? scrubWorkspace(item, creatorIds) : item));
  }
  for (const [key, value] of Object.entries(next)) {
    if (key === "creators" && Array.isArray(value)) {
      next[key] = value.filter((item) => !(item && drop.has(item.id)));
      continue;
    }
    if (Array.isArray(value)) {
      next[key] = value
        .filter((item) => !pointsAt(item, drop))
        .map((item) => (item && typeof item === "object" ? scrubWorkspace(item, creatorIds) : item));
    } else if (value && typeof value === "object") {
      next[key] = scrubWorkspace(value, creatorIds);
    }
  }
  return next;
}

/** @param {unknown} item
 *  @param {Set<string>} drop */
function pointsAt(item, drop) {
  if (!item || typeof item !== "object") return false;
  const id = item.creatorId ?? item.creator_id;
  return typeof id === "string" && drop.has(id);
}

/** @param {SqlSource} pgOrQuery
 *  @param {{ accounts: Array<{ id: string }>, creatorIds: readonly string[], columns: readonly CreatorColumn[] }} input */
export async function deleteAccounts(pgOrQuery, { accounts, creatorIds, columns }) {
  const query = asQuery(pgOrQuery);
  const accountIds = accounts.map((/** @type {{ id: string }} */ row) => row.id);
  for (const col of columns) {
    if (col.table === "of_session_account") continue;
    const table = assertIdent(col.table);
    if (col.column === "creator_ids") {
      await query(
        `update "${table}"
            set creator_ids = coalesce((
              select jsonb_agg(value)
                from jsonb_array_elements_text(coalesce(creator_ids, '[]'::jsonb)) as t(value)
               where value <> all($1::text[])
            ), '[]'::jsonb)
          where creator_ids is not null`,
        [creatorIds],
      );
      continue;
    }
    await query(`delete from "${table}" where creator_id = any($1::text[])`, [creatorIds]);
  }
  await query("delete from of_session_account where id = any($1::text[])", [accountIds]);
}

/** @param {string} filePath
 *  @param {readonly string[]} accountIds */
export function removeFromAccountsFile(filePath, accountIds) {
  if (!existsSync(filePath)) return { removed: 0, kept: 0 };
  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw);
  if (parsed.version !== 1 || !Array.isArray(parsed.accounts)) {
    throw new Error("accounts.json no es válido");
  }
  const drop = new Set(accountIds);
  const kept = parsed.accounts.filter((/** @type {{ id?: string } | null} */ item) => item && !drop.has(item.id));
  const removed = parsed.accounts.length - kept.length;
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, accounts: kept }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, filePath);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // el modo ya quedó en el write
  }
  return { removed, kept: kept.length };
}

/** @param {string} id */
export const ACCOUNT_FILE_RELS = (id) => [
  path.join("profiles", id),
  path.join("sessions", `${id}.json`),
  path.join("proxies", `${id}.bin`),
  path.join("live-ready", id),
];

/** @param {string} accountId */
export function accountFileRels(accountId) {
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(accountId)) return [];
  return ACCOUNT_FILE_RELS(accountId);
}

/** @param {string} dataDir
 *  @param {readonly string[]} accountIds */
export function removeAccountFiles(dataDir, accountIds) {
  const removed = [];
  for (const id of accountIds) {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) continue;
    for (const rel of ACCOUNT_FILE_RELS(id)) {
      const target = path.join(dataDir, rel);
      if (!existsSync(target)) continue;
      rmSync(target, { recursive: true, force: true });
      removed.push(rel);
    }
    const portsDir = path.join(dataDir, "proxies", "ports");
    try {
      for (const name of readdirSync(portsDir)) {
        const target = path.join(portsDir, name);
        let owner = "";
        try {
          owner = readFileSync(target, "utf8").trim();
        } catch {
          continue;
        }
        if (owner !== id) continue;
        rmSync(target, { force: true });
        removed.push(path.join("proxies", "ports", name));
      }
    } catch (error) {
      if (error && error.code !== "ENOENT") throw error;
    }
  }
  return removed;
}

/** @param {unknown} state
 *  @returns {Set<string>} */
export function pausedCreatorIdsFromState(state) {
  const ids = new Set();
  if (!state || typeof state !== "object" || Array.isArray(state)) return ids;
  const creators = state.creators;
  if (!Array.isArray(creators)) return ids;
  for (const item of creators) {
    if (item && typeof item.id === "string" && item.status === "pausa") ids.add(item.id);
  }
  return ids;
}

/** @param {SqlSource} pgOrQuery */
export async function readWorkspaceState(pgOrQuery) {
  const query = asQuery(pgOrQuery);
  const rows = await query("select state, version from workspace_state where id = 1");
  const row = rows[0];
  if (!row) return { state: null, version: 0 };
  const state = typeof row.state === "string" ? JSON.parse(row.state) : row.state;
  return { state, version: Number(row.version ?? 0) };
}

/** @param {SqlSource} pgOrQuery
 *  @returns {Promise<Set<string>>} */
export async function readPausedCreatorIds(pgOrQuery) {
  const { state } = await readWorkspaceState(pgOrQuery);
  return pausedCreatorIdsFromState(state);
}
