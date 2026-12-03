import { chmod, mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptBytes, encryptBytes } from "./crypto.ts";
import { parseAccountProxy, readAccountProxy, removeAccountProxy, uniqueTmpPath, writeAccountProxy, type AccountProxy } from "./proxy.ts";
import { assertAccountId } from "./types.ts";

/** Inventario cifrado en el data dir. Fuera del repo. */
export const PROXY_POOL_FILENAME = "proxy-pool.bin";
/** Reserva exclusiva entre procesos: un fichero por host:puerto, creado con `wx`. */
export const PROXY_PORT_RESERVE_DIR = path.join("proxies", "ports");
/** No se barre una reserva más reciente que esto (protege una asignación en curso). */
export const PROXY_RESERVE_GRACE_MS = 60_000;

export const PROXY_POOL_MISSING = "No hay un inventario de proxies en el servidor.";
export const PROXY_POOL_UNREADABLE = "El inventario de proxies no se puede leer.";
export const PROXY_POOL_INVALID = "El inventario de proxies no es válido.";
export const PROXY_NONE_FREE = "No quedan IPs dedicadas libres en el servidor.";
export const PROXY_IN_USE = "Ese proxy ya está asignado a otra cuenta.";
export const PROXY_ACCOUNT_UNREADABLE = "El proxy de esta cuenta no se puede leer.";
export const PROXY_BIN_UNREADABLE = "Hay un fichero de proxy que no se puede leer.";

export type ProxyPoolSource = "file" | "env-ports";

export type LoadedProxyPool = {
  entries: AccountProxy[];
  source: ProxyPoolSource;
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "0:0:0:0:0:0:0:1"]);

const WRITE_QUEUE_KEY = "__fanlinkProxyWriteQueue";

type QueueHolder = typeof globalThis & { [WRITE_QUEUE_KEY]?: Promise<unknown> };

/**
 * Clave de unicidad: host:puerto normalizado, sin esquema y sin resolver DNS.
 * `localhost`, `127.0.0.1` y `::1` son la misma máquina; el resto se compara por el nombre en minúsculas.
 */
export function proxyServerKey(server: string): string {
  const url = new URL(server);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = url.port || defaultPort(url.protocol);
  return `${normalizeProxyHost(host)}:${port}`;
}

export function reservationFileName(serverKey: string): string {
  const safe = serverKey.replace(/[^A-Za-z0-9._-]/g, "_");
  return safe.slice(0, 180) || "puerto";
}

export function reservationPath(dataDir: string, serverKey: string): string {
  return path.join(dataDir, PROXY_PORT_RESERVE_DIR, reservationFileName(serverKey));
}

export function parseProxyPool(input: unknown): AccountProxy[] {
  if (!Array.isArray(input)) throw new Error(PROXY_POOL_INVALID);
  const seen = new Set<string>();
  const entries: AccountProxy[] = [];
  for (const item of input) {
    let parsed: AccountProxy;
    try {
      parsed = parseAccountProxy(item);
    } catch {
      throw new Error(PROXY_POOL_INVALID);
    }
    const fallback = fallbackServerKey(parsed.server);
    if (seen.has(fallback)) continue;
    seen.add(fallback);
    entries.push(parsed);
  }
  return entries;
}

const HOST_SCHEME = /^(https?|socks5):\/\//i;

/** Host del inventario: con o sin esquema (`http` por defecto). El puerto del host se ignora; salen de FANLINK_PROXY_PORTS. */
export function parseProxyHost(raw: string): URL {
  const value = raw.trim();
  if (!value || value.includes("@")) throw new Error(PROXY_POOL_INVALID);
  const withScheme = HOST_SCHEME.test(value) ? value : `http://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(PROXY_POOL_INVALID);
  }
  if (!HOST_SCHEME.test(url.protocol + "//") || !url.hostname) throw new Error(PROXY_POOL_INVALID);
  return url;
}

export function poolFromPorts(
  host: string,
  portsRaw: string,
  username?: string | null,
  password?: string | null,
): AccountProxy[] {
  const base = parseProxyHost(host);
  const ports = parsePortList(portsRaw);
  if (ports.length === 0) throw new Error(PROXY_POOL_INVALID);
  return parseProxyPool(
    ports.map((port) => ({
      server: `${base.protocol}//${hostWithoutPort(base)}:${port}`,
      username: username ?? null,
      password: password ?? null,
    })),
  );
}

export function resolveProxyPoolFromEnv(
  env: NodeJS.Dict<string | undefined>,
): { ok: true; entries: AccountProxy[]; source: Exclude<ProxyPoolSource, "file"> } | { ok: false; missing: true } | { ok: false; error: string } {
  const host = env.FANLINK_PROXY_HOST?.trim();
  const ports = env.FANLINK_PROXY_PORTS?.trim();
  if (host || ports) {
    if (!host || !ports) return { ok: false, error: PROXY_POOL_INVALID };
    try {
      return {
        ok: true,
        entries: poolFromPorts(host, ports, env.DECODO_PROXY_USER ?? null, env.DECODO_PROXY_PASS ?? null),
        source: "env-ports",
      };
    } catch {
      return { ok: false, error: PROXY_POOL_INVALID };
    }
  }
  return { ok: false, missing: true };
}

export function proxyPoolFilePath(dataDir: string): string {
  return path.join(dataDir, PROXY_POOL_FILENAME);
}

export async function writeProxyPoolFile(filePath: string, entries: AccountProxy[], key: Buffer): Promise<void> {
  const pool = parseProxyPool(entries);
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const payload = encryptBytes(Buffer.from(JSON.stringify(pool)), key);
  const tmp = uniqueTmpPath(filePath);
  await writeFile(tmp, payload, { mode: 0o600 });
  await rename(tmp, filePath);
  await chmod(filePath, 0o600);
}

export async function readProxyPoolFile(filePath: string, key: Buffer): Promise<AccountProxy[]> {
  let payload: Buffer;
  try {
    payload = await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    throw new Error(PROXY_POOL_UNREADABLE);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decryptBytes(payload, key).toString("utf8")) as unknown;
  } catch {
    throw new Error(PROXY_POOL_UNREADABLE);
  }
  return parseProxyPool(parsed);
}

/**
 * Carga el inventario. Si existe `data/proxy-pool.bin`, se usa ese y no las
 * variables de lista. Si el fichero existe y no se puede leer, no hay reserva
 * a las variables. Sin fichero, se leen FANLINK_PROXY_HOST y FANLINK_PROXY_PORTS,
 * con DECODO_PROXY_USER y DECODO_PROXY_PASS (comunes a todos los puertos).
 */
export async function loadProxyPool(
  dataDir: string,
  key: Buffer | null | undefined,
  env: NodeJS.Dict<string | undefined> = process.env,
): Promise<LoadedProxyPool> {
  const file = proxyPoolFilePath(dataDir);
  let fileExists = false;
  try {
    await readFile(file);
    fileExists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(PROXY_POOL_UNREADABLE);
  }
  if (fileExists) {
    if (!key) throw new Error(PROXY_POOL_UNREADABLE);
    return { entries: await readProxyPoolFile(file, key), source: "file" };
  }
  const fromEnv = resolveProxyPoolFromEnv(env);
  if (fromEnv.ok) return { entries: fromEnv.entries, source: fromEnv.source };
  if ("error" in fromEnv) throw new Error(fromEnv.error);
  throw new Error(PROXY_POOL_MISSING);
}

/**
 * Puertos ocupados según los `.bin` legibles. Un `.bin` ilegible no cuenta como
 * libre: si no hay reserva de esa cuenta, se lanza un error claro. La unicidad
 * entre procesos la garantiza la reserva `wx` en `data/proxies/ports/`.
 */
export async function occupiedProxyServers(dataDir: string, key: Buffer): Promise<Map<string, string>> {
  const occupied = new Map<string, string>();
  const dir = path.join(dataDir, "proxies");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return occupied;
    throw error;
  }
  for (const name of names) {
    if (!name.endsWith(".bin")) continue;
    const file = path.join(dir, name);
    const accountId = name.slice(0, -4);
    const proxy = await readAccountProxy(file, key);
    if (proxy) {
      const serverKey = proxyServerKey(proxy.server);
      const owner = isAccountId(accountId) ? accountId : `fichero:${name}`;
      if (!occupied.has(serverKey)) occupied.set(serverKey, owner);
      continue;
    }
    if (isAccountId(accountId) && await accountHasReservation(dataDir, accountId)) continue;
    throw new Error(PROXY_BIN_UNREADABLE);
  }
  return occupied;
}

export function firstFreeProxy(
  pool: readonly AccountProxy[],
  occupied: Map<string, string>,
): AccountProxy | null {
  for (const entry of pool) {
    if (!occupied.has(proxyServerKey(entry.server))) return entry;
  }
  return null;
}

export async function saveAccountProxyExclusive(options: {
  dataDir: string;
  key: Buffer;
  accountId: string;
  proxy: unknown | null;
}): Promise<AccountProxy | null> {
  return enqueueProxyWrite(async () => {
    const accountId = assertAccountId(options.accountId);
    const file = path.join(options.dataDir, "proxies", `${accountId}.bin`);
    if (options.proxy == null) {
      const previous = await readAccountProxy(file, options.key);
      await removeAccountProxy(file);
      await releaseAccountReservations(options.dataDir, accountId, previous?.server);
      return null;
    }
    const parsed = parseAccountProxy(options.proxy);
    const previous = await readAccountProxy(file, options.key);
    const occupied = await occupiedProxyServers(options.dataDir, options.key);
    const serverKey = proxyServerKey(parsed.server);
    const owner = occupied.get(serverKey);
    if (owner && owner !== accountId) throw new Error(PROXY_IN_USE);
    const reserved = await reservePort(options.dataDir, parsed.server, accountId);
    if (!reserved) throw new Error(PROXY_IN_USE);
    if (previous && proxyServerKey(previous.server) !== serverKey) {
      await releaseAccountReservations(options.dataDir, accountId, previous.server);
    }
    await writeAccountProxy(file, parsed, options.key);
    return parsed;
  });
}

/** Si la cuenta ya tiene un .bin legible, lo deja. Si no, escribe el primer proxy libre. */
export async function assignFreeProxy(options: {
  dataDir: string;
  key: Buffer;
  accountId: string;
  env?: NodeJS.Dict<string | undefined>;
}): Promise<{ proxy: AccountProxy; created: boolean }> {
  return enqueueProxyWrite(async () => {
    const accountId = assertAccountId(options.accountId);
    const file = path.join(options.dataDir, "proxies", `${accountId}.bin`);
    const existing = await readExistingAccountProxy(file, options.key);
    if (existing) return { proxy: existing, created: false };
    const pool = await loadProxyPool(options.dataDir, options.key, options.env ?? process.env);
    const occupied = await occupiedProxyServers(options.dataDir, options.key);
    for (const entry of pool.entries) {
      const serverKey = proxyServerKey(entry.server);
      const owner = occupied.get(serverKey);
      if (owner && owner !== accountId) continue;
      const reserved = await reservePort(options.dataDir, entry.server, accountId);
      if (!reserved) continue;
      try {
        await writeAccountProxy(file, entry, options.key);
        return { proxy: entry, created: true };
      } catch (error) {
        await releaseAccountReservations(options.dataDir, accountId, entry.server);
        throw error;
      }
    }
    throw new Error(PROXY_NONE_FREE);
  });
}

/**
 * Al arrancar: crea reservas `wx` para cada `.bin` legible (migración de
 * cuentas anteriores) y borra reservas huérfanas. No se borra una reserva
 * si su cuenta está en `knownAccountIds` (una asignación en curso de una
 * cuenta viva), ni si el fichero es más reciente que `PROXY_RESERVE_GRACE_MS`.
 * Solo se barre si no hay `.bin`, la cuenta no está en el almacén (o no se
 * pasó la lista) y la reserva ya no es reciente.
 */
export async function reconcileProxyReservations(options: {
  dataDir: string;
  key: Buffer | null;
  knownAccountIds?: Iterable<string>;
  now?: () => number;
}): Promise<{ migrated: number; swept: number; unreserved: number }> {
  return enqueueProxyWrite(async () => {
    let migrated = 0;
    let swept = 0;
    let unreserved = 0;
    const known = options.knownAccountIds ? new Set(options.knownAccountIds) : null;
    const proxiesDir = path.join(options.dataDir, "proxies");
    if (options.key) {
      let names: string[] = [];
      try {
        names = await readdir(proxiesDir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      for (const name of names) {
        if (!name.endsWith(".bin")) continue;
        const accountId = name.slice(0, -4);
        if (!isAccountId(accountId)) continue;
        const proxy = await readAccountProxy(path.join(proxiesDir, name), options.key);
        if (!proxy) continue;
        const file = reservationPath(options.dataDir, proxyServerKey(proxy.server));
        let owner = "";
        try {
          owner = (await readFile(file, "utf8")).trim();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (owner === accountId) continue;
        if (owner) {
          unreserved += 1;
          continue;
        }
        const reserved = await reservePort(options.dataDir, proxy.server, accountId);
        if (reserved) migrated += 1;
        else unreserved += 1;
      }
      if (unreserved > 0) {
        console.info(`[fanlink:proxy] migracion bins_sin_reserva=${unreserved} motivo=puerto-duplicado`);
      }
    }
    const portsDir = path.join(options.dataDir, PROXY_PORT_RESERVE_DIR);
    let reserves: string[] = [];
    try {
      reserves = await readdir(portsDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { migrated, swept, unreserved };
      throw error;
    }
    const now = options.now?.() ?? Date.now();
    for (const name of reserves) {
      const file = path.join(portsDir, name);
      let owner = "";
      try {
        owner = (await readFile(file, "utf8")).trim();
      } catch {
        continue;
      }
      const bin = path.join(proxiesDir, `${owner}.bin`);
      let hasBin = false;
      try {
        await readFile(bin);
        hasBin = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (hasBin) continue;
      if (known && owner && known.has(owner)) continue;
      try {
        const age = now - (await stat(file)).mtimeMs;
        if (age < PROXY_RESERVE_GRACE_MS) continue;
      } catch {
        continue;
      }
      await unlink(file).catch(() => undefined);
      swept += 1;
    }
    return { migrated, swept, unreserved };
  });
}

/** Quita las reservas de `data/proxies/ports` de esas cuentas. Lo usa también el borrado. */
export async function releaseAccountReservations(dataDir: string, accountId: string, server?: string | null): Promise<void> {
  if (server) {
    await unlink(reservationPath(dataDir, proxyServerKey(server))).catch(() => undefined);
  }
  const dir = path.join(dataDir, PROXY_PORT_RESERVE_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    let owner = "";
    try {
      owner = (await readFile(file, "utf8")).trim();
    } catch {
      continue;
    }
    if (owner !== accountId) continue;
    await unlink(file).catch(() => undefined);
  }
}


async function accountHasReservation(dataDir: string, accountId: string): Promise<boolean> {
  const dir = path.join(dataDir, PROXY_PORT_RESERVE_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  for (const name of names) {
    try {
      if ((await readFile(path.join(dir, name), "utf8")).trim() === accountId) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function enqueueProxyWrite<T>(fn: () => Promise<T>): Promise<T> {
  const holder = globalThis as QueueHolder;
  const previous = holder[WRITE_QUEUE_KEY] ?? Promise.resolve();
  const run = previous.then(fn, fn);
  holder[WRITE_QUEUE_KEY] = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readExistingAccountProxy(file: string, key: Buffer): Promise<AccountProxy | null> {
  try {
    await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(PROXY_ACCOUNT_UNREADABLE);
  }
  const proxy = await readAccountProxy(file, key);
  if (!proxy) throw new Error(PROXY_ACCOUNT_UNREADABLE);
  return proxy;
}

async function reservePort(
  dataDir: string,
  server: string,
  accountId: string,
): Promise<boolean> {
  const serverKey = proxyServerKey(server);
  const file = reservationPath(dataDir, serverKey);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    const handle = await open(file, "wx");
    try {
      await handle.writeFile(accountId, "utf8");
    } finally {
      await handle.close();
    }
    await chmod(file, 0o600).catch(() => undefined);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let owner = "";
    try {
      owner = (await readFile(file, "utf8")).trim();
    } catch {
      return false;
    }
    return owner === accountId;
  }
}

function normalizeProxyHost(host: string): string {
  return LOOPBACK.has(host) ? "127.0.0.1" : host;
}

function fallbackServerKey(server: string): string {
  try {
    return proxyServerKey(server);
  } catch {
    return server.toLowerCase();
  }
}

function defaultPort(protocol: string): string {
  if (protocol === "https:") return "443";
  if (protocol === "http:") return "80";
  if (protocol === "socks5:") return "1080";
  return "";
}

function isAccountId(value: string): boolean {
  try {
    assertAccountId(value);
    return true;
  } catch {
    return false;
  }
}

const MAX_POOL_PORTS = 2048;

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** Lista (`10001,10003`) o rangos inclusivos (`10001-10010`), separados por comas o espacios. */
function parsePortList(raw: string): number[] {
  const ports: number[] = [];
  const seen = new Set<number>();
  const add = (port: number) => {
    if (!validPort(port)) throw new Error(PROXY_POOL_INVALID);
    if (seen.has(port)) return;
    seen.add(port);
    ports.push(port);
    if (ports.length > MAX_POOL_PORTS) throw new Error(PROXY_POOL_INVALID);
  };
  for (const part of raw.split(/[,\s]+/)) {
    if (!part) continue;
    const range = /^([0-9]{1,5})-([0-9]{1,5})$/.exec(part);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (!validPort(start) || !validPort(end) || start > end) throw new Error(PROXY_POOL_INVALID);
      for (let port = start; port <= end; port += 1) add(port);
      continue;
    }
    if (!/^[0-9]{1,5}$/.test(part)) throw new Error(PROXY_POOL_INVALID);
    add(Number(part));
  }
  return ports;
}

function hostWithoutPort(url: URL): string {
  return url.hostname.includes(":") ? `[${url.hostname}]` : url.hostname;
}
