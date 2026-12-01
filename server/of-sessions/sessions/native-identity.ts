/**
 * Identidad del navegador en el servidor.
 *
 * Con Chrome estable (FANLINK_BROWSER_CHANNEL=chrome) el navegador va con su
 * identidad real: UA, navigator.platform, userAgentData y Sec-CH-UA del binario
 * (Chrome Linux). Las peticiones de Node (api2 firmada, sonda, miniaturas,
 * medios, HLS) usan ese mismo UA, leído del propio Chrome.
 *
 * Mientras no se ha leído, esas peticiones esperan (awaitNativeUserAgent) y,
 * si se agota la espera, fallan con NativeUserAgentUnavailableError. En modo
 * nativo nunca salen con el UA fijo del Mac.
 *
 * El UA leído se guarda en <dataDir>/browser-identity.json (0600, escritura
 * atómica) con la versión del binario y la fecha. Al arrancar solo se acepta
 * si la versión guardada coincide con la del Chrome instalado.
 * FANLINK_BROWSER_IDENTITY=mac vuelve a la huella fija del Mac.
 */
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { BROWSER_FINGERPRINT, nativeIdentityEnabled } from "./browser-factory.ts";

export { nativeIdentityEnabled };

export const IDENTITY_FILE = "browser-identity.json";
/** Cuánto espera una petición de Node a que se lea el UA nativo. */
export const NATIVE_UA_WAIT_MS = 60_000;

export class NativeUserAgentUnavailableError extends Error {
  constructor(waitedMs: number) {
    super(`UA nativo de Chrome aún sin leer tras ${Math.round(waitedMs / 1000)} s: la petición no sale con otra huella.`);
    this.name = "NativeUserAgentUnavailableError";
  }
}

export type StoredIdentity = { userAgent: string; chromeVersion: string; savedAt: string };

let nativeUserAgent: string | null = null;
let chromeVersion: string | null = null;
let storeDir: string | null = null;
let waiters: Array<(ua: string) => void> = [];
let writeChain: Promise<void> = Promise.resolve();

/** UA de navegador de escritorio, nunca HeadlessChrome. */
export function validNativeUserAgent(value: string): boolean {
  const ua = value.trim();
  return ua.startsWith("Mozilla/5.0") && !/HeadlessChrome/i.test(ua) && /Chrome\/\d+/.test(ua) && ua.length <= 400;
}

/** "Google Chrome 158.0.8127.88" o "158.0.8127.88" → "158.0.8127.88". */
export function normalizeChromeVersion(raw: string | null | undefined): string | null {
  const match = /(\d+\.\d+\.\d+\.\d+)/.exec(raw ?? "");
  return match ? match[1] : null;
}

/** Directorio de datos y versión del binario: activa la persistencia. */
export function configureNativeIdentity(input: { dataDir: string; chromeVersion?: string | null }): void {
  storeDir = input.dataDir;
  const version = normalizeChromeVersion(input.chromeVersion);
  if (version) chromeVersion = version;
}

export function nativeIdentityFile(dataDir: string): string {
  return path.join(dataDir, IDENTITY_FILE);
}

/** Escritura atómica (tmp + rename) con permisos 0600. Solo UA, versión y fecha. */
export async function writeStoredIdentity(dataDir: string, identity: StoredIdentity): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const target = nativeIdentityFile(dataDir);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  const body = JSON.stringify({ userAgent: identity.userAgent, chromeVersion: identity.chromeVersion, savedAt: identity.savedAt }, null, 2);
  try {
    await writeFile(tmp, `${body}\n`, { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readStoredIdentity(dataDir: string): Promise<StoredIdentity | null> {
  let raw: string;
  try {
    raw = await readFile(nativeIdentityFile(dataDir), "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const userAgent = typeof parsed.userAgent === "string" ? parsed.userAgent.trim() : "";
    const version = normalizeChromeVersion(typeof parsed.chromeVersion === "string" ? parsed.chromeVersion : null);
    const savedAt = typeof parsed.savedAt === "string" ? parsed.savedAt : "";
    if (!validNativeUserAgent(userAgent) || !version) return null;
    return { userAgent, chromeVersion: version, savedAt };
  } catch {
    return null;
  }
}

/**
 * Carga el UA guardado si es de este mismo binario. Si la versión no cuadra
 * (Chrome actualizado) o no se sabe la del binario, se descarta y se espera
 * a la lectura del arranque.
 */
export async function loadStoredNativeUserAgent(dataDir: string, binaryVersion: string | null): Promise<"cargado" | "sin-fichero" | "otra-version" | "sin-version"> {
  const stored = await readStoredIdentity(dataDir);
  if (!stored) return "sin-fichero";
  const current = normalizeChromeVersion(binaryVersion);
  if (!current) return "sin-version";
  if (stored.chromeVersion !== current) {
    await rm(nativeIdentityFile(dataDir), { force: true }).catch(() => undefined);
    return "otra-version";
  }
  chromeVersion = current;
  setNativeUserAgent(stored.userAgent, "fichero");
  return "cargado";
}

function setNativeUserAgent(value: string, source: string): boolean {
  if (!validNativeUserAgent(value)) return false;
  const ua = value.trim();
  if (ua !== nativeUserAgent) console.info(`[fanlink:navegador] identidad=nativa origen=${source} ua=${ua}`);
  nativeUserAgent = ua;
  const pending = waiters;
  waiters = [];
  for (const resolve of pending) resolve(ua);
  return true;
}

/** Guarda el UA real que dio el navegador (navigator.userAgent sin override) y lo persiste. */
export function rememberNativeUserAgent(userAgent: string, version?: string | null): void {
  const normalized = normalizeChromeVersion(version);
  if (normalized) chromeVersion = normalized;
  const before = nativeUserAgent;
  if (!setNativeUserAgent(userAgent, "navegador")) return;
  const dir = storeDir;
  const ver = chromeVersion;
  if (!dir || !ver || (before === nativeUserAgent && !normalized)) return;
  const identity: StoredIdentity = { userAgent: userAgent.trim(), chromeVersion: ver, savedAt: new Date().toISOString() };
  writeChain = writeChain
    .then(() => writeStoredIdentity(dir, identity))
    .catch((error: unknown) => {
      console.info(`[fanlink:navegador] identidad=nativa guardar=fallo motivo=${error instanceof Error ? error.name : "desconocido"}`);
    });
}

/** Para tests: espera a que acabe la escritura en curso. */
export function flushNativeIdentityWrites(): Promise<void> {
  return writeChain;
}

export function nativeUserAgentKnown(): boolean {
  return nativeUserAgent != null;
}

export function resetNativeUserAgent(): void {
  nativeUserAgent = null;
  chromeVersion = null;
  storeDir = null;
  waiters = [];
  writeChain = Promise.resolve();
}

/**
 * Espera al UA nativo. Con identidad Mac vuelve al instante. En modo nativo,
 * si no llega en `timeoutMs`, lanza NativeUserAgentUnavailableError.
 */
export async function awaitNativeUserAgent(options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  const env = options.env ?? process.env;
  if (!nativeIdentityEnabled(env) || nativeUserAgent) return;
  const timeoutMs = options.timeoutMs ?? NATIVE_UA_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolver: ((ua: string) => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      resolver = () => resolve();
      waiters.push(resolver);
      timer = setTimeout(() => reject(new NativeUserAgentUnavailableError(timeoutMs)), timeoutMs);
      timer.unref?.();
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (resolver) waiters = waiters.filter((item) => item !== resolver);
  }
}

/**
 * UA para las peticiones de Node. En modo nativo sin UA leído lanza el error:
 * nunca devuelve el UA del Mac. Llamar antes a awaitNativeUserAgent.
 */
export function effectiveUserAgent(env: NodeJS.ProcessEnv = process.env): string {
  if (!nativeIdentityEnabled(env)) return BROWSER_FINGERPRINT.userAgent;
  if (nativeUserAgent) return nativeUserAgent;
  throw new NativeUserAgentUnavailableError(0);
}
