import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptBytes, encryptBytes } from "./crypto.ts";
import { parseAccountProxy, readAccountProxy, removeAccountProxy, uniqueTmpPath, writeAccountProxy, type AccountProxy } from "./proxy.ts";
import { assertAccountId } from "./types.ts";

/** Inventario cifrado en el data dir. Fuera del repo. */
export const PROXY_POOL_FILENAME = "proxy-pool.bin";

export const PROXY_POOL_MISSING = "No hay un inventario de proxies en el servidor.";
export const PROXY_POOL_UNREADABLE = "El inventario de proxies no se puede leer.";
export const PROXY_POOL_INVALID = "El inventario de proxies no es válido.";
export const PROXY_NONE_FREE = "No quedan IPs dedicadas libres en el servidor.";
export const PROXY_IN_USE = "Ese proxy ya está asignado a otra cuenta.";
export const PROXY_ACCOUNT_UNREADABLE = "El proxy de esta cuenta no se puede leer.";

export type ProxyPoolSource = "file" | "env-ports";

export type LoadedProxyPool = {
  entries: AccountProxy[];
  source: ProxyPoolSource;
};

/** Clave de unicidad: esquema + host + puerto, sin usuario ni contraseña. */
export function proxyServerKey(server: string): string {
  const url = new URL(server);
  return `${url.protocol}//${url.host}`.toLowerCase();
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
    const key = proxyServerKey(parsed.server);
    if (seen.has(key)) continue;
    seen.add(key);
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

export async function occupiedProxyServers(dataDir: string, key: Buffer): Promise<Map<string, string>> {
  const dir = path.join(dataDir, "proxies");
  const occupied = new Map<string, string>();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return occupied;
    throw error;
  }
  for (const name of names) {
    if (!name.endsWith(".bin")) continue;
    const accountId = name.slice(0, -4);
    try {
      assertAccountId(accountId);
    } catch {
      continue;
    }
    const proxy = await readAccountProxy(path.join(dir, name), key);
    if (!proxy) continue;
    const serverKey = proxyServerKey(proxy.server);
    if (!occupied.has(serverKey)) occupied.set(serverKey, accountId);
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
      await removeAccountProxy(file);
      return null;
    }
    const parsed = parseAccountProxy(options.proxy);
    const occupied = await occupiedProxyServers(options.dataDir, options.key);
    const owner = occupied.get(proxyServerKey(parsed.server));
    if (owner && owner !== accountId) throw new Error(PROXY_IN_USE);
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
    const free = firstFreeProxy(pool.entries, occupied);
    if (!free) throw new Error(PROXY_NONE_FREE);
    await writeAccountProxy(file, free, options.key);
    return { proxy: free, created: true };
  });
}

let writeQueue: Promise<unknown> = Promise.resolve();

function enqueueProxyWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(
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
