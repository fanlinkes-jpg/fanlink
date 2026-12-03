import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createRequire } from "node:module";
import {
  backupName,
  describeRow,
  findPgliteUsers,
  formatList,
  grantCounts,
  hasSavedSession,
  loadAccounts,
  openPglite,
  removeFromAccountsFile,
  run,
  scrubText,
  scrubWorkspace,
  parseArgs,
  resolveCuentas,
  sessionKind,
  wouldDelete,
} from "./limpiar-creadoras-sin-sesion.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));
const { PGlite } = require("@electric-sql/pglite");

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-limpieza-"));
  const dataDir = path.join(dir, "data");
  const pgliteDir = path.join(dataDir, "pglite");
  await mkdir(pgliteDir, { recursive: true });
  await mkdir(path.join(dataDir, "sessions"), { recursive: true });
  const pg = new PGlite(pgliteDir);
  await pg.waitReady;
  const files = (await readdir(path.join(root, "migrations"))).filter((name) => name.endsWith(".sql")).sort();
  await pg.exec("create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())");
  for (const name of files) {
    await pg.exec(await readFile(path.join(root, "migrations", name), "utf8"));
  }
  return { dir, dataDir, pgliteDir, pg };
}

async function seed(pg, dataDir) {
  const now = "2026-11-28T18:00:00Z";
  // Jose: sesión guardada, asignada, tag general.
  await insertAccount(pg, {
    id: "7816f9e7-jose",
    creatorId: "3zk7kbr",
    label: "Jose",
    status: "active",
    hasStorageState: true,
    handle: "joseof",
    name: "Jose",
  });
  await writeFile(path.join(dataDir, "sessions", "7816f9e7-jose.json"), "{}\n");
  // Baby Rabbit asignada (u1fpdnp): sesión guardada.
  await insertAccount(pg, {
    id: "0f6a9e4f-rabbit",
    creatorId: "u1fpdnp",
    label: "Baby Rabbit",
    status: "active",
    hasStorageState: true,
    handle: "babyrabbit",
    name: "Baby Rabbit",
  });
  await writeFile(path.join(dataDir, "sessions", "0f6a9e4f-rabbit.json"), "{}\n");
  // vtdcoi5: otra Baby Rabbit, con sesión, sin asignar y sin tag. NO se borra.
  await insertAccount(pg, {
    id: "5338df3b-dup",
    creatorId: "vtdcoi5",
    label: "Baby Rabbit",
    status: "active",
    hasStorageState: true,
    handle: "babyrabbit2",
    name: "Baby Rabbit",
  });
  await writeFile(path.join(dataDir, "sessions", "5338df3b-dup.json"), "{}\n");
  // Jose Vicente: sesión rechazada. NO se borra.
  await insertAccount(pg, {
    id: "aaaa1111-vicente",
    creatorId: "9ikis52",
    label: "Jose Vicente",
    status: "expired",
    hasStorageState: true,
    rejected: true,
    connection: "rejected",
    handle: "josevicente",
    name: "Jose Vicente",
  });
  await writeFile(path.join(dataDir, "sessions", "aaaa1111-vicente.json"), "{}\n");
  // Alexa Herrara: nunca se dio de alta a propósito; el id es neztlav, sin sesión. Sí se borra.
  await insertAccount(pg, {
    id: "bbbb2222-alexa",
    creatorId: "neztlav",
    label: "Alexa Herrara",
    status: "pending_login",
    hasStorageState: false,
    handle: null,
    name: null,
  });
  // Segunda cuenta sin sesión (h0jqunu), sin nombre de CRM. Sí se borra.
  await insertAccount(pg, {
    id: "cccc3333-huerfana",
    creatorId: "h0jqunu",
    label: "Cuenta huérfana",
    status: "pending_login",
    hasStorageState: false,
    handle: null,
    name: null,
  });

  await pg.query("insert into creator_grant (user_id, creator_id) values ('u-jose', '3zk7kbr'), ('u-allison', 'u1fpdnp')");
  await pg.query(
    `insert into of_earning (creator_id, day, kind, amount_cents, currency, synced_at, origin)
     values ('neztlav', '2026-11-01', 'total', 100, 'USD', $1, 'onlyfans'),
            ('3zk7kbr', '2026-11-01', 'total', 5000, 'USD', $1, 'onlyfans')`,
    [now],
  );
  await pg.query(
    `insert into of_chat_thread (creator_id, thread_key, fan_key, synced_at)
     values ('neztlav', 't1', 'f1', $1), ('3zk7kbr', 't2', 'f2', $1)`,
    [now],
  );
  await pg.query(
    `insert into of_notification (creator_id, notification_key, kind, amount_cents, occurred_at, synced_at)
     values ('neztlav', 'n1', 'tip', 100, $1, $1)`,
    [now],
  );
  await pg.query(
    `insert into of_sync_state (creator_id, origin, last_status) values ('neztlav', 'onlyfans', 'idle'), ('3zk7kbr', 'onlyfans', 'ok')`,
  );
  await pg.query(
    `insert into staff_invite (id, token_hash, name, email, level, creator_ids, created_by, expires_at)
     values ('inv1', 'hash-inv1', 'Ana', 'a@example.com', 'chatter', '["neztlav","3zk7kbr"]'::jsonb, 'dueña', now() + interval '1 day')`,
  );

  const state = {
    agency: "Fanlink",
    creators: [
      { id: "3zk7kbr", name: "Jose", tag: "general", handle: "@joseof" },
      { id: "u1fpdnp", name: "Baby Rabbit", tag: "general", handle: "@babyrabbit" },
      { id: "vtdcoi5", name: "Baby Rabbit", handle: "@babyrabbit2" },
      { id: "9ikis52", name: "Jose Vicente", tag: "general", handle: "@josevicente" },
      { id: "neztlav", name: "Alexa Herrara", handle: "@alexa" },
    ],
    fans: [{ id: "f1", creatorId: "neztlav", name: "Fan" }, { id: "f2", creatorId: "3zk7kbr", name: "Otro" }],
    campaigns: [],
    employees: [],
  };
  await pg.query(
    "insert into workspace_state (id, state, version, updated_by) values (1, $1::jsonb, 1, 'dueña')",
    [JSON.stringify(state)],
  );
  await mkdir(path.join(dataDir, "profiles", "aaaa1111-vicente"), { recursive: true });
  await writeFile(path.join(dataDir, "profiles", "aaaa1111-vicente", "prefs.json"), "{}\n");
  await mkdir(path.join(dataDir, "profiles", "7816f9e7-jose"), { recursive: true });
  await writeFile(path.join(dataDir, "profiles", "7816f9e7-jose", "prefs.json"), "{}\n");
  await writeFile(
    path.join(dataDir, "accounts.json"),
    `${JSON.stringify({
      version: 1,
      accounts: [
        { id: "7816f9e7-jose", creatorId: "3zk7kbr", label: "Jose", hasStorageState: true, status: "active" },
        { id: "0f6a9e4f-rabbit", creatorId: "u1fpdnp", label: "Baby Rabbit", hasStorageState: true, status: "active" },
        { id: "5338df3b-dup", creatorId: "vtdcoi5", label: "Baby Rabbit", hasStorageState: true, status: "active" },
        { id: "aaaa1111-vicente", creatorId: "9ikis52", label: "Jose Vicente", hasStorageState: true, status: "expired", sessionRejected: true },
        { id: "bbbb2222-alexa", creatorId: "neztlav", label: "Alexa Herrara", hasStorageState: false, status: "pending_login" },
        { id: "cccc3333-huerfana", creatorId: "h0jqunu", label: "Cuenta huérfana", hasStorageState: false, status: "pending_login" },
      ],
    }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

async function insertAccount(pg, row) {
  await pg.query(
    `insert into of_session_account (
       id, creator_id, label, status, session_rejected, has_storage_state, connection_status,
       identity_handle, identity_name
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      row.id,
      row.creatorId,
      row.label,
      row.status,
      row.rejected ?? false,
      row.hasStorageState,
      row.connection ?? "not_checked",
      row.handle,
      row.name,
    ],
  );
}

test("hasSavedSession: el fichero o el flag cuentan; una caducada no se borra", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-ses-"));
  const fileId = "acc-1";
  await mkdir(path.join(dir, "sessions"), { recursive: true });
  await writeFile(path.join(dir, "sessions", `${fileId}.json`), "{}\n");
  assert.equal(hasSavedSession({ id: fileId, has_storage_state: false }, dir), true);
  assert.equal(hasSavedSession({ id: "acc-2", has_storage_state: true }, dir), true);
  assert.equal(hasSavedSession({ id: "acc-3", has_storage_state: false }, dir), false);
  assert.equal(wouldDelete({ id: "acc-3", has_storage_state: false, status: "pending_login", session_rejected: false }, dir), true);
  assert.equal(
    sessionKind({ id: fileId, has_storage_state: true, status: "expired", session_rejected: true, connection_status: "rejected" }, dir),
    "rechazada",
  );
  assert.equal(wouldDelete({ id: fileId, has_storage_state: true, status: "expired", session_rejected: true, connection_status: "rejected" }, dir), false);
});

test("el nombre visible sale del CRM o, si no hay ficha, de la etiqueta de la cuenta (así aparece Alexa)", () => {
  const account = { id: "x", creator_id: "neztlav", label: "Alexa Herrara", identity_handle: null, identity_name: null, has_storage_state: false, status: "pending_login", session_rejected: false };
  const withCrm = describeRow(account, "/tmp", { creators: [{ id: "neztlav", name: "Alexa Herrara", handle: "@alexa" }] }, new Map());
  assert.equal(withCrm.name, "Alexa Herrara");
  assert.equal(withCrm.delete, true);
  const twoRabbits = [
    describeRow(
      { id: "a", creator_id: "u1fpdnp", label: "Baby Rabbit", identity_name: "Baby Rabbit", has_storage_state: true, status: "active", session_rejected: false },
      "/tmp",
      { creators: [{ id: "u1fpdnp", name: "Baby Rabbit", tag: "general" }, { id: "vtdcoi5", name: "Baby Rabbit" }] },
      new Map([["u1fpdnp", 1]]),
    ),
    describeRow(
      { id: "b", creator_id: "vtdcoi5", label: "Baby Rabbit", identity_name: "Baby Rabbit", has_storage_state: true, status: "active", session_rejected: false },
      "/tmp",
      { creators: [{ id: "u1fpdnp", name: "Baby Rabbit", tag: "general" }, { id: "vtdcoi5", name: "Baby Rabbit" }] },
      new Map([["u1fpdnp", 1]]),
    ),
  ];
  assert.equal(twoRabbits[0].visible, "Baby Rabbit · general");
  assert.equal(twoRabbits[1].visible, "Baby Rabbit");
  assert.equal(twoRabbits[1].grants, 0);
  assert.equal(twoRabbits[1].delete, false);
});

test("scrubText no deja cookies, sess, x-bc ni tokens", () => {
  const text = scrubText("error cookie=abc sess=zzz x-bc=1 sign=y token=secret Authorization: Bearer abc");
  assert.match(text, /omitido/);
  assert.doesNotMatch(text, /abc|zzz|Bearer|secret/i);
});

test("backupName usa la fecha de Europe/Madrid", () => {
  const name = backupName(new Date("2026-11-28T18:05:09Z"));
  assert.equal(name, "pglite.bak-limpieza-20261128-190509");
});

test("lista en seco y --borrar solo quita las que no tienen sesión, con dependencias y copia", async () => {
  const { dir, dataDir, pgliteDir, pg } = await setup();
  try {
    await seed(pg, dataDir);
    await pg.close();

    const lines = [];
    const listed = await run({
      borrar: false,
      paths: { dataDir, pgliteDir },
      log: (text) => lines.push(text),
    });
    const text = lines.join("\n");
    assert.match(text, /Alexa Herrara/);
    assert.match(text, /neztlav/);
    assert.match(text, /h0jqunu/);
    assert.match(text, /se borraría/);
    assert.match(text, /Jose Vicente/);
    assert.doesNotMatch(text, /cookie=|sess=|x-bc/i);
    const doomed = listed.rows.filter((row) => row.delete).map((row) => row.creatorId).sort();
    assert.deepEqual(doomed, ["h0jqunu", "neztlav"]);
    assert.equal(listed.rows.find((row) => row.creatorId === "vtdcoi5")?.delete, false);
    assert.equal(listed.rows.find((row) => row.creatorId === "9ikis52")?.delete, false);
    assert.equal(listed.rows.find((row) => row.creatorId === "vtdcoi5")?.visible, "Baby Rabbit");
    assert.equal(listed.rows.find((row) => row.creatorId === "u1fpdnp")?.visible, "Baby Rabbit · general");

    // El modo lista no toca la base.
    const afterList = new PGlite(pgliteDir);
    await afterList.waitReady;
    const still = await afterList.query("select count(*)::int as n from of_session_account");
    assert.equal(still.rows[0].n, 6);
    await afterList.close();

    const deleted = await run({
      borrar: true,
      paths: { dataDir, pgliteDir },
      now: new Date("2026-11-28T18:05:09Z"),
      log: () => undefined,
    });
    assert.equal(deleted.deleted.length, 2);
    assert.ok(deleted.backupDir && existsSync(deleted.backupDir));
    assert.match(path.basename(deleted.backupDir), /pglite\.bak-limpieza-20261128-190509/);

    const pg2 = new PGlite(pgliteDir);
    await pg2.waitReady;
    try {
      const left = await pg2.query("select creator_id from of_session_account order by creator_id");
      assert.deepEqual(left.rows.map((row) => row.creator_id), ["3zk7kbr", "9ikis52", "u1fpdnp", "vtdcoi5"]);
      const earnings = await pg2.query("select creator_id from of_earning order by creator_id");
      assert.deepEqual(earnings.rows.map((row) => row.creator_id), ["3zk7kbr", "neztlav"]);
      const archived = await pg2.query("select creator_id, name from of_deleted_creator order by creator_id");
      assert.equal(archived.rows.some((row) => row.creator_id === "neztlav"), true);
      const threads = await pg2.query("select creator_id from of_chat_thread order by creator_id");
      assert.deepEqual(threads.rows.map((row) => row.creator_id), ["3zk7kbr"]);
      const notifs = await pg2.query("select count(*)::int as n from of_notification where creator_id = 'neztlav'");
      assert.equal(notifs.rows[0].n, 0);
      const sync = await pg2.query("select count(*)::int as n from of_sync_state where creator_id = 'neztlav'");
      assert.equal(sync.rows[0].n, 0);
      const invite = await pg2.query("select creator_ids from staff_invite where id = 'inv1'");
      assert.deepEqual(invite.rows[0].creator_ids, ["3zk7kbr"]);
      const state = (await pg2.query("select state, version from workspace_state where id = 1")).rows[0];
      const creators = state.state.creators.map((row) => row.id).sort();
      assert.deepEqual(creators, ["3zk7kbr", "9ikis52", "u1fpdnp", "vtdcoi5"]);
      assert.equal(state.state.creators.some((row) => row.name === "Alexa Herrara"), false);
      assert.equal(state.state.fans.some((row) => row.creatorId === "neztlav"), false);
      assert.equal(state.state.fans.some((row) => row.creatorId === "3zk7kbr"), true);
      assert.equal(Number(state.version), 2);
    } finally {
      await pg2.close();
    }

    const file = JSON.parse(await readFile(path.join(dataDir, "accounts.json"), "utf8"));
    assert.deepEqual(file.accounts.map((row) => row.creatorId).sort(), ["3zk7kbr", "9ikis52", "u1fpdnp", "vtdcoi5"]);
    // La copia guarda las filas que se borraron.
    const bak = new PGlite(deleted.backupDir);
    await bak.waitReady;
    try {
      const bakRows = await bak.query("select count(*)::int as n from of_session_account where creator_id = 'neztlav'");
      assert.equal(bakRows.rows[0].n, 1);
    } finally {
      await bak.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("se niega si pglite está en uso", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-busy-"));
  const pgliteDir = path.join(dir, "pglite");
  await mkdir(pgliteDir, { recursive: true });
  const hold = path.join(pgliteDir, "held.bin");
  const child = spawn(process.execPath, ["-e", "const fs=require('fs');const f=fs.openSync(process.argv[1],'w');fs.writeSync(f,'x');setInterval(()=>{}, 60_000);process.send('ready');"], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  child.spawnargs.push; // kept for clarity
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("el proceso de bloqueo no arrancó")), 5_000);
    child.on("message", () => {
      clearTimeout(timer);
      resolve();
    });
    child.on("error", reject);
    child.send && undefined;
  }).catch(async () => {
    // El IPC puede no estar si argv se pasó mal; esperamos un instante.
  });
  // Rehacer el hijo de forma más simple si no llegó el ready.
  if (!child.connected && child.exitCode == null) {
    // ya está vivo
  }
  let users = findPgliteUsers(pgliteDir);
  if (users.length === 0) {
    // El spawn de arriba puede no haber recibido el path. Abrimos un fd en este proceso hijo correcto.
    child.kill("SIGTERM");
    const holder = spawn(process.execPath, ["-e", `const fs=require('fs');const f=fs.openSync(${JSON.stringify(hold)},'w');fs.writeFileSync(${JSON.stringify(hold)},'x');setInterval(()=>{},60000);`], {
      stdio: "ignore",
    });
    for (let i = 0; i < 20 && findPgliteUsers(pgliteDir).length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    users = findPgliteUsers(pgliteDir);
    try {
      assert.ok(users.length > 0, "debería ver el proceso que tiene el directorio abierto");
      await assert.rejects(
        () => run({ borrar: false, paths: { dataDir: dir, pgliteDir }, log: () => undefined }),
        /pglite está en uso/,
      );
    } finally {
      holder.kill("SIGTERM");
    }
  } else {
    try {
      await assert.rejects(
        () => run({ borrar: false, paths: { dataDir: dir, pgliteDir }, log: () => undefined }),
        /pglite está en uso/,
      );
    } finally {
      child.kill("SIGTERM");
    }
  }
  await rm(dir, { recursive: true, force: true });
});

test("removeFromAccountsFile no toca las demás cuentas", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-acc-"));
  const file = path.join(dir, "accounts.json");
  await writeFile(file, `${JSON.stringify({ version: 1, accounts: [{ id: "a" }, { id: "b" }] }, null, 2)}\n`);
  const result = removeFromAccountsFile(file, ["a"]);
  assert.equal(result.removed, 1);
  const parsed = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(parsed.accounts.map((row) => row.id), ["b"]);
  await rm(dir, { recursive: true, force: true });
});

test("scrubWorkspace quita la ficha y lo que apunta a esa creadora, no lo demás", () => {
  const next = scrubWorkspace(
    {
      creators: [{ id: "neztlav", name: "Alexa Herrara" }, { id: "3zk7kbr", name: "Jose" }],
      fans: [{ creatorId: "neztlav" }, { creatorId: "3zk7kbr" }],
    },
    ["neztlav"],
  );
  assert.deepEqual(next.creators.map((row) => row.id), ["3zk7kbr"]);
  assert.deepEqual(next.fans.map((row) => row.creatorId), ["3zk7kbr"]);
});

test("parseArgs acepta --cuenta repetido y exige el valor", () => {
  assert.deepEqual(parseArgs([]), { borrar: false, cuentas: [] });
  assert.deepEqual(parseArgs(["--borrar"]), { borrar: true, cuentas: [] });
  assert.deepEqual(parseArgs(["--cuenta", "9ikis52", "--cuenta=b6315a32-2ab2-4d69-b2f0-b3dd723c9c93", "--borrar"]), {
    borrar: true,
    cuentas: ["9ikis52", "b6315a32-2ab2-4d69-b2f0-b3dd723c9c93"],
  });
  assert.deepEqual(parseArgs(["--cuenta", "@JoseVicente"]), { borrar: false, cuentas: ["JoseVicente"] });
  assert.equal(parseArgs(["-h"]).help, true);
  assert.throws(() => parseArgs(["--cuenta"]), /Falta el handle o el id/);
  assert.throws(() => parseArgs(["--cuenta", "--borrar"]), /Falta el handle o el id/);
  assert.throws(() => parseArgs(["--otro"]), /Argumento no reconocido/);
});

test("--cuenta lista y borra solo esa cuenta aunque tenga sesión; el resto no se toca", async () => {
  const { dir, dataDir, pgliteDir, pg } = await setup();
  try {
    await seed(pg, dataDir);
    await pg.close();

    const lines = [];
    const listed = await run({
      borrar: false,
      cuentas: ["9ikis52"],
      paths: { dataDir, pgliteDir },
      log: (text) => lines.push(text),
    });
    const text = lines.join("\n");
    assert.match(text, /indicada\(s\) con --cuenta, aunque tengan sesión/);
    assert.match(text, /aaaa1111-vicente/);
    assert.match(text, /se borraría/);
    assert.match(text, /Jose Vicente/);
    assert.doesNotMatch(text, /cookie=|sess=|x-bc/i);
    const doomed = listed.rows.filter((row) => row.delete);
    assert.deepEqual(doomed.map((row) => row.creatorId), ["9ikis52"]);
    assert.equal(doomed[0].session, "rechazada");
    assert.equal(listed.rows.find((row) => row.creatorId === "neztlav")?.delete, false, "sin --cuenta no se marca la que no tiene sesión");
    assert.equal(listed.rows.find((row) => row.creatorId === "3zk7kbr")?.delete, false);

    const afterList = new PGlite(pgliteDir);
    await afterList.waitReady;
    const still = await afterList.query("select count(*)::int as n from of_session_account");
    assert.equal(still.rows[0].n, 6);
    await afterList.close();

    // El mismo handle y el id de cuenta no duplican la fila.
    const deleted = await run({
      borrar: true,
      cuentas: ["@josevicente", "aaaa1111-vicente"],
      paths: { dataDir, pgliteDir },
      now: new Date("2026-11-28T19:10:00Z"),
      log: () => undefined,
    });
    assert.equal(deleted.deleted.length, 1);
    assert.equal(deleted.deleted[0].creatorId, "9ikis52");
    assert.ok(deleted.backupDir && existsSync(deleted.backupDir));

    const pg2 = new PGlite(pgliteDir);
    await pg2.waitReady;
    try {
      const left = await pg2.query("select creator_id from of_session_account order by creator_id");
      assert.deepEqual(left.rows.map((row) => row.creator_id), ["3zk7kbr", "h0jqunu", "neztlav", "u1fpdnp", "vtdcoi5"]);
      const earnings = await pg2.query("select creator_id from of_earning order by creator_id");
      assert.deepEqual(earnings.rows.map((row) => row.creator_id), ["3zk7kbr", "neztlav"]);
      const state = (await pg2.query("select state from workspace_state where id = 1")).rows[0];
      assert.equal(state.state.creators.some((row) => row.id === "9ikis52"), false);
      assert.equal(state.state.creators.some((row) => row.id === "neztlav"), true);
    } finally {
      await pg2.close();
    }

    const file = JSON.parse(await readFile(path.join(dataDir, "accounts.json"), "utf8"));
    assert.equal(file.accounts.some((row) => row.id === "aaaa1111-vicente"), false);
    assert.equal(file.accounts.some((row) => row.creatorId === "neztlav"), true);
    assert.equal(existsSync(path.join(dataDir, "profiles", "aaaa1111-vicente")), false);
    assert.equal(existsSync(path.join(dataDir, "sessions", "aaaa1111-vicente.json")), false);
    assert.equal(existsSync(path.join(dataDir, "profiles", "7816f9e7-jose")), true);
    assert.equal(existsSync(path.join(dataDir, "sessions", "7816f9e7-jose.json")), true);

    await assert.rejects(
      () => run({ borrar: false, cuentas: ["no-existe"], paths: { dataDir, pgliteDir }, log: () => undefined }),
      /No hay ninguna cuenta que coincida con --cuenta no-existe/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveCuentas exige una sola coincidencia y no inventa filas", () => {
  const accounts = [
    { id: "acc-a", creator_id: "c1", identity_handle: "ana" },
    { id: "acc-b", creator_id: "c2", identity_handle: "ana" },
  ];
  const rows = [
    { accountId: "acc-a", creatorId: "c1", handle: "ana" },
    { accountId: "acc-b", creatorId: "c2", handle: "ana" },
  ];
  assert.throws(() => resolveCuentas(accounts, rows, ["ana"]), /Varias cuentas coinciden/);
  assert.deepEqual(resolveCuentas(accounts, rows, ["acc-a"]).map((row) => row.accountId), ["acc-a"]);
  assert.throws(() => resolveCuentas(accounts, rows, [""]), /Falta el handle o el id/);
});
