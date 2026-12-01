import { readFileSync } from "node:fs";
import { lstat, readFile, readlink, rename, stat, unlink, writeFile } from "node:fs/promises";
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
  /** Edad (ms) de `.fanlink-owner`, o null si no existe. */
  ownerAgeMs?: (dir: string) => Promise<number | null>;
};

const defaultDeps = (): LockDeps => ({ alive: pidAlive, hostname: osHostname(), platform: process.platform, cmdline: procCmdline, ownerAgeMs: profileOwnerAgeMs });

/**
 * Fichero de propietario dentro del perfil: hostname, pid y fecha. Lo refresca
 * cada 10 s el proceso que tiene el Chrome abierto. El pid de `SingletonLock`
 * de otro contenedor no se ve desde este (otro pid-namespace): sin este
 * fichero, un cerrojo de otro hostname con su Chrome aún vivo se daba por viejo.
 */
export const OWNER_FILE = ".fanlink-owner";
export const OWNER_REFRESH_MS = 10_000;
export const OWNER_FRESH_MS = 30_000;

export type ProfileOwnerInfo = { host: string; pid: number; at: string };

export async function profileOwnerAgeMs(dir: string, now: () => number = Date.now): Promise<number | null> {
  try {
    return Math.max(0, now() - (await stat(path.join(dir, OWNER_FILE))).mtimeMs);
  } catch {
    return null;
  }
}

export async function readProfileOwner(dir: string): Promise<ProfileOwnerInfo | null> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, OWNER_FILE), "utf8")) as Partial<ProfileOwnerInfo>;
    if (typeof parsed.host !== "string" || typeof parsed.pid !== "number") return null;
    return { host: parsed.host, pid: parsed.pid, at: String(parsed.at ?? "") };
  } catch {
    return null;
  }
}

export async function writeProfileOwner(dir: string, host = osHostname(), pid = process.pid): Promise<void> {
  const target = path.join(dir, OWNER_FILE);
  const tmp = `${target}.${pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ host, pid, at: new Date().toISOString() })}\n`, { mode: 0o600 });
  await rename(tmp, target);
}

/** Solo borra el fichero si es de este proceso. */
export async function removeProfileOwner(dir: string, host = osHostname(), pid = process.pid): Promise<void> {
  const owner = await readProfileOwner(dir);
  if (!owner || owner.host !== host || owner.pid !== pid) return;
  await unlink(path.join(dir, OWNER_FILE)).catch(() => undefined);
}

/** ¿Hay un propietario que se ha refrescado en los últimos 30 s? */
export async function profileOwnerFresh(
  dir: string,
  deps: Partial<Pick<LockDeps, "ownerAgeMs" | "alive" | "hostname">> = {},
): Promise<boolean> {
  const age = await (deps.ownerAgeMs ?? profileOwnerAgeMs)(dir);
  if (age === null || age >= OWNER_FRESH_MS) return false;
  // Mismo hostname (mismo contenedor tras un restart): ahí el pid sí se ve.
  const owner = await readProfileOwner(dir);
  if (owner && owner.host === (deps.hostname ?? osHostname()) && !(deps.alive ?? pidAlive)(owner.pid)) return false;
  return true;
}

/**
 * Escribe el propietario y lo refresca cada 10 s mientras el contexto viva.
 * Al cerrarse el contexto se para y se borra (si sigue siendo de este proceso).
 */
export function holdProfileOwner(dir: string, context: { once(event: "close", run: () => void): unknown }): () => Promise<void> {
  let stopped = false;
  const tick = () => writeProfileOwner(dir).catch(() => undefined);
  void tick();
  const timer = setInterval(() => {
    if (!stopped) void tick();
  }, OWNER_REFRESH_MS);
  timer.unref?.();
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await removeProfileOwner(dir).catch(() => undefined);
  };
  context.once("close", () => {
    void stop();
  });
  return stop;
}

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

/**
 * Como `isProfileLockStale`, pero un cerrojo de otro hostname solo es viejo si
 * `.fanlink-owner` no existe o no se ha refrescado en 30 s: su pid puede vivir
 * en otro contenedor y no verse desde aquí.
 */
export async function profileLockStale(lock: ProfileLock, dir: string, deps: LockDeps = defaultDeps()): Promise<boolean> {
  if (lock.host !== deps.hostname && (await profileOwnerFresh(dir, deps))) return false;
  return isProfileLockStale(lock, dir, deps);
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
  if (!(await profileLockStale(lock, dir, deps))) return "vivo";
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
    if (await profileLockStale(lock, dir, full)) {
      await clearStaleProfileLock(dir);
      return "libre";
    }
    if (Date.now() - started >= timeoutMs) return "ajeno";
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
