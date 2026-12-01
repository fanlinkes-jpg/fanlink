import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  accountFileRels,
  asQuery,
  creatorColumns,
  deleteAccounts,
  pausedCreatorIdsFromState,
  readWorkspaceState,
  recordDeletedCreators,
  scrubWorkspace,
} from "./account-cleanup.mjs";

export type CreatorColumn = { table: string; column: string; type?: string };

export type SpawnFn = (
  command: string,
  args?: readonly string[],
  options?: SpawnSyncOptions,
) => { status: number | null; error?: Error | NodeJS.ErrnoException; stdout?: string | Buffer; stderr?: string | Buffer };

export type SqlQueryFn = (text: string, params?: unknown[]) => Promise<unknown>;

export function madridStamp(now = new Date()): string {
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
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}${get("month")}${get("day")}-${get("hour")}${get("minute")}${get("second")}`;
}

export function safeBackupSegment(value: string): string {
  const text = value.trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return text || "cuenta";
}

export function accountBackupDirName(creatorId: string, now = new Date()): string {
  return `cuenta-${safeBackupSegment(creatorId)}-${madridStamp(now)}`;
}

export function uniqueDir(base: string): string {
  if (!existsSync(base)) return base;
  for (let i = 2; i < 20; i += 1) {
    const candidate = `${base}-${i}`;
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error(`Ya existe una copia ${base}.`);
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function writePrivateFile(filePath: string, body: string | Uint8Array): void {
  writeFileSync(filePath, body, { mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // el modo ya quedó en el write
  }
}

export function confirmCreatorName(actual: string, typed: string): boolean {
  return actual.trim() === typed.trim() && actual.trim().length > 0;
}

export async function dumpCreatorRows(
  pgOrQuery: SqlQueryFn | { query: SqlQueryFn },
  input: { creatorId: string; accountIds: readonly string[] },
): Promise<{
  workspace: { state: unknown; version: number };
  columns: CreatorColumn[];
  tables: Record<string, Record<string, unknown>[]>;
  ofSessionAccounts: Record<string, unknown>[];
}> {
  const query = asQuery(pgOrQuery);
  const workspace = await readWorkspaceState(pgOrQuery);
  const columns = await creatorColumns(pgOrQuery);
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const col of columns) {
    if (col.table === "of_session_account") continue;
    if (col.column === "creator_ids") {
      tables[col.table] = await query(
        `select * from "${col.table}" where creator_ids is not null and exists (
           select 1 from jsonb_array_elements_text(coalesce(creator_ids, '[]'::jsonb)) as t(value)
            where value = any($1::text[])
         )`,
        [[input.creatorId]],
      );
      continue;
    }
    tables[col.table] = await query(`select * from "${col.table}" where creator_id = $1`, [input.creatorId]);
  }
  const ofSessionAccounts = input.accountIds.length
    ? await query("select * from of_session_account where id = any($1::text[])", [[...input.accountIds]])
    : await query("select * from of_session_account where creator_id = $1", [input.creatorId]);
  return { workspace, columns, tables, ofSessionAccounts };
}

export function tarAccountFiles(
  dataDir: string,
  accountIds: readonly string[],
  destFile: string,
  spawn: SpawnFn = spawnSync,
): { file: string | null; entries: string[] } {
  const entries: string[] = [];
  for (const id of accountIds) {
    for (const rel of accountFileRels(id)) {
      if (existsSync(path.join(dataDir, rel))) entries.push(rel);
    }
  }
  if (entries.length === 0) return { file: null, entries };
  const result = spawn("tar", ["-czf", destFile, "-C", dataDir, ...entries], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.error || result.status !== 0) {
    const detail = (result.error?.message ?? result.stderr ?? "tar falló").toString().slice(0, 200);
    throw new Error(`No se pudo copiar los ficheros de la cuenta (${detail}).`);
  }
  chmodSync(destFile, 0o600);
  return { file: destFile, entries };
}

export function copyPgliteBackup(pgliteDir: string, destDir: string): void {
  if (!existsSync(pgliteDir)) {
    throw new Error("No está el directorio de pglite para la copia.");
  }
  cpSync(pgliteDir, destDir, { recursive: true, errorOnExist: true, force: false });
  chmodSync(destDir, 0o700);
}

/** La contraseña va en PGPASSWORD, nunca en los argumentos de pg_dump. */
export function pgConnectionForDump(databaseUrl: string): { dbname: string; env: NodeJS.ProcessEnv; redact: (text: string) => string } {
  const url = databaseUrl.trim();
  if (!url) throw new Error("Falta la URL de Postgres para la copia.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("La URL de Postgres no es válida.");
  }
  const password = decodeURIComponent(parsed.password);
  parsed.password = "";
  const dbname = parsed.toString();
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.DATABASE_URL;
  if (password) env.PGPASSWORD = password;
  const redact = (text: string) => {
    let out = text.replaceAll(url, "[omitido]");
    if (password) out = out.replaceAll(password, "[omitido]");
    return out.replace(/postgres(?:ql)?:\/\/\S+/gi, "[omitido]");
  };
  return { dbname, env, redact };
}

export function runPgDump(
  databaseUrl: string,
  destFile: string,
  spawn: SpawnFn = spawnSync,
): void {
  const url = databaseUrl.trim();
  if (!url) throw new Error("Falta la URL de Postgres para la copia.");
  const { dbname, env, redact } = pgConnectionForDump(url);
  const options: SpawnSyncOptions = { encoding: "utf8", timeout: 120_000, env };
  const result = spawn("pg_dump", ["--dbname", dbname, "-Fc", "-f", destFile], options);
  if (result.error || result.status !== 0) {
    const raw = `${result.error?.message ?? ""} ${result.stderr ?? ""} ${result.stdout ?? ""}`;
    const detail = redact(raw).slice(0, 200).trim();
    throw new Error(`No se pudo hacer pg_dump${detail ? ` (${detail})` : ""}.`);
  }
  chmodSync(destFile, 0o600);
}

/** Conserva las copias de borrado de menos de 30 días y, como máximo, las 30 más recientes. */
export const ACCOUNT_BACKUP_KEEP_DAYS = 30;
export const ACCOUNT_BACKUP_KEEP_COUNT = 30;

export function pruneAccountBackups(
  backupsRoot: string,
  now = new Date(),
  options: { keepDays?: number; keepCount?: number } = {},
): string[] {
  if (!existsSync(backupsRoot)) return [];
  const keepDays = options.keepDays ?? ACCOUNT_BACKUP_KEEP_DAYS;
  const keepCount = options.keepCount ?? ACCOUNT_BACKUP_KEEP_COUNT;
  const cutoff = now.getTime() - keepDays * 24 * 60 * 60 * 1000;
  const dirs = readdirSync(backupsRoot)
    .filter((name) => name.startsWith("cuenta-"))
    .map((name) => {
      const dir = path.join(backupsRoot, name);
      let mtime = 0;
      try {
        const st = statSync(dir);
        if (!st.isDirectory()) return null;
        mtime = st.mtimeMs;
      } catch {
        return null;
      }
      return { name, dir, mtime };
    })
    .filter((item): item is { name: string; dir: string; mtime: number } => item != null)
    .sort((a, b) => b.mtime - a.mtime);
  const removed: string[] = [];
  dirs.forEach((item, index) => {
    if (index < keepCount || item.mtime >= cutoff) return;
    rmSync(item.dir, { recursive: true, force: true });
    removed.push(item.name);
  });
  return removed;
}

export type AccountBackupKind = "pglite" | "postgres";

export async function backupCreatorAccount(input: {
  dataDir: string;
  kind: AccountBackupKind;
  pgliteDir?: string | null;
  databaseUrl?: string | null;
  creatorId: string;
  accountIds: readonly string[];
  query: SqlQueryFn | { query: SqlQueryFn };
  now?: Date;
  spawn?: SpawnFn;
  /** En pglite, un CHECKPOINT (o equivalente) antes de copiar el directorio. */
  checkpoint?: () => Promise<void>;
}): Promise<{ dir: string; logicalFile: string; archiveFile: string | null; dbCopy: string | null }> {
  const backupsRoot = path.join(input.dataDir, "backups");
  ensurePrivateDir(backupsRoot);
  const dir = uniqueDir(path.join(backupsRoot, accountBackupDirName(input.creatorId, input.now ?? new Date())));
  ensurePrivateDir(dir);
  const snapshot = await dumpCreatorRows(input.query, {
    creatorId: input.creatorId,
    accountIds: input.accountIds,
  });
  const logicalFile = path.join(dir, "db.json");
  writePrivateFile(
    logicalFile,
    `${JSON.stringify({ creatorId: input.creatorId, accountIds: input.accountIds, ...snapshot }, null, 2)}\n`,
  );
  let dbCopy: string | null = null;
  if (input.kind === "pglite") {
    const pgliteDir = input.pgliteDir?.trim();
    if (!pgliteDir) throw new Error("Falta el directorio de pglite para la copia.");
    if (input.checkpoint) await input.checkpoint();
    const dest = path.join(dir, "pglite");
    copyPgliteBackup(pgliteDir, dest);
    dbCopy = dest;
  } else {
    const dest = path.join(dir, "fanlink.dump");
    runPgDump(input.databaseUrl ?? "", dest, input.spawn ?? spawnSync);
    dbCopy = dest;
  }
  const archive = path.join(dir, "archivos.tar.gz");
  const packed = tarAccountFiles(input.dataDir, input.accountIds, archive, input.spawn ?? spawnSync);
  writePrivateFile(
    path.join(dir, "manifest.json"),
    `${JSON.stringify({
      creatorId: input.creatorId,
      accountIds: input.accountIds,
      kind: input.kind,
      files: packed.entries,
      dbCopy: dbCopy ? path.basename(dbCopy) : null,
    }, null, 2)}\n`,
  );
  pruneAccountBackups(backupsRoot, input.now ?? new Date());
  return { dir, logicalFile, archiveFile: packed.file, dbCopy };
}

export async function setCreatorStatusInWorkspace(
  pgOrQuery: SqlQueryFn | { query: SqlQueryFn },
  input: { creatorId: string; status: "activa" | "pausa"; userId: string },
): Promise<{ version: number; name: string; state: unknown }> {
  const query = asQuery(pgOrQuery);
  const current = await readWorkspaceState(pgOrQuery);
  if (!current.state || typeof current.state !== "object" || Array.isArray(current.state)) {
    throw new Error("No hay espacio de trabajo.");
  }
  const state = { ...(current.state as Record<string, unknown>) };
  const creators = Array.isArray(state.creators) ? [...state.creators] : [];
  const index = creators.findIndex((item) => item && typeof item === "object" && (item as { id?: string }).id === input.creatorId);
  if (index < 0) throw new Error("No está esa creadora.");
  const currentRow = creators[index] as { id: string; name?: unknown; status?: unknown };
  const name = typeof currentRow.name === "string" ? currentRow.name : "";
  creators[index] = { ...currentRow, status: input.status };
  state.creators = creators;
  const updated = await query(
    `update workspace_state
        set state = $1::jsonb, version = version + 1, updated_at = now(), updated_by = $2
      where id = 1 and version = $3
      returning version`,
    [JSON.stringify(state), input.userId, current.version],
  );
  if (!updated[0]) throw new Error("El espacio cambió a la vez. Vuelve a intentarlo.");
  return { version: Number(updated[0].version), name, state };
}

export async function scrubCreatorFromWorkspace(
  pgOrQuery: SqlQueryFn | { query: SqlQueryFn },
  input: { creatorIds: readonly string[]; userId: string },
): Promise<{ version: number; state: unknown } | null> {
  const query = asQuery(pgOrQuery);
  const current = await readWorkspaceState(pgOrQuery);
  if (!current.state) return null;
  const next = scrubWorkspace(current.state, input.creatorIds);
  const updated = await query(
    `update workspace_state
        set state = $1::jsonb, version = version + 1, updated_at = now(), updated_by = $2
      where id = 1 and version = $3
      returning version`,
    [JSON.stringify(next), input.userId, current.version],
  );
  if (!updated[0]) throw new Error("El espacio cambió a la vez. Vuelve a intentarlo.");
  return { version: Number(updated[0].version), state: next };
}

export async function deleteCreatorRows(
  pgOrQuery: SqlQueryFn | { query: SqlQueryFn },
  input: { creatorId: string; accountIds: readonly string[]; userId: string; name?: string | null },
): Promise<{ version: number | null }> {
  const current = await readWorkspaceState(pgOrQuery);
  const name = (input.name ?? creatorNameFromState(current.state, input.creatorId) ?? input.creatorId).trim() || input.creatorId;
  await recordDeletedCreators(pgOrQuery, [{ creatorId: input.creatorId, name }], { userId: input.userId });
  const columns = await creatorColumns(pgOrQuery);
  await deleteAccounts(pgOrQuery, {
    accounts: input.accountIds.map((id) => ({ id })),
    creatorIds: [input.creatorId],
    columns,
  });
  const workspace = await scrubCreatorFromWorkspace(pgOrQuery, {
    creatorIds: [input.creatorId],
    userId: input.userId,
  });
  return { version: workspace?.version ?? null };
}

export function creatorNameFromState(state: unknown, creatorId: string): string | null {
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  const creators = (state as { creators?: unknown }).creators;
  if (!Array.isArray(creators)) return null;
  const row = creators.find((item) => item && typeof item === "object" && (item as { id?: string }).id === creatorId) as
    | { name?: unknown }
    | undefined;
  return typeof row?.name === "string" && row.name.trim() ? row.name : null;
}

export { pausedCreatorIdsFromState, recordDeletedCreators };

/** Tras quitar la cuenta del almacén, si el borrado SQL falla se devuelve o se avisa. */
export const DELETE_TX_FAILED_RESTORED =
  "No se pudo borrar la creadora. La sesión se ha recuperado; la creadora sigue desactivada. Puedes intentarlo de nuevo.";
export const DELETE_TX_FAILED_UNRESTORED =
  "No se pudo borrar la creadora. La sesión se quitó y no se pudo devolver al almacén. Reconecta la cuenta; los ficheros y la copia en data/backups siguen ahí.";

export async function afterDropCommitRows<T extends { id: string }>(input: {
  account: T | null;
  drop: (accountId: string) => Promise<unknown>;
  restore: (account: T) => Promise<unknown>;
  commit: () => Promise<unknown>;
}): Promise<void> {
  const snapshot = input.account;
  if (snapshot) await input.drop(snapshot.id);
  try {
    await input.commit();
  } catch (error) {
    if (snapshot) {
      try {
        await input.restore(snapshot);
      } catch {
        throw new Error(DELETE_TX_FAILED_UNRESTORED);
      }
      throw new Error(DELETE_TX_FAILED_RESTORED);
    }
    throw error;
  }
}
