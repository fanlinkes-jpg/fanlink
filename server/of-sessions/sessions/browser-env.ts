import { accessSync, constants, mkdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";

/**
 * Chrome en Linux escribe en $HOME (o $XDG_CONFIG_HOME / $XDG_CACHE_HOME):
 * la base de datos de crashpad (`~/.config/google-chrome/Crash Reports`),
 * NSS (`~/.local/share/pki/nssdb`) y la caché de fontconfig. Si $HOME no es
 * escribible —el entrypoint baja a pwuser con setpriv, que deja HOME=/root—,
 * crashpad sale con "--database is required" y Chrome puede morir con SIGTRAP.
 * En el Mac, o con un HOME escribible, no se toca nada.
 */
export type BrowserEnvDeps = {
  platform: NodeJS.Platform;
  writable: (dir: string) => boolean;
  homedir: () => string;
  tmp: () => string;
  uid: () => number;
  ensure: (dir: string) => void;
};

function isWritable(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const defaultDeps = (): BrowserEnvDeps => ({
  platform: process.platform,
  writable: isWritable,
  homedir: () => {
    try {
      return userInfo().homedir;
    } catch {
      return "";
    }
  },
  tmp: tmpdir,
  uid: () => (typeof process.getuid === "function" ? process.getuid() : -1),
  ensure: (dir) => mkdirSync(dir, { recursive: true, mode: 0o700 }),
});

export type BrowserEnvFix = {
  /** Entorno para Playwright, o undefined si no hace falta cambiar nada. */
  env?: NodeJS.ProcessEnv;
  home: string;
  homeWritable: boolean;
  fixed: string;
};

export function browserEnvFix(env: NodeJS.ProcessEnv = process.env, deps: BrowserEnvDeps = defaultDeps()): BrowserEnvFix {
  const home = env.HOME ?? "";
  const homeWritable = home !== "" && deps.writable(home);
  if (deps.platform !== "linux") return { home, homeWritable, fixed: "no" };
  const changes: NodeJS.ProcessEnv = {};
  const notes: string[] = [];
  if (!homeWritable) {
    const own = deps.homedir();
    let target = own && own !== home && deps.writable(own) ? own : "";
    if (!target) {
      target = path.join(deps.tmp(), `fanlink-home-${deps.uid()}`);
      try {
        deps.ensure(target);
      } catch {
        target = "";
      }
    }
    if (target) {
      changes.HOME = target;
      notes.push(`HOME=${target}`);
    }
  }
  for (const key of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"] as const) {
    const value = env[key];
    if (value && !deps.writable(value)) {
      changes[key] = undefined;
      notes.push(`${key}=sin-definir`);
    }
  }
  if (notes.length === 0) return { home, homeWritable, fixed: "no" };
  const next: NodeJS.ProcessEnv = { ...env, ...changes };
  for (const [key, value] of Object.entries(changes)) if (value === undefined) delete next[key];
  return { env: next, home, homeWritable, fixed: notes.join(",") };
}

/** HOME y XDG efectivos para el log. Son rutas, no secretos. */
export function browserEnvSummary(env: NodeJS.ProcessEnv, deps: Pick<BrowserEnvDeps, "writable" | "uid"> = defaultDeps()): string {
  const home = env.HOME ?? "";
  const show = (key: string) => `${key.toLowerCase()}=${env[key] ?? "sin-definir"}`;
  return [
    `uid=${deps.uid()}`,
    `home=${home || "sin-definir"}`,
    `home-escribible=${home && deps.writable(home) ? "si" : "no"}`,
    show("XDG_CONFIG_HOME"),
    show("XDG_CACHE_HOME"),
    show("XDG_RUNTIME_DIR"),
    `display=${env.DISPLAY ?? "sin-definir"}`,
  ].join(" ");
}
