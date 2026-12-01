import { lstat, readdir, rm, stat } from "node:fs/promises";
import { hostname as osHostname } from "node:os";
import path from "node:path";
import { pidAlive, profileOwnerFresh, readProfileLock } from "./profile-lock.ts";

/**
 * Solo cachés que Chrome regenera. No toca Cookies, Local Storage, IndexedDB,
 * Preferences ni Local State: la sesión y la huella del perfil quedan igual.
 */
export const CACHE_DIRS = ["Cache", "Code Cache", "GPUCache"] as const;

export type CacheCleanResult =
  | { status: "limpiado"; freedBytes: number; removed: string[] }
  | { status: "en-uso"; reason: "cerrojo-vivo" | "propietario-fresco" }
  | { status: "sin-perfil" };

async function sizeOf(target: string): Promise<number> {
  let info;
  try {
    info = await lstat(target);
  } catch {
    return 0;
  }
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const name of await readdir(target).catch(() => [] as string[])) total += await sizeOf(path.join(target, name));
  return total;
}

/**
 * Borra `Default/Cache`, `Default/Code Cache` y `Default/GPUCache` de un perfil
 * que nadie tiene abierto. Si hay un Chrome vivo (cerrojo de este equipo con su
 * pid vivo) o un `.fanlink-owner` fresco, no toca nada.
 */
export async function cleanProfileCache(profileDir: string): Promise<CacheCleanResult> {
  try {
    if (!(await stat(profileDir)).isDirectory()) return { status: "sin-perfil" };
  } catch {
    return { status: "sin-perfil" };
  }
  if (await profileOwnerFresh(profileDir)) return { status: "en-uso", reason: "propietario-fresco" };
  const lock = await readProfileLock(profileDir);
  if (lock && (lock.host === osHostname() || lock.host === "") && pidAlive(lock.pid)) {
    return { status: "en-uso", reason: "cerrojo-vivo" };
  }
  let freedBytes = 0;
  const removed: string[] = [];
  for (const name of CACHE_DIRS) {
    const target = path.join(profileDir, "Default", name);
    const bytes = await sizeOf(target);
    try {
      await lstat(target);
    } catch {
      continue;
    }
    await rm(target, { recursive: true, force: true });
    freedBytes += bytes;
    removed.push(path.join("Default", name));
  }
  return { status: "limpiado", freedBytes, removed };
}
