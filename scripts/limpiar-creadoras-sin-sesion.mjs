#!/usr/bin/env node
/**
 * Limpia cuentas de OnlyFans que nunca llegaron a guardar una sesión.
 *
 * Por defecto solo lista (no escribe). Con --borrar, copia data/pglite y borra
 * únicamente las cuentas sin ninguna sesión guardada, con sus filas dependientes,
 * en una transacción. No toca las de sesión caducada o rechazada, ni las que
 * sí tienen sesión (aunque no estén en la allowlist de lectura).
 *
 * Con --cuenta <handle|id> (se puede repetir) la lista y el borrado se limitan
 * a esas cuentas, aunque tengan sesión. Sin --borrar sigue siendo solo lista.
 *
 * Hay que parar el servidor antes (Ctrl+C / SIGTERM). El script se niega si
 * detecta que pglite está en uso. No imprime cookies, sign, sess, x-bc ni tokens.
 *
 *   node scripts/limpiar-creadoras-sin-sesion.mjs
 *   node scripts/limpiar-creadoras-sin-sesion.mjs --borrar
 *   node scripts/limpiar-creadoras-sin-sesion.mjs --cuenta 9ikis52
 *   node scripts/limpiar-creadoras-sin-sesion.mjs --cuenta 9ikis52 --borrar
 *
 * Directorio: FANLINK_DATA_DIR (por defecto ./data) y FANLINK_PGLITE_DIR
 * (por defecto $FANLINK_DATA_DIR/pglite).
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  renameSync,
  chmodSync,
  rmSync,
  statSync,
  readdirSync,
  readlinkSync,
  cpSync,
  realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export function dataPaths(env = process.env, cwd = process.cwd()) {
  const dataDir = path.resolve(env.FANLINK_DATA_DIR?.trim() || path.join(cwd, "data"));
  const pgliteDir = path.resolve(env.FANLINK_PGLITE_DIR?.trim() || path.join(dataDir, "pglite"));
  return { dataDir, pgliteDir };
}

export function sessionFileOf(dataDir, accountId) {
  return path.join(dataDir, "sessions", `${accountId}.json`);
}

export function hasSavedSession(account, dataDir) {
  if (account.has_storage_state === true || account.has_storage_state === "t" || account.has_storage_state === "true") {
    return true;
  }
  const file = sessionFileOf(dataDir, account.id);
  try {
    return existsSync(file) && statSync(file).size > 0;
  } catch {
    return false;
  }
}

/** Caducada o rechazada: hay (o hubo) sesión. No se borra. */
export function sessionKind(account, dataDir) {
  const saved = hasSavedSession(account, dataDir);
  const rejected = account.session_rejected === true || account.session_rejected === "t" || account.session_rejected === "true"
    || account.connection_status === "rejected" || account.connection_status === "login_required";
  if (rejected && saved) return "rechazada";
  if ((account.status === "expired" || account.connection_status === "login_required") && saved) return "caducada";
  if (saved) return "guardada";
  return "sin sesión";
}

export function wouldDelete(account, dataDir) {
  return sessionKind(account, dataDir) === "sin sesión";
}

export function backupName(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "00";
  return `pglite.bak-limpieza-${get("year")}${get("month")}${get("day")}-${get("hour")}${get("minute")}${get("second")}`;
}

export function scrubText(value) {
  if (value == null) return "";
  return String(value)
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/cookie\s*[=:]\s*\S+|authorization[:\s]+(?:bearer\s+)?\S+|bearer\s+\S+|sess=\S+|x-bc=?\S*|sign=\S+|token=\S+|password=\S+|secret=\S+/gi, "[omitido]")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Procesos distintos de este que tienen abierto el directorio de pglite
 * (o lo apuntan en el entorno). En Linux mira /proc; en macOS, lsof.
 */
export function findPgliteUsers(dir) {
  if (!existsSync(dir)) return [];
  let resolved = dir;
  try {
    resolved = realpathSync(dir);
  } catch {
    resolved = path.resolve(dir);
  }
  if (process.platform === "linux" && existsSync("/proc")) {
    return linuxUsers(resolved);
  }
  return lsofUsers(resolved);
}

function linuxUsers(resolved) {
  const found = [];
  let pids = [];
  try {
    pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name) && name !== String(process.pid));
  } catch {
    return lsofUsers(resolved);
  }
  for (const pid of pids) {
    if (processTouches(pid, resolved)) {
      found.push({ pid, cmd: cmdOf(pid) });
    }
  }
  return found;
}

function processTouches(pid, resolved) {
  const prefix = resolved.endsWith("/") ? resolved : `${resolved}/`;
  const hits = (value) => value === resolved || value.startsWith(prefix);
  try {
    if (hits(readlinkSync(`/proc/${pid}/cwd`))) return true;
  } catch {
    // el proceso puede haber acabado
  }
  try {
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      try {
        if (hits(readlinkSync(`/proc/${pid}/fd/${fd}`))) return true;
      } catch {
        // descriptor cerrado
      }
    }
  } catch {
    // sin permiso o sin /fd
  }
  try {
    const environ = readFileSync(`/proc/${pid}/environ`, "utf8");
    if (environ.split("\0").some((entry) => entry.includes(resolved))) return true;
  } catch {
    // sin permiso para el entorno
  }
  return false;
}

function cmdOf(pid) {
  try {
    return readFileSync(`/proc/${pid}/comm`, "utf8").trim().slice(0, 40);
  } catch {
    return "?";
  }
}

function lsofUsers(resolved) {
  const result = spawnSync("lsof", ["-nP", "-t", "+D", resolved], {
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.error && result.error.code === "ENOENT") {
    return [];
  }
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const pids = [...new Set(text.split(/\s+/).map((item) => item.trim()).filter((item) => /^\d+$/.test(item) && item !== String(process.pid)))];
  return pids.map((pid) => ({ pid, cmd: cmdOf(pid) }));
}

export function assertPgliteFree(dir) {
  const users = findPgliteUsers(dir);
  if (users.length === 0) return;
  const list = users.slice(0, 8).map((row) => `${row.cmd} (pid ${row.pid})`).join(", ");
  throw new Error(
    `pglite está en uso (${list}). Para el servidor con Ctrl+C (SIGTERM, no kill -9) y vuelve a ejecutarlo.`,
  );
}

export async function openPglite(dir) {
  const require = createRequire(path.join(ROOT, "package.json"));
  const { PGlite } = require("@electric-sql/pglite");
  const pg = new PGlite(dir);
  await pg.waitReady;
  return pg;
}

/** Tablas y columnas reales de esta base que apuntan a una creadora. No se inventan nombres. */
export async function creatorColumns(pg) {
  const rows = await pg.query(
    `select c.table_name, c.column_name, c.data_type
       from information_schema.columns c
       join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
        and (c.column_name in ('creator_id', 'creator_ids'))
      order by c.table_name, c.column_name`,
  );
  return rows.rows.map((row) => ({
    table: row.table_name,
    column: row.column_name,
    type: row.data_type,
  }));
}

export async function loadAccounts(pg) {
  const check = await pg.query(
    `select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'of_session_account'`,
  );
  if (check.rows.length === 0) {
    throw new Error("No está la tabla of_session_account. ¿Es este el data/pglite de Fanlink?");
  }
  const result = await pg.query(
    `select id, creator_id, label, status, session_rejected, has_storage_state,
            connection_status, identity_handle, identity_name, identity_label
       from of_session_account
      order by created_at asc, id asc`,
  );
  return result.rows;
}

export async function loadWorkspace(pg) {
  const has = await pg.query(
    `select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'workspace_state'`,
  );
  if (has.rows.length === 0) return { state: null, version: 0 };
  const rows = await pg.query("select state, version from workspace_state where id = 1");
  const row = rows.rows[0];
  if (!row) return { state: null, version: 0 };
  const state = typeof row.state === "string" ? JSON.parse(row.state) : row.state;
  return { state, version: Number(row.version ?? 0) };
}

export async function grantCounts(pg, creatorIds) {
  const map = new Map(creatorIds.map((id) => [id, 0]));
  if (creatorIds.length === 0) return map;
  const has = await pg.query(
    `select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'creator_grant'`,
  );
  if (has.rows.length === 0) return map;
  const rows = await pg.query(
    "select creator_id, count(*)::int as n from creator_grant where creator_id = any($1::text[]) group by creator_id",
    [creatorIds],
  );
  for (const row of rows.rows) map.set(row.creator_id, Number(row.n));
  return map;
}

export function describeRow(account, dataDir, workspace, grants) {
  const creatorId = account.creator_id ?? null;
  const record = Array.isArray(workspace?.creators)
    ? workspace.creators.find((item) => item && item.id === creatorId)
    : null;
  const handle = firstText(account.identity_handle, record?.handle) || "—";
  const name = firstText(record?.name, account.identity_name, account.identity_label, account.label) || creatorId || "—";
  const tag = typeof record?.tag === "string" && record.tag.trim() ? record.tag.trim() : null;
  const kind = sessionKind(account, dataDir);
  const assigned = grants.get(creatorId) ?? 0;
  return {
    accountId: account.id,
    creatorId,
    handle: handle.replace(/^@+/, ""),
    name,
    tag,
    visible: tag ? `${name} · ${tag}` : name,
    session: kind,
    grants: assigned,
    inCrm: Boolean(record),
    delete: kind === "sin sesión",
  };
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export function formatList(rows, options = {}) {
  const lines = [];
  const porCuenta = Boolean(options.porCuenta);
  lines.push("Cuentas de OnlyFans en Fanlink (sesión = hay fichero o has_storage_state).");
  lines.push("id cuenta                         creadora   handle              nombre                          sesión         asignaciones");
  for (const row of rows) {
    const mark = row.delete ? "  ← se borraría" : "";
    const grants = row.grants > 0 ? `sí (${row.grants})` : "no";
    lines.push(
      `${pad(row.accountId, 34)} ${pad(row.creatorId ?? "—", 10)} ${pad("@" + (row.handle === "—" ? "—" : row.handle), 19)} ${pad(row.visible, 31)} ${pad(row.session, 14)} ${grants}${mark}`,
    );
  }
  const doomed = rows.filter((row) => row.delete);
  lines.push("");
  if (doomed.length === 0) {
    lines.push(porCuenta
      ? "Ninguna de las cuentas indicadas con --cuenta está en la base. No hay nada que borrar."
      : "Ninguna cuenta está sin sesión guardada. No hay nada que borrar.");
  } else if (porCuenta) {
    lines.push(`Con --borrar se eliminarían ${doomed.length} cuenta(s) indicada(s) con --cuenta, aunque tengan sesión:`);
    for (const row of doomed) {
      lines.push(`  - ${row.accountId}  creadora=${row.creatorId ?? "—"}  ${row.visible}  @${row.handle}  sesión=${row.session}`);
    }
    lines.push("No se tocan las demás cuentas.");
  } else {
    lines.push(`Con --borrar se eliminarían ${doomed.length} cuenta(s) sin sesión guardada:`);
    for (const row of doomed) {
      lines.push(`  - ${row.accountId}  creadora=${row.creatorId ?? "—"}  ${row.visible}  @${row.handle}`);
    }
    lines.push("No se tocan las que tienen sesión guardada (aunque esté caducada o rechazada, o no estén en la allowlist).");
  }
  return lines.join("\n");
}

function pad(value, width) {
  const text = String(value ?? "");
  return text.length >= width ? `${text.slice(0, width - 1)}…` : text.padEnd(width);
}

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

function pointsAt(item, drop) {
  if (!item || typeof item !== "object") return false;
  const id = item.creatorId ?? item.creator_id;
  return typeof id === "string" && drop.has(id);
}

export async function deleteAccounts(pg, { accounts, creatorIds, columns }) {
  const accountIds = accounts.map((row) => row.id);
  for (const col of columns) {
    if (col.table === "of_session_account") continue;
    if (col.column === "creator_ids") {
      await pg.query(
        `update "${col.table}"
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
    await pg.query(`delete from "${col.table}" where creator_id = any($1::text[])`, [creatorIds]);
  }
  await pg.query("delete from of_session_account where id = any($1::text[])", [accountIds]);
}

export function removeFromAccountsFile(filePath, accountIds) {
  if (!existsSync(filePath)) return { removed: 0, kept: 0 };
  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw);
  if (parsed.version !== 1 || !Array.isArray(parsed.accounts)) {
    throw new Error("accounts.json no es válido");
  }
  const drop = new Set(accountIds);
  const kept = parsed.accounts.filter((item) => item && !drop.has(item.id));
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

export function removeAccountFiles(dataDir, accountIds) {
  const removed = [];
  for (const id of accountIds) {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) continue;
    for (const rel of [
      path.join("profiles", id),
      path.join("sessions", `${id}.json`),
      path.join("proxies", `${id}.bin`),
      path.join("live-ready", id),
    ]) {
      const target = path.join(dataDir, rel);
      if (!existsSync(target)) continue;
      rmSync(target, { recursive: true, force: true });
      removed.push(rel);
    }
  }
  return removed;
}

export function normalizeCuenta(value) {
  const text = String(value ?? "").trim().replace(/^@+/, "");
  if (!text) throw new Error("Falta el handle o el id después de --cuenta.");
  if (text.length > 200) throw new Error("El valor de --cuenta es demasiado largo.");
  return text;
}

export function keysOfAccount(account, row) {
  const keys = new Set();
  const add = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim().replace(/^@+/, "");
    if (!trimmed) return;
    keys.add(trimmed);
    keys.add(trimmed.toLowerCase());
  };
  add(account?.id);
  add(account?.creator_id);
  add(account?.identity_handle);
  add(row?.accountId);
  add(row?.creatorId);
  add(row?.handle);
  return keys;
}

export function resolveCuentas(accounts, rows, selectors) {
  const doomed = [];
  const seen = new Set();
  for (const raw of selectors) {
    const selector = normalizeCuenta(raw);
    const matches = [];
    for (let i = 0; i < accounts.length; i += 1) {
      const keys = keysOfAccount(accounts[i], rows[i]);
      if (keys.has(selector) || keys.has(selector.toLowerCase())) matches.push(rows[i]);
    }
    if (matches.length === 0) {
      throw new Error(`No hay ninguna cuenta que coincida con --cuenta ${selector}.`);
    }
    if (matches.length > 1) {
      const ids = matches.map((row) => row.accountId).join(", ");
      throw new Error(`Varias cuentas coinciden con --cuenta ${selector}. Usa el id de la cuenta: ${ids}.`);
    }
    const row = matches[0];
    if (!seen.has(row.accountId)) {
      seen.add(row.accountId);
      doomed.push(row);
    }
  }
  return doomed;
}

export function parseArgs(argv) {
  let borrar = false;
  const cuentas = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--borrar") borrar = true;
    else if (arg === "--help" || arg === "-h") return { help: true, borrar: false, cuentas: [] };
    else if (arg === "--cuenta") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) throw new Error("Falta el handle o el id después de --cuenta.");
      cuentas.push(normalizeCuenta(value));
      i += 1;
    } else if (arg.startsWith("--cuenta=")) {
      cuentas.push(normalizeCuenta(arg.slice("--cuenta=".length)));
    } else throw new Error(`Argumento no reconocido: ${arg}`);
  }
  return { borrar, cuentas };
}

export async function run(options) {
  const { dataDir, pgliteDir } = options.paths ?? dataPaths(options.env, options.cwd);
  const log = options.log ?? ((text) => console.log(text));
  if (!existsSync(pgliteDir)) {
    throw new Error(`No existe ${pgliteDir}. Ejecuta el script desde la carpeta del proyecto, con el servidor parado.`);
  }
  assertPgliteFree(pgliteDir);

  const listed = await withPglite(pgliteDir, async (pg) => {
    const [accounts, workspace, columns] = await Promise.all([
      loadAccounts(pg),
      loadWorkspace(pg),
      creatorColumns(pg),
    ]);
    const grants = await grantCounts(pg, accounts.map((row) => row.creator_id).filter(Boolean));
    const rows = accounts.map((account) => describeRow(account, dataDir, workspace.state, grants));
    return { accounts, rows, columns };
  });
  const selectors = (options.cuentas ?? []).map((value) => normalizeCuenta(value));
  const porCuenta = selectors.length > 0;
  const doomed = porCuenta
    ? resolveCuentas(listed.accounts, listed.rows, selectors)
    : listed.rows.filter((row) => row.delete);
  if (porCuenta) {
    const ids = new Set(doomed.map((row) => row.accountId));
    for (const row of listed.rows) row.delete = ids.has(row.accountId);
  }
  log(formatList(listed.rows, { porCuenta }));
  if (!options.borrar) {
    log("Modo lista: no se ha escrito nada. Si cuadra, para el servidor y ejecuta lo mismo con --borrar.");
    return { ok: true, borrar: false, rows: listed.rows, deleted: [], porCuenta };
  }
  if (doomed.length === 0) {
    return { ok: true, borrar: true, rows: listed.rows, deleted: [], porCuenta };
  }

  // Copia con pglite cerrado, para no copiar una base a medio escribir.
  const backupDir = uniqueBackupDir(path.join(dataDir, backupName(options.now ?? new Date())));
  log(`Copia de seguridad: ${backupDir}`);
  mkdirSync(path.dirname(backupDir), { recursive: true });
  cpSync(pgliteDir, backupDir, { recursive: true, errorOnExist: true, force: false });

  const creatorIds = [...new Set(doomed.map((row) => row.creatorId).filter(Boolean))];
  const accountIds = doomed.map((row) => row.accountId);
  await withPglite(pgliteDir, async (pg) => {
    await pg.transaction(async (tx) => {
      const current = await loadWorkspace(tx);
      await deleteAccounts(tx, { accounts: doomed.map((row) => ({ id: row.accountId })), creatorIds, columns: listed.columns });
      if (current.state) {
        const next = scrubWorkspace(current.state, creatorIds);
        await tx.query(
          "update workspace_state set state = $1::jsonb, version = coalesce(version, 0) + 1 where id = 1",
          [JSON.stringify(next)],
        );
      }
    });
  });

  const accountsFile = path.join(dataDir, "accounts.json");
  if (existsSync(accountsFile)) {
    const result = removeFromAccountsFile(accountsFile, accountIds);
    log(`accounts.json: quitadas ${result.removed}, quedan ${result.kept}.`);
  }
  const files = removeAccountFiles(dataDir, accountIds);
  if (files.length > 0) log(`Archivos auxiliares quitados: ${files.join(", ")}`);
  log(`Borradas ${doomed.length} cuenta(s)${porCuenta ? " indicada(s) con --cuenta" : " sin sesión guardada"}.`);
  return { ok: true, borrar: true, rows: listed.rows, deleted: doomed, backupDir, porCuenta };
}


async function withPglite(dir, fn) {
  const pg = await openPglite(dir);
  try {
    return await fn(pg);
  } finally {
    await pg.close();
  }
}

function uniqueBackupDir(base) {
  if (!existsSync(base)) return base;
  for (let i = 2; i < 20; i += 1) {
    const candidate = `${base}-${i}`;
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error(`Ya existe una copia ${base}.`);
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
    return;
  }
  if (args.help) {
    console.log(`Uso:
  node scripts/limpiar-creadoras-sin-sesion.mjs
  node scripts/limpiar-creadoras-sin-sesion.mjs --borrar
  node scripts/limpiar-creadoras-sin-sesion.mjs --cuenta 9ikis52
  node scripts/limpiar-creadoras-sin-sesion.mjs --cuenta 9ikis52 --borrar

Sin --borrar solo lista. --borrar copia pglite y borra, en una transacción, las cuentas sin sesión.
--cuenta <handle|id> se puede repetir y limita el borrado a esas cuentas, aunque tengan sesión.

El servidor tiene que estar parado. No se imprimen cookies ni tokens.`);
    return;
  }
  try {
    await run({ borrar: args.borrar, cuentas: args.cuentas, cwd: process.cwd(), env: process.env });
  } catch (error) {
    console.error(scrubText(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
