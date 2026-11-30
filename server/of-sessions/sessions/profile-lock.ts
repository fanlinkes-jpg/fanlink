import { readFileSync } from "node:fs";
import { lstat, readlink, unlink } from "node:fs/promises";
import { hostname as osHostname } from "node:os";
import path from "node:path";

const LOCK_FILES = ["SingletonLock", "SingletonSocket", "SingletonCookie"] as const;

export type ProfileLock = { pid: number; host: string };

/** Chrome deja el pid en el enlace `SingletonLock` (`hostname-pid`). */
export async function readProfileLock(dir: string): Promise<ProfileLock | null> {
  try {
    const target = await readlink(path.join(dir, "SingletonLock"));
    const cut = target.lastIndexOf("-");
    const pid = Number(target.slice(cut + 1));
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return { pid, host: cut > 0 ? target.slice(0, cut) : "" };
  } catch {
    return null;
  }
}

/**
 * `SingletonLock` que existe pero no es un enlace (un copiado que lo
 * desreferenció). Chrome no puede crear el suyo y sale con
 * "Failed to create a ProcessSingleton".
 */
async function lockIsBroken(dir: string): Promise<boolean> {
  try {
    return !(await lstat(path.join(dir, "SingletonLock"))).isSymbolicLink();
  } catch {
    return false;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    return code === "EPERM";
  }
}

function procCmdline(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
  } catch {
    return null;
  }
}

export type LockDeps = {
  alive: (pid: number) => boolean;
  hostname: string;
  platform: NodeJS.Platform;
  cmdline: (pid: number) => string | null;
};

const defaultDeps = (): LockDeps => ({ alive: pidAlive, hostname: osHostname(), platform: process.platform, cmdline: procCmdline });

/**
 * Un cerrojo es viejo si su pid ya no vive. En Linux, también si lo dejó otra
 * máquina (perfil copiado del Mac, o un contenedor anterior: cada contenedor
 * tiene otro hostname) y ese pid aquí no es un Chrome con este perfil. Chrome
 * nunca abre un perfil con el cerrojo de otro equipo: sale y Playwright dice
 * "Target page, context or browser has been closed".
 * En el Mac un cambio de hostname no basta: solo cuenta el pid.
 */
export function isProfileLockStale(lock: ProfileLock, dir: string, deps: LockDeps = defaultDeps()): boolean {
  if (!deps.alive(lock.pid)) return true;
  if (deps.platform === "linux" && lock.host !== deps.hostname) {
    const cmd = deps.cmdline(lock.pid);
    return !(cmd && /chrom/i.test(cmd) && cmd.includes(dir));
  }
  return false;
}

export async function clearStaleProfileLock(dir: string): Promise<void> {
  await Promise.all(LOCK_FILES.map((name) => unlink(path.join(dir, name)).catch(() => undefined)));
}

export type LockRelease = "sin-cerrojo" | "vivo" | "roto" | "pid-muerto" | "otro-equipo";

/**
 * Limpia el cerrojo si es viejo, antes de cualquier lanzamiento del perfil.
 * No espera ni lanza: si sigue vivo lo dice y Chrome decide.
 */
export async function releaseStaleProfileLock(dir: string, deps: LockDeps = defaultDeps()): Promise<LockRelease> {
  if (await lockIsBroken(dir)) {
    await clearStaleProfileLock(dir);
    return "roto";
  }
  const lock = await readProfileLock(dir);
  if (!lock) return "sin-cerrojo";
  if (!isProfileLockStale(lock, dir, deps)) return "vivo";
  await clearStaleProfileLock(dir);
  return deps.alive(lock.pid) ? "otro-equipo" : "pid-muerto";
}

/**
 * Espera a que el Chromium anterior suelte el perfil.
 * `ajeno` significa que otro proceso sigue vivo: no hay que lanzar otro.
 */
export async function waitForProfileLock(
  dir: string,
  alive: (pid: number) => boolean = pidAlive,
  timeoutMs = 3_000,
  deps: Partial<Omit<LockDeps, "alive">> = {},
): Promise<"libre" | "ajeno"> {
  const full: LockDeps = { ...defaultDeps(), ...deps, alive };
  const started = Date.now();
  for (;;) {
    if (await lockIsBroken(dir)) {
      await clearStaleProfileLock(dir);
      return "libre";
    }
    const lock = await readProfileLock(dir);
    if (!lock) return "libre";
    if (isProfileLockStale(lock, dir, full)) {
      await clearStaleProfileLock(dir);
      return "libre";
    }
    if (Date.now() - started >= timeoutMs) return "ajeno";
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
