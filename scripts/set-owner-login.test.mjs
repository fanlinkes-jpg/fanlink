import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createRequire } from "node:module";
import { verifyPassword } from "better-auth/crypto";
import {
  assertNoPasswordFlag,
  cleanEmail,
  describeResult,
  ensureSchema,
  openDb,
  setOwnerLogin,
} from "./set-owner-login.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts/set-owner-login.mjs");
const require = createRequire(path.join(root, "package.json"));
const { PGlite } = require("@electric-sql/pglite");

const PASSWORD = "clave-de-prueba-12";
const OTHER_PASSWORD = "otra-clave-larga-12";

async function migratePgliteDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-owner-login-"));
  const pgliteDir = path.join(dir, "pglite");
  await mkdir(pgliteDir, { recursive: true });
  const pg = new PGlite(pgliteDir);
  await pg.waitReady;
  const files = (await readdir(path.join(root, "migrations"))).filter((name) => name.endsWith(".sql")).sort();
  await pg.exec(
    "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  for (const name of files) {
    await pg.exec(await readFile(path.join(root, "migrations", name), "utf8"));
    await pg.query("insert into _migrations (name) values ($1)", [name]);
  }
  await pg.close();
  return { dir, pgliteDir };
}

async function withDb(run) {
  const { dir, pgliteDir } = await migratePgliteDir();
  const prevUrl = process.env.DATABASE_URL;
  const prevDir = process.env.FANLINK_PGLITE_DIR;
  delete process.env.DATABASE_URL;
  process.env.FANLINK_PGLITE_DIR = pgliteDir;
  const db = await openDb();
  try {
    await ensureSchema(db);
    await run({ db, dir, pgliteDir });
  } finally {
    await db.close();
    if (prevUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevUrl;
    if (prevDir === undefined) delete process.env.FANLINK_PGLITE_DIR;
    else process.env.FANLINK_PGLITE_DIR = prevDir;
    await rm(dir, { recursive: true, force: true });
  }
}

async function credentialHash(db, userId) {
  const rows = await db.query(
    `select "password" from "account" where "userId" = $1 and "providerId" = 'credential' limit 1`,
    [userId],
  );
  return rows[0]?.password ?? null;
}

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [script, ...args], {
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("cleanEmail normaliza y rechaza valores inválidos", () => {
  assert.equal(cleanEmail("  Fanlinkes@Gmail.com "), "fanlinkes@gmail.com");
  assert.equal(cleanEmail("sin-arroba"), null);
  assert.equal(cleanEmail(""), null);
});

test("se niega a recibir la contraseña en los argumentos", () => {
  assert.throws(
    () => assertNoPasswordFlag(["--email", "a@b.com", "--password", "secreta"]),
    /argumentos/,
  );
  assert.throws(
    () => assertNoPasswordFlag(["--password=secreta"]),
    /argumentos/,
  );
  assert.doesNotThrow(() => assertNoPasswordFlag(["--email", "a@b.com"]));
});

test("crea un owner si el email no existe, aunque ya haya otro owner", async () => {
  await withDb(async ({ db }) => {
    const first = await setOwnerLogin(db, {
      email: "antigua@agencia.com",
      name: "Antigua",
      password: OTHER_PASSWORD,
    });
    assert.equal(first.action, "created");
    const second = await setOwnerLogin(db, {
      email: "fanlinkes@gmail.com",
      name: "FANLINK",
      password: PASSWORD,
    });
    assert.equal(second.action, "created");
    const owners = await db.query(
      "select email, role, level, status from staff_profile where role = 'owner' order by email",
    );
    assert.deepEqual(
      owners.map((row) => ({ email: row.email, role: row.role, level: row.level, status: row.status })),
      [
        { email: "antigua@agencia.com", role: "owner", level: "owner", status: "active" },
        { email: "fanlinkes@gmail.com", role: "owner", level: "owner", status: "active" },
      ],
    );
    const hash = await credentialHash(db, second.userId);
    assert.equal(await verifyPassword({ hash, password: PASSWORD }), true);
    assert.equal(describeResult(second).includes(PASSWORD), false);
  });
});

test("si el email existe, lo hace owner y resetea la contraseña", async () => {
  await withDb(async ({ db }) => {
    const created = await setOwnerLogin(db, {
      email: "chatter@agencia.com",
      name: "Chatter",
      password: OTHER_PASSWORD,
    });
    await db.query(
      `update staff_profile set role = 'member', level = 'chatter', roles = '[]'::jsonb, status = 'active' where user_id = $1`,
      [created.userId],
    );
    const updated = await setOwnerLogin(db, {
      email: "chatter@agencia.com",
      name: "Dueña",
      password: PASSWORD,
    });
    assert.equal(updated.action, "updated");
    assert.equal(updated.userId, created.userId);
    const staff = await db.query(
      "select display_name, role, level, status, email from staff_profile where user_id = $1",
      [created.userId],
    );
    assert.equal(staff[0].display_name, "Dueña");
    assert.equal(staff[0].role, "owner");
    assert.equal(staff[0].level, "owner");
    assert.equal(staff[0].status, "active");
    assert.equal(staff[0].email, "chatter@agencia.com");
    const hash = await credentialHash(db, created.userId);
    assert.equal(await verifyPassword({ hash, password: PASSWORD }), true);
    assert.equal(await verifyPassword({ hash, password: OTHER_PASSWORD }), false);
    const users = await db.query(`select "name" from "user" where "id" = $1`, [created.userId]);
    assert.equal(users[0].name, "Dueña");
  });
});

test("el CLI rechaza --password y no escribe la clave; OWNER_PASSWORD sí funciona", async () => {
  const { dir, pgliteDir } = await migratePgliteDir();
  try {
    const leaked = await runCli(
      ["--email", "fanlinkes@gmail.com", "--password", PASSWORD],
      { FANLINK_PGLITE_DIR: pgliteDir, DATABASE_URL: "", OWNER_PASSWORD: "" },
    );
    assert.notEqual(leaked.status, 0);
    assert.match(leaked.stderr, /argumentos/);
    assert.equal(leaked.stdout.includes(PASSWORD), false);
    assert.equal(leaked.stderr.includes(PASSWORD), false);

    const ok = await runCli(["--email", "fanlinkes@gmail.com", "--name", "FANLINK"], {
      FANLINK_PGLITE_DIR: pgliteDir,
      DATABASE_URL: "",
      OWNER_PASSWORD: PASSWORD,
    });
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    assert.match(ok.stdout, /Owner listo: fanlinkes@gmail.com \(cuenta nueva\)/);
    assert.equal(ok.stdout.includes(PASSWORD), false);
    assert.equal(ok.stderr.includes(PASSWORD), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
