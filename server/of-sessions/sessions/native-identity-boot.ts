import { execFile } from "node:child_process";
import { probeBrowserIdentity } from "./browser-factory.ts";
import {
  configureNativeIdentity,
  loadStoredNativeUserAgent,
  nativeIdentityEnabled,
  nativeUserAgentKnown,
  normalizeChromeVersion,
  readStoredIdentity,
  rememberNativeUserAgent,
} from "./native-identity.ts";

/** Ruta de Google Chrome estable en la imagen (la que usa Playwright con channel=chrome en Linux). */
export const CHROME_STABLE_BINARY = "/opt/google/chrome/chrome";
/** Reintentos de la lectura si falla al arrancar: 5 s, 15 s, 1 min y luego cada 5 min. */
export const IDENTITY_RETRY_MS = [5_000, 15_000, 60_000, 300_000] as const;

export type IdentityBootDeps = {
  env?: NodeJS.ProcessEnv;
  probe?: () => Promise<{ userAgent: string; version: string | null }>;
  binaryVersion?: () => Promise<string | null>;
  schedule?: (run: () => void, ms: number) => void;
  log?: (line: string) => void;
};

/** `chrome --version` sin abrir el navegador. Null si no se puede leer. */
export function readChromeBinaryVersion(binary = process.env.FANLINK_CHROME_BINARY?.trim() || CHROME_STABLE_BINARY): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(binary, ["--version"], { timeout: 5_000 }, (error, stdout) => {
      resolve(error ? null : normalizeChromeVersion(String(stdout)));
    });
  });
}

/** Nombre del error, sin mensaje (puede llevar rutas o argumentos). */
function errorName(error: unknown): string {
  if (!(error instanceof Error)) return "desconocido";
  if (/agotada/.test(error.message)) return "tiempo-agotado";
  return error.name || "Error";
}

/**
 * Arranque con identidad nativa, antes de sync, sonda y peticiones internas:
 * 1) carga el UA guardado si es de este mismo binario;
 * 2) abre un Chrome sin cuenta en about:blank, lee el UA real y lo guarda.
 * Si la lectura falla no rompe el arranque: log y reintentos en segundo plano.
 * Mientras no haya UA, las peticiones de Node esperan (awaitNativeUserAgent).
 */
export async function bootNativeIdentity(dataDir: string, deps: IdentityBootDeps = {}): Promise<"mac" | "leido" | "cargado" | "pendiente"> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.info;
  if (!nativeIdentityEnabled(env)) return "mac";
  const probe = deps.probe ?? (() => probeBrowserIdentity());
  const schedule = deps.schedule ?? ((run: () => void, ms: number) => {
    setTimeout(run, ms).unref?.();
  });
  const binary = await (deps.binaryVersion ?? (() => readChromeBinaryVersion()))().catch(() => null);
  configureNativeIdentity({ dataDir, chromeVersion: binary });
  const previous = await readStoredIdentity(dataDir).catch(() => null);
  const loaded = await loadStoredNativeUserAgent(dataDir, binary).catch(() => "sin-fichero" as const);
  log(`[fanlink:navegador] identidad=nativa fichero=${loaded} binario=${binary ?? "desconocido"}`);
  if (loaded === "otra-version" && previous) {
    // Otro Chrome en la imagen (p. ej. un --build que rehízo la capa de apt): cambian UA, client hints y WebGL.
    log(`[fanlink:navegador] AVISO chrome-version=cambia antes=${previous.chromeVersion} ahora=${binary ?? "desconocido"} huella=cambia-con-la-version`);
  }
  const attempt = async (index: number): Promise<boolean> => {
    try {
      const read = await probe();
      rememberNativeUserAgent(read.userAgent, read.version ?? binary);
      if (!nativeUserAgentKnown()) throw new Error("ua-no-valido");
      log(`[fanlink:navegador] identidad=nativa lectura=ok intento=${index + 1}`);
      return true;
    } catch (error) {
      const wait = IDENTITY_RETRY_MS[Math.min(index, IDENTITY_RETRY_MS.length - 1)];
      log(`[fanlink:navegador] identidad=nativa lectura=fallo intento=${index + 1} motivo=${errorName(error)} reintento=${Math.round(wait / 1000)}s`);
      schedule(() => void attempt(index + 1), wait);
      return false;
    }
  };
  const ok = await attempt(0);
  if (ok) return "leido";
  return loaded === "cargado" ? "cargado" : "pendiente";
}

/**
 * Sondas por línea de comandos (otro proceso, sin la app): toman el UA nativo
 * del fichero si es de este mismo binario. Si no lo hay, fallan con un error
 * claro en vez de salir con el UA del Mac.
 */
export async function ensureNativeIdentityForCli(
  dataDir: string,
  deps: { env?: NodeJS.ProcessEnv; binaryVersion?: () => Promise<string | null> } = {},
): Promise<void> {
  const env = deps.env ?? process.env;
  if (!nativeIdentityEnabled(env) || nativeUserAgentKnown()) return;
  const binary = await (deps.binaryVersion ?? (() => readChromeBinaryVersion()))().catch(() => null);
  configureNativeIdentity({ dataDir, chromeVersion: binary });
  const loaded = await loadStoredNativeUserAgent(dataDir, binary).catch(() => "sin-fichero" as const);
  if (loaded !== "cargado") {
    throw new Error(`No hay UA nativo guardado de este Chrome (${loaded}). Arranca la app, que lo lee al iniciar, y repite la sonda.`);
  }
}
