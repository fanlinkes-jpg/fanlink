import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, utimesSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  accountBackupDirName,
  afterDropCommitRows,
  backupCreatorAccount,
  confirmCreatorName,
  creatorNameFromState,
  DELETE_TX_FAILED_RESTORED,
  DELETE_TX_FAILED_UNRESTORED,
  deleteCreatorRows,
  madridStamp,
  pgConnectionForDump,
  pruneAccountBackups,
  setCreatorStatusInWorkspace,
} from "../store/account-lifecycle.ts";
import { AccountStore } from "../store/account-store.ts";
import { pausedCreatorIdsFromState, removeAccountFiles } from "../store/account-cleanup.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(path.join(root, "package.json"));
const { PGlite } = require("@electric-sql/pglite") as { PGlite: new (dir: string) => {
  waitReady: Promise<void>;
  query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  exec: (text: string) => Promise<unknown>;
  close: () => Promise<void>;
  transaction: <T>(fn: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }) => Promise<T>) => Promise<T>;
} };

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-lifecycle-"));
  const dataDir = path.join(dir, "data");
  const pgliteDir = path.join(dataDir, "pglite");
  await mkdir(pgliteDir, { recursive: true });
  const pg = new PGlite(pgliteDir);
  await pg.waitReady;
  const files = (await readdir(path.join(root, "migrations"))).filter((name) => name.endsWith(".sql")).sort();
  await pg.exec("create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())");
  for (const name of files) {
    await pg.exec(await readFile(path.join(root, "migrations", name), "utf8"));
  }
  return { dir, dataDir, pgliteDir, pg };
}

test("confirmCreatorName exige el nombre recortado, sin inventar coincidencias", () => {
  assert.equal(confirmCreatorName("Jose", "Jose"), true);
  assert.equal(confirmCreatorName("Jose", " Jose "), true);
  assert.equal(confirmCreatorName("Jose", "jose"), false);
  assert.equal(confirmCreatorName("Jose", ""), false);
  assert.equal(confirmCreatorName("", "Jose"), false);
});

test("pausedCreatorIdsFromState solo marca status pausa", () => {
  const ids = pausedCreatorIdsFromState({
    creators: [
      { id: "c-a", status: "activa" },
      { id: "c-p", status: "pausa" },
      { id: "c-x" },
    ],
  });
  assert.deepEqual([...ids], ["c-p"]);
  assert.equal(pausedCreatorIdsFromState(null).size, 0);
});

test("madridStamp usa Europe/Madrid", () => {
  assert.equal(madridStamp(new Date("2026-06-15T12:00:00Z")), "20260615-140000");
  assert.match(accountBackupDirName("3zk7kbr", new Date("2026-06-15T12:00:00Z")), /^cuenta-3zk7kbr-20260615-140000$/);
});

test("setCreatorStatusInWorkspace, borrado en caliente, copia y chmod", async () => {
  const { dir, dataDir, pgliteDir, pg } = await setup();
  try {
    const creatorId = "c-alba";
    const accountId = "acct-alba-1";
    await pg.query(
      "insert into workspace_state (id, state, version, updated_by) values (1, $1::jsonb, 1, 'dueña')",
      [JSON.stringify({
        agency: "Fanlink",
        creators: [
          { id: creatorId, name: "Alba", handle: "@alba", status: "activa" },
          { id: "c-otra", name: "Otra", handle: "@otra", status: "activa" },
        ],
        fans: [{ id: "f1", creatorId }],
        messages: [],
      })],
    );
    await pg.query(
      `insert into of_session_account (id, creator_id, label, status, session_rejected, has_storage_state, connection_status)
       values ($1, $2, 'Alba', 'active', false, true, 'not_checked')`,
      [accountId, creatorId],
    );
    await pg.query(
      "insert into of_earning (creator_id, day, kind, amount_cents, currency, synced_at, origin) values ($1, '2026-12-01', 'tip', 100, 'USD', now(), 'onlyfans')",
      [creatorId],
    );
    await pg.query("insert into creator_grant (user_id, creator_id) values ('u-1', $1)", [creatorId]);

    const paused = await setCreatorStatusInWorkspace(pg, { creatorId, status: "pausa", userId: "dueña" });
    assert.equal(paused.name, "Alba");
    assert.equal(creatorNameFromState(paused.state, creatorId), "Alba");
    const again = await pg.query("select state from workspace_state where id = 1");
    const state = again.rows[0]?.state as { creators: Array<{ id: string; status: string }> };
    assert.equal(state.creators.find((item) => item.id === creatorId)?.status, "pausa");
    assert.equal(state.creators.find((item) => item.id === "c-otra")?.status, "activa");

    await mkdir(path.join(dataDir, "sessions"), { recursive: true });
    await mkdir(path.join(dataDir, "profiles", accountId), { recursive: true });
    await writeFile(path.join(dataDir, "sessions", `${accountId}.json`), "{}\n");
    await writeFile(path.join(dataDir, "profiles", accountId, "Preferences"), "x\n");
    const store = new AccountStore(path.join(dataDir, "accounts.json"));
    await store.init();
    await store.adopt({
      id: accountId,
      creatorId,
      label: "Alba",
      status: "active",
      loginInProgress: false,
      sessionRejected: false,
      hasStorageState: true,
      connection: "live",
      identityState: "verified",
      identityLabel: "Alba",
      identityHandle: "@alba",
      identityName: "Alba",
      identityUserId: "1",
      identityCheckedAt: null,
      identityReason: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      lastCheckedAt: null,
      lastError: null,
    });

    const backup = await backupCreatorAccount({
      dataDir,
      kind: "pglite",
      pgliteDir,
      creatorId,
      accountIds: [accountId],
      query: pg,
      now: new Date("2026-12-01T16:00:00Z"),
    });
    assert.equal(statSync(path.join(dataDir, "backups")).mode & 0o777, 0o700);
    assert.equal(statSync(backup.dir).mode & 0o777, 0o700);
    assert.equal(statSync(backup.logicalFile).mode & 0o777, 0o600);
    assert.ok(backup.archiveFile && existsSync(backup.archiveFile));
    assert.equal(statSync(backup.archiveFile).mode & 0o777, 0o600);
    assert.ok(backup.dbCopy && existsSync(backup.dbCopy));
    const dumped = JSON.parse(readFileSync(backup.logicalFile, "utf8")) as { tables: { of_earning: unknown[] } };
    assert.equal(dumped.tables.of_earning.length, 1);

    await pg.transaction(async (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => {
      await deleteCreatorRows(tx, { creatorId, accountIds: [accountId], userId: "dueña" });
    });
    const earnings = await pg.query("select 1 from of_earning where creator_id = $1", [creatorId]);
    assert.equal(earnings.rows.length, 1);
    const archived = await pg.query("select name, deleted_at from of_deleted_creator where creator_id = $1", [creatorId]);
    assert.equal(archived.rows.length, 1);
    assert.equal(archived.rows[0].name, "Alba");
    assert.ok(archived.rows[0].deleted_at);
    const accounts = await pg.query("select 1 from of_session_account where id = $1", [accountId]);
    assert.equal(accounts.rows.length, 0);
    const grants = await pg.query("select 1 from creator_grant where creator_id = $1", [creatorId]);
    assert.equal(grants.rows.length, 0);
    const kept = await pg.query("select state from workspace_state where id = 1");
    const next = kept.rows[0]?.state as { creators: Array<{ id: string }>; fans: unknown[] };
    assert.equal(next.creators.some((item) => item.id === creatorId), false);
    assert.equal(next.creators.some((item) => item.id === "c-otra"), true);
    assert.equal(next.fans.length, 0);

    assert.equal(await store.delete(accountId), true);
    assert.equal((await store.list()).length, 0);
    const files = removeAccountFiles(dataDir, [accountId]);
    assert.ok(files.includes(path.join("sessions", `${accountId}.json`)));
    assert.equal(existsSync(path.join(dataDir, "sessions", `${accountId}.json`)), false);
    assert.equal(existsSync(path.join(dataDir, "profiles", accountId)), false);
    // la copia sigue
    assert.ok(existsSync(backup.logicalFile));
    assert.ok(backup.archiveFile && existsSync(backup.archiveFile));
  } finally {
    await pg.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("runPgDump no deja la URL en el error; el mock escribe el dump", async () => {
  const { dir, dataDir, pg } = await setup();
  try {
    await pg.query(
      "insert into workspace_state (id, state, version, updated_by) values (1, $1::jsonb, 1, 'dueña')",
      [JSON.stringify({ creators: [{ id: "c-a", name: "Alba", status: "activa" }] })],
    );
    const secret = "postgres://user:secret-pass@127.0.0.1:5432/fanlink";
    await backupCreatorAccount({
      dataDir,
      kind: "postgres",
      databaseUrl: secret,
      creatorId: "c-a",
      accountIds: [],
      query: pg,
      spawn: (cmd, args, options) => {
        assert.equal(cmd, "pg_dump");
        const list = (args as string[]) ?? [];
        assert.equal(list.includes(secret), false);
        assert.equal(list.some((item) => String(item).includes("secret-pass")), false);
        assert.equal((options as { env?: NodeJS.ProcessEnv })?.env?.PGPASSWORD, "secret-pass");
        assert.equal((options as { env?: NodeJS.ProcessEnv })?.env?.DATABASE_URL, undefined);
        const dest = list[list.indexOf("-f") + 1];
        writeFileSync(dest, "DUMP");
        chmodSync(dest, 0o600);
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    const backups = await readdir(path.join(dataDir, "backups"));
    const found = backups.flatMap((name) => {
      const file = path.join(dataDir, "backups", name, "fanlink.dump");
      return existsSync(file) ? [file] : [];
    });
    assert.equal(found.length, 1);
    assert.equal(statSync(found[0]).mode & 0o777, 0o600);

    await assert.rejects(
      () => backupCreatorAccount({
        dataDir,
        kind: "postgres",
        databaseUrl: secret,
        creatorId: "c-a",
        accountIds: [],
        query: pg,
        now: new Date("2026-12-01T16:01:00Z"),
        spawn: () => ({
          status: 1,
          stdout: "",
          stderr: `failed ${secret}`,
        }),
      }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.equal(message.includes("secret-pass"), false);
        assert.equal(message.includes(secret), false);
        assert.match(message, /pg_dump/);
        return true;
      },
    );
  } finally {
    await pg.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkpoint se llama antes de copiar pglite", async () => {
  const { dir, dataDir, pgliteDir, pg } = await setup();
  try {
    await pg.query(
      "insert into workspace_state (id, state, version, updated_by) values (1, $1::jsonb, 1, 'dueña')",
      [JSON.stringify({ creators: [{ id: "c-a", name: "Alba", status: "activa" }] })],
    );
    const order: string[] = [];
    await backupCreatorAccount({
      dataDir,
      kind: "pglite",
      pgliteDir,
      creatorId: "c-a",
      accountIds: [],
      query: pg,
      checkpoint: async () => { order.push("checkpoint"); },
    });
    order.push("after");
    assert.deepEqual(order[0], "checkpoint");
    assert.ok(existsSync(path.join(dataDir, "backups")));
  } finally {
    await pg.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("pgConnectionForDump no hace replaceAll si no hay contraseña", () => {
  const { dbname, env, redact } = pgConnectionForDump("postgres://user@127.0.0.1:5432/fanlink");
  assert.equal(env.PGPASSWORD, undefined);
  assert.match(dbname, /127\.0\.0\.1:5432\/fanlink/);
  const messy = redact("abcdefgh");
  assert.equal(messy, "abcdefgh");
  assert.equal(messy.includes("[omitido]"), false);
  assert.equal(redact("falló postgres://user@127.0.0.1:5432/fanlink").includes("postgres://"), false);
});

test("si la transacción de borrado falla, se devuelve la cuenta o se avisa", async () => {
  const dropped: string[] = [];
  const restored: string[] = [];
  const account = { id: "acc-1" };
  await assert.rejects(
    () => afterDropCommitRows({
      account,
      drop: async (id) => { dropped.push(id); },
      restore: async (item) => { restored.push(item.id); },
      commit: async () => { throw new Error("fallo sql"); },
    }),
    (error: unknown) => {
      assert.equal(error instanceof Error && error.message, DELETE_TX_FAILED_RESTORED);
      return true;
    },
  );
  assert.deepEqual(dropped, ["acc-1"]);
  assert.deepEqual(restored, ["acc-1"]);

  dropped.length = 0;
  restored.length = 0;
  await assert.rejects(
    () => afterDropCommitRows({
      account,
      drop: async (id) => { dropped.push(id); },
      restore: async () => { throw new Error("no se pudo adoptar"); },
      commit: async () => { throw new Error("fallo sql"); },
    }),
    (error: unknown) => {
      assert.equal(error instanceof Error && error.message, DELETE_TX_FAILED_UNRESTORED);
      return true;
    },
  );
  assert.deepEqual(dropped, ["acc-1"]);
  assert.deepEqual(restored, []);
});

test("pruneAccountBackups no borra carpetas que no empiezan por cuenta-", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "fanlink-prune-ajenas-"));
  try {
    const backups = path.join(root, "backups");
    mkdirSync(backups);
    const oldCuenta = path.join(backups, "cuenta-old-20260101-000000");
    const newCuenta = path.join(backups, "cuenta-new-20261201-120000");
    const ajenas = path.join(backups, "otros-20200101-000000");
    const diaria = path.join(backups, "daily-host");
    mkdirSync(oldCuenta);
    mkdirSync(newCuenta);
    mkdirSync(ajenas);
    mkdirSync(diaria);
    writeFileSync(path.join(oldCuenta, "db.json"), "{}\n");
    writeFileSync(path.join(newCuenta, "db.json"), "{}\n");
    writeFileSync(path.join(ajenas, "keep.txt"), "ok\n");
    writeFileSync(path.join(diaria, "keep.txt"), "ok\n");
    utimesSync(oldCuenta, new Date("2026-01-02"), new Date("2026-01-02"));
    utimesSync(newCuenta, new Date("2026-12-01"), new Date("2026-12-01"));
    utimesSync(ajenas, new Date("2026-01-02"), new Date("2026-01-02"));
    utimesSync(diaria, new Date("2026-01-02"), new Date("2026-01-02"));
    const removed = pruneAccountBackups(backups, new Date("2026-12-01T12:00:00Z"), { keepDays: 30, keepCount: 1 });
    assert.equal(removed.includes("cuenta-old-20260101-000000"), true);
    assert.equal(existsSync(oldCuenta), false);
    assert.equal(existsSync(newCuenta), true);
    assert.equal(existsSync(ajenas), true);
    assert.equal(existsSync(diaria), true);
    assert.equal(removed.includes("otros-20200101-000000"), false);
    assert.equal(removed.includes("daily-host"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
