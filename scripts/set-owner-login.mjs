#!/usr/bin/env node
/**
 * Crea o restablece el login de un usuario owner por email, tipicamente
 * despues de importar el volcado PGlite → Postgres.
 *
 *   node scripts/set-owner-login.mjs --email <email-del-owner>
 *   node scripts/set-owner-login.mjs --email <email-del-owner> --name "FANLINK"
 *
 * Si el email ya existe, lo hace owner y resetea la contraseña (aunque haya
 * otro owner). Si no existe, crea la cuenta con rol owner.
 *
 * La contraseña llega por OWNER_PASSWORD o por stdin (oculto si hay TTY).
 * Nunca se acepta en argumentos ni se imprime en logs.
 *
 * Requiere migraciones ya aplicadas. Usa DATABASE_URL (Postgres) o, si no está,
 * FANLINK_PGLITE_DIR (PGlite). No abre data/pglite por defecto.
 *
 * El hash y las filas de "user"/"account" siguen a Better Auth (credential),
 * igual que scripts/create-owner.mjs y src/lib/invitation-accept.server.ts.
 */
import { createInterface } from "node:readline";
import { stdin, stdout, stderr, argv } from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { generateId } from "@better-auth/core/utils/id";
import { attachPoolErrorHandler } from "./pg-pool-error.mjs";

const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;

/** Misma lista que TEAM_PERMS en src/lib/access-policy.ts. */
export const TEAM_PERMS = [
  "mensajes",
  "precios",
  "vault",
  "campanas",
  "analitica",
  "equipo",
  "ajustes",
  "todas",
  "estadisticas",
  "banco",
  "estados",
];

export function usage() {
  stderr.write(
    "Uso: node scripts/set-owner-login.mjs --email CORREO [--name NOMBRE]\n" +
      "Contraseña: variable OWNER_PASSWORD o stdin oculto. Mínimo 12 caracteres.\n" +
      "No pases la contraseña en los argumentos.\n" +
      "Base: DATABASE_URL (Postgres) o FANLINK_PGLITE_DIR (PGlite).\n",
  );
}

export function arg(name, list = argv.slice(2)) {
  const flag = `--${name}`;
  for (let i = 0; i < list.length; i += 1) {
    const token = list[i];
    if (token === flag) {
      const value = list[i + 1];
      if (!value || value.startsWith("--")) return null;
      return value;
    }
    if (token.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return null;
}

export function assertNoPasswordFlag(list = argv.slice(2)) {
  for (const token of list) {
    if (token === "--password" || token.startsWith("--password=")) {
      throw new Error("No pases la contraseña en los argumentos. Usa OWNER_PASSWORD o stdin.");
    }
  }
}

export function cleanEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !email.includes("@") || email.includes(" ")) {
    return null;
  }
  const [local, domain] = email.split("@");
  if (!local || !domain || !domain.includes(".")) return null;
  return email;
}

export function cleanName(value) {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 80) return null;
  return name;
}

function defaultName(email) {
  const local = email.split("@")[0] || "Owner";
  return local.slice(0, 80);
}

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    if (!stdin.isTTY || !stdout.isTTY) {
      reject(new Error("no-tty"));
      return;
    }
    stdout.write(prompt);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    let buf = "";
    const onData = (chunk) => {
      const s = chunk.toString("utf8");
      if (s === "\n" || s === "\r" || s === "\u0004") {
        cleanup();
        stdout.write("\n");
        resolve(buf);
        return;
      }
      if (s === "\u0003") {
        cleanup();
        stdout.write("\n");
        reject(new Error("cancelado"));
        return;
      }
      if (s === "\u007f" || s === "\b") {
        buf = buf.slice(0, -1);
        return;
      }
      if (s === "\u0015") {
        buf = "";
        return;
      }
      if (s < " " && s !== "\t") return;
      buf += s;
    };
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode?.(Boolean(wasRaw));
      stdin.pause();
    };
    stdin.on("data", onData);
  });
}

async function readLineFromStdin() {
  const rl = createInterface({ input: stdin, terminal: false });
  try {
    for await (const line of rl) return line;
    return "";
  } finally {
    rl.close();
  }
}

export async function readPassword(env = process.env) {
  const fromEnv = env.OWNER_PASSWORD;
  if (fromEnv != null && fromEnv !== "") return fromEnv;
  try {
    return await readHidden("Contraseña del owner (no se muestra): ");
  } catch (error) {
    if (error instanceof Error && error.message === "cancelado") throw error;
  }
  if (!stdin.isTTY) return readLineFromStdin();
  throw new Error("No hay contraseña. Define OWNER_PASSWORD o introdúcela por stdin.");
}

export function assertPassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`La contraseña necesita al menos ${MIN_PASSWORD_LENGTH} caracteres.`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new Error("La contraseña es demasiado larga.");
  }
}

export async function hashOwnerPassword(password) {
  const hash = await hashPassword(password);
  const ok = await verifyPassword({ hash, password });
  if (!ok) throw new Error("No se ha podido comprobar el hash de la contraseña.");
  return hash;
}

export async function openDb() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const pgliteDir = process.env.FANLINK_PGLITE_DIR?.trim();
  if (databaseUrl) {
    const pg = await import("pg");
    const pool = attachPoolErrorHandler(new pg.default.Pool({ connectionString: databaseUrl, max: 1 }));
    const client = await pool.connect();
    return {
      kind: "postgres",
      query: async (text, params = []) => (await client.query(text, params)).rows,
      async transaction(fn) {
        await client.query("begin");
        try {
          const result = await fn();
          await client.query("commit");
          return result;
        } catch (error) {
          try {
            await client.query("rollback");
          } catch {
            // Conservar el error original.
          }
          throw error;
        }
      },
      async close() {
        client.release();
        await pool.end();
      },
    };
  }
  if (pgliteDir) {
    const { PGlite } = await import("@electric-sql/pglite");
    const lite = new PGlite(pgliteDir);
    await lite.waitReady;
    let active = lite;
    return {
      kind: "pglite",
      query: async (text, params = []) => (await active.query(text, params)).rows,
      async transaction(fn) {
        return lite.transaction(async (tx) => {
          const prev = active;
          active = tx;
          try {
            return await fn();
          } finally {
            active = prev;
          }
        });
      },
      async close() {
        await lite.close();
      },
    };
  }
  throw new Error("Falta DATABASE_URL o FANLINK_PGLITE_DIR.");
}

export async function ensureSchema(db) {
  try {
    await db.query(`select 1 from "user" limit 1`);
    await db.query("select 1 from staff_profile limit 1");
    await db.query("select 1 from workspace_member limit 1");
    await db.query(`select 1 from "account" limit 1`);
  } catch {
    throw new Error("La base no tiene el esquema de auth. Corre primero: npm run db:migrate");
  }
}

async function upsertStaffOwner(db, { userId, name, email }) {
  await db.query("insert into workspace_member (user_id) values ($1) on conflict (user_id) do nothing", [userId]);
  const existing = await db.query("select user_id from staff_profile where user_id = $1 limit 1", [userId]);
  const perms = JSON.stringify(TEAM_PERMS);
  const roles = JSON.stringify(["owner"]);
  if (existing.length > 0) {
    await db.query(
      `update staff_profile
          set display_name = $2,
              role = 'owner',
              perms = $3::jsonb,
              level = 'owner',
              roles = $4::jsonb,
              status = 'active',
              email = $5
        where user_id = $1`,
      [userId, name, perms, roles, email],
    );
    return;
  }
  await db.query(
    `insert into staff_profile (user_id, display_name, role, perms, level, roles, status, email)
     values ($1, $2, 'owner', $3::jsonb, 'owner', $4::jsonb, 'active', $5)`,
    [userId, name, perms, roles, email],
  );
}

async function upsertCredential(db, { userId, hash, now }) {
  const accounts = await db.query(
    `select "id" from "account" where "userId" = $1 and "providerId" = 'credential' limit 1`,
    [userId],
  );
  if (accounts.length > 0) {
    await db.query(
      `update "account" set "password" = $2, "updatedAt" = $3 where "id" = $1`,
      [accounts[0].id, hash, now],
    );
    return;
  }
  const accountId = generateId();
  await db.query(
    `insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
     values ($1, $2, 'credential', $3, $4, $5, $5)`,
    [accountId, userId, userId, hash, now],
  );
}

/**
 * @returns {Promise<{ email: string, action: "created" | "updated", userId: string }>}
 */
export async function setOwnerLogin(db, { email, name, password }) {
  assertPassword(password);
  const hash = await hashOwnerPassword(password);
  return db.transaction(async () => {
    await db.query("lock table staff_profile in exclusive mode");
    const existing = await db.query(
      `select "id", "name" from "user" where "email" = $1 limit 1`,
      [email],
    );
    const now = new Date();
    if (existing.length > 0) {
      const userId = existing[0].id;
      const nextName = name || existing[0].name || defaultName(email);
      await db.query(
        `update "user" set "name" = $2, "emailVerified" = true, "updatedAt" = $3 where "id" = $1`,
        [userId, nextName, now],
      );
      await upsertCredential(db, { userId, hash, now });
      await upsertStaffOwner(db, { userId, name: nextName, email });
      return { email, action: "updated", userId };
    }
    const nextName = name || defaultName(email);
    const userId = generateId();
    await db.query(
      `insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, true, $4, $4)`,
      [userId, nextName, email, now],
    );
    await upsertCredential(db, { userId, hash, now });
    await upsertStaffOwner(db, { userId, name: nextName, email });
    return { email, action: "created", userId };
  });
}

export function isDirectRun(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return metaUrl === pathToFileURL(path.resolve(argv1)).href;
  } catch {
    return false;
  }
}

export function describeResult(result) {
  if (result.action === "created") {
    return `Owner listo: ${result.email} (cuenta nueva)`;
  }
  return `Owner listo: ${result.email} (cuenta existente, contraseña actualizada)`;
}

async function main() {
  if (argv.includes("--help") || argv.includes("-h")) {
    usage();
    process.exit(0);
  }
  try {
    assertNoPasswordFlag();
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : "Argumento no permitido."}\n`);
    process.exit(1);
  }
  const email = cleanEmail(arg("email"));
  const nameFlag = arg("name");
  const name = nameFlag == null ? null : cleanName(nameFlag);
  if (!email || (nameFlag != null && !name)) {
    usage();
    process.exit(1);
  }
  let password;
  try {
    password = await readPassword();
    assertPassword(password);
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : "No se ha podido leer la contraseña."}\n`);
    process.exit(1);
  }
  const db = await openDb();
  try {
    await ensureSchema(db);
    const result = await setOwnerLogin(db, { email, name, password });
    stdout.write(`${describeResult(result)}\n`);
  } finally {
    await db.close();
  }
}

if (isDirectRun()) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : "Error al preparar el owner.";
    stderr.write(`${message}\n`);
    process.exit(1);
  });
}
