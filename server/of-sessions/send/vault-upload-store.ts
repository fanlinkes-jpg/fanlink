/**
 * Archivos de «Añadir contenido» guardados en el servidor del CRM hasta que
 * el compositor real de OnlyFans los sube con el mensaje al fan.
 * Carpeta privada (0700), un id aleatorio por archivo y borrado a las 24 h.
 * Nada de esto habla con OnlyFans.
 */
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { preparePrivateDir } from "../sessions/private-dir.ts";
import { checkUpload, extensionOf, sizeLimitOf, type UploadKind } from "../../../src/lib/vault-pro.ts";

export const UPLOAD_TTL_MS = 24 * 60 * 60_000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type StoredUpload = {
  id: string;
  userId: string;
  creatorId: string;
  name: string;
  kind: UploadKind;
  size: number;
  createdAt: string;
};

export function uploadRoot(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return path.join(path.resolve(env.FANLINK_DATA_DIR ?? path.join(cwd, "data")), "vault-pro-uploads");
}

function ownerDir(root: string, userId: string): string {
  return path.join(root, createHash("sha256").update(userId).digest("hex").slice(0, 24));
}

export function safeUploadName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const clean = base.normalize("NFC").replace(/[^\p{L}\p{N}._ -]+/gu, "_").replace(/\s+/g, " ").trim().slice(-120);
  return clean || "archivo";
}

/** Guarda el cuerpo en disco y corta si pasa del límite del tipo. */
export async function saveUpload(input: {
  root: string;
  userId: string;
  creatorId: string;
  name: string;
  type: string | null;
  declaredSize: number;
  body: ReadableStream<Uint8Array> | null;
  now?: () => number;
}): Promise<{ ok: true; upload: StoredUpload } | { ok: false; reason: string }> {
  const name = safeUploadName(input.name);
  const check = checkUpload({ name, type: input.type, size: input.declaredSize });
  if (!check.ok) return check;
  if (!input.body) return { ok: false, reason: "El archivo está vacío" };
  const dir = ownerDir(input.root, input.userId);
  await preparePrivateDir(input.root);
  await preparePrivateDir(dir);
  await sweepUploads(input.root, input.now?.() ?? Date.now()).catch(() => undefined);
  const id = randomUUID();
  const ext = extensionOf(name);
  const file = path.join(dir, ext ? `${id}.${ext}` : id);
  const limit = sizeLimitOf(check.kind);
  let written = 0;
  const source = Readable.fromWeb(input.body as unknown as import("node:stream/web").ReadableStream<Uint8Array>);
  source.on("data", (chunk: Buffer) => {
    written += chunk.length;
    if (written > limit) source.destroy(new Error("Supera el límite"));
  });
  try {
    await pipeline(source, createWriteStream(file, { mode: 0o600 }));
  } catch {
    await rm(file, { force: true });
    return { ok: false, reason: written > limit ? (check.kind === "video" || check.kind === "audio" ? "Supera 14 GB" : "Supera 100 MB") : "La subida se cortó" };
  }
  if (written === 0) {
    await rm(file, { force: true });
    return { ok: false, reason: "El archivo está vacío" };
  }
  const upload: StoredUpload = {
    id,
    userId: input.userId,
    creatorId: input.creatorId,
    name,
    kind: check.kind,
    size: written,
    createdAt: new Date(input.now?.() ?? Date.now()).toISOString(),
  };
  await writeFile(path.join(dir, `${id}.json`), JSON.stringify({ ...upload, file: path.basename(file) }), { mode: 0o600 });
  return { ok: true, upload };
}

/** Rutas de los archivos de ese usuario y esa creadora. Un id ajeno o caducado no sale. */
export async function resolveUploads(root: string, userId: string, creatorId: string, ids: readonly string[], now = Date.now()): Promise<{ ok: true; files: string[]; uploads: StoredUpload[] } | { ok: false; reason: string }> {
  const dir = ownerDir(root, userId);
  const files: string[] = [];
  const uploads: StoredUpload[] = [];
  for (const id of ids) {
    if (!ID.test(id)) return { ok: false, reason: "Archivo no válido" };
    let meta: StoredUpload & { file: string };
    try {
      meta = JSON.parse(await readFile(path.join(dir, `${id}.json`), "utf8")) as StoredUpload & { file: string };
    } catch {
      return { ok: false, reason: "El archivo ya no está en el servidor: vuelve a subirlo" };
    }
    if (meta.userId !== userId || meta.creatorId !== creatorId) return { ok: false, reason: "Archivo no válido" };
    if (now - Date.parse(meta.createdAt) > UPLOAD_TTL_MS) return { ok: false, reason: "El archivo caducó: vuelve a subirlo" };
    const file = path.join(dir, path.basename(meta.file));
    try {
      await stat(file);
    } catch {
      return { ok: false, reason: "El archivo ya no está en el servidor: vuelve a subirlo" };
    }
    files.push(file);
    uploads.push({ id: meta.id, userId: meta.userId, creatorId: meta.creatorId, name: meta.name, kind: meta.kind, size: meta.size, createdAt: meta.createdAt });
  }
  return { ok: true, files, uploads };
}

export async function removeUploads(root: string, userId: string, ids: readonly string[]): Promise<void> {
  const dir = ownerDir(root, userId);
  for (const id of ids) {
    if (!ID.test(id)) continue;
    try {
      const meta = JSON.parse(await readFile(path.join(dir, `${id}.json`), "utf8")) as { file?: string };
      if (meta.file) await rm(path.join(dir, path.basename(meta.file)), { force: true });
    } catch {
      // Ya no estaba.
    }
    await rm(path.join(dir, `${id}.json`), { force: true });
  }
}

/** Borra lo que lleve más de 24 h. */
export async function sweepUploads(root: string, now = Date.now()): Promise<number> {
  let removed = 0;
  let owners: string[] = [];
  try {
    owners = await readdir(root);
  } catch {
    return 0;
  }
  for (const owner of owners) {
    const dir = path.join(root, owner);
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const info = await stat(file);
        if (now - info.mtimeMs > UPLOAD_TTL_MS) {
          await rm(file, { force: true });
          removed += 1;
        }
      } catch {
        // Otro proceso lo borró.
      }
    }
  }
  return removed;
}
