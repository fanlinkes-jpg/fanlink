#!/usr/bin/env node
/**
 * Crea la primera cuenta Owner en una base vacía.
 *
 *   node scripts/create-owner.mjs --email dueña@agencia.com --name "FANLINK"
 *
 * La contraseña llega por OWNER_PASSWORD o por stdin oculto. Nunca se imprime.
 * Mínimo 12 caracteres. Solo funciona si no existe ningún owner.
 *
 * Requiere migraciones ya aplicadas. Usa DATABASE_URL (Postgres) o, si no está,
 * FANLINK_PGLITE_DIR (PGlite). No abre data/pglite por defecto, para no tocar
 * una base en marcha.
 *
 * El hash y las filas de "user"/"account" siguen a Better Auth (credential),
 * igual que al aceptar una invitación en src/lib/invitation-accept.server.ts.
 * La ficha de personal replica ensureStaff de src/lib/workspace-store.ts
 * (role=owner, level=owner, todos los TEAM_PERMS).
 */
import { createInterface } from "node:readline";
import { stdin, stdout, stderr } from "node:process";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { generateId } from "@better-auth/core/utils/id";
import { attachPoolErrorHandler } from "./pg-pool-error.mjs";

const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;

/** Misma lista que TEAM_PERMS en src/lib/access-policy.ts. */
const TEAM_PERMS = [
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

function usage() {
  stderr.write(
    "Uso: node scripts/create-owner.mjs --email CORREO --name NOMBRE\n" +
      "Contraseña: variable OWNER_PASSWORD o stdin oculto. Mínimo 12 caracteres.\n" +
      "Base: DATABASE_URL (Postgres) o FANLINK_PGLITE_DIR (PGlite).\n",
  );
}

function arg(name) {
  const flag = `--${name}`;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === flag) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) return null;
      return value;
    }
    if (token.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return null;
}

function cleanEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !email.includes("@") || email.includes(" ")) {
    return null;
  }
  const [local, domain] = email.split("@");
  if (!local || !domain || !domain.includes(".")) return null;
  return email;
}

function cleanName(value) {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 80) return null;
  return name;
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

async function readPassword() {
  const fromEnv = process.env.OWNER_PASSWORD;
  if (fromEnv != null && fromEnv !== "") return fromEnv;
  try {
    return await readHidden("Contraseña del owner (no se muestra): ");
  } catch (error) {
    if (error instanceof Error && error.message === "cancelado") throw error;
  }
  if (!stdin.isTTY) return readLineFromStdin();
  throw new Error("No hay contraseña. Define OWNER_PASSWORD o introdúcela por stdin.");
}

function assertPassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`La contraseña necesita al menos ${MIN_PASSWORD_LENGTH} caracteres.`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new Error("La contraseña es demasiado larga.");
  }
}

async function openDb() {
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

async function ensureSchema(db) {
  try {
    await db.query(`select 1 from "user" limit 1`);
    await db.query("select 1 from staff_profile limit 1");
    await db.query("select 1 from workspace_member limit 1");
    await db.query(`select 1 from "account" limit 1`);
  } catch {
    throw new Error("La base no tiene el esquema de auth. Corre primero: npm run db:migrate");
  }
}

async function createOwner(db, { email, name, password }) {
  return db.transaction(async () => {
    await db.query("lock table staff_profile in exclusive mode");
    const owners = await db.query("select user_id from staff_profile where role = 'owner' limit 1");
    if (owners.length > 0) {
      throw new Error("Ya existe un owner. Este script no crea otro.");
    }
    const existing = await db.query(`select "id" from "user" where "email" = $1 limit 1`, [email]);
    if (existing.length > 0) {
      throw new Error("Ya hay una cuenta con ese correo.");
    }
    const hash = await hashPassword(password);
    const ok = await verifyPassword({ hash, password });
    if (!ok) throw new Error("No se ha podido comprobar el hash de la contraseña.");
    const userId = generateId();
    const accountId = generateId();
    const now = new Date();
    await db.query(
      `insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, true, $4, $4)`,
      [userId, name, email, now],
    );
    await db.query(
      `insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
       values ($1, $2, 'credential', $3, $4, $5, $5)`,
      [accountId, userId, userId, hash, now],
    );
    await db.query("insert into workspace_member (user_id) values ($1) on conflict (user_id) do nothing", [userId]);
    await db.query(
      `insert into staff_profile (user_id, display_name, role, perms, level, roles, status, email)
       values ($1, $2, 'owner', $3::jsonb, 'owner', $4::jsonb, 'active', $5)`,
      [userId, name, JSON.stringify(TEAM_PERMS), JSON.stringify(["owner"]), email],
    );
    return { userId, email };
  });
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    usage();
    process.exit(0);
  }
  const email = cleanEmail(arg("email"));
  const name = cleanName(arg("name"));
  if (!email || !name) {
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
    const created = await createOwner(db, { email, name, password });
    stdout.write(`Owner creado: ${created.email}\n`);
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Error al crear el owner.";
  stderr.write(`${message}\n`);
  process.exit(1);
});
