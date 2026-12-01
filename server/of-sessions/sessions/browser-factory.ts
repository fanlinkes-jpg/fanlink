import { chromium, type BrowserContext } from "playwright";
import type { LiveLaunchMode } from "../live/headless.ts";
import path from "node:path";
import { messages } from "../messages.ts";
import { releaseStaleProfileLock } from "./profile-lock.ts";
import { chromeLaunchErrorSummary, launchFlagNames } from "./launch-log.ts";
import { browserEnvFix, browserEnvSummary } from "./browser-env.ts";
import { markProfileCleanExit } from "./profile-prefs.ts";

export { chromeLaunchErrorSummary, redactLaunchText } from "./launch-log.ts";

/**
 * La misma huella en Conectar, Comprobar, Sincronizar y Chats.
 * OnlyFans ata la sesión al perfil: un Chromium nuevo, headless o con otro
 * user agent, recibe users/me de invitado aunque las cookies sigan guardadas.
 */

/**
 * `screen` del contexto Playwright: mayor que el viewport para que
 * `window.outer` no rebase la pantalla (medido: outer 1448x1031 con
 * screen 1440x900). Xvfb debe ser al menos igual de grande.
 */
export const DISPLAY_SIZE = { width: 1920, height: 1080 } as const;

/**
 * Locale y zona horaria del contexto. Por defecto es-ES / Europe/Madrid.
 * Deben cuadrar con el país de la IP del proxy (sin comprobar: no se deduce
 * de la IP). FANLINK_BROWSER_LOCALE, FANLINK_BROWSER_TIMEZONE y
 * FANLINK_BROWSER_ACCEPT_LANGUAGE lo dejan configurable por cuenta del servidor.
 */
export function browserLocale(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.FANLINK_BROWSER_LOCALE?.trim();
  return raw && raw.length <= 32 ? raw : "es-ES";
}

export function browserTimezone(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.FANLINK_BROWSER_TIMEZONE?.trim();
  return raw && raw.length <= 64 ? raw : "Europe/Madrid";
}

const ACCEPT_LANGUAGE_ITEM = /^(?:[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*|\*)(?:;q=(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?))?$/;
export const DEFAULT_ACCEPT_LANGUAGE = "es-ES,es;q=0.9";

/**
 * Accept-Language de las pestañas (FANLINK_BROWSER_ACCEPT_LANGUAGE, por defecto
 * «es-ES,es;q=0.9»). Solo vale una lista de idiomas con q opcional; si el valor
 * no tiene esa forma se usa el de por defecto. Playwright no deja fijarla con
 * `extraHTTPHeaders` (`locale` la pisa con «es-ES»): se aplica por pestaña con
 * `Emulation.setUserAgentOverride` (page-fingerprint.ts).
 */
export function browserAcceptLanguage(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.FANLINK_BROWSER_ACCEPT_LANGUAGE?.trim();
  if (!raw || raw.length > 80) return DEFAULT_ACCEPT_LANGUAGE;
  const items = raw.split(",").map((item) => item.trim());
  return items.length > 0 && items.every((item) => ACCEPT_LANGUAGE_ITEM.test(item)) ? items.join(",") : DEFAULT_ACCEPT_LANGUAGE;
}

/**
 * Chrome construye la cabecera él mismo a partir de la lista de idiomas (añade
 * «;q=0.9» al segundo, etc.). Si el override CDP lleva ya los q, salen duplicados
 * («es-ES,es;q=0.9;q=0.9»). Aquí se pasa solo la lista: «es-ES,es».
 */
export function acceptLanguageList(header: string): string {
  return header
    .split(",")
    .map((item) => item.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join(",");
}

export const BROWSER_FINGERPRINT = {
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  viewport: { width: 1440, height: 900 },
  screen: DISPLAY_SIZE,
  locale: "es-ES",
  timezoneId: "Europe/Madrid",
} as const;

export type BrowserProxy = { server: string; username?: string; password?: string };

export interface ManagedBrowser {
  newContext(options: { storageState: string; proxy?: BrowserProxy | null }): Promise<BrowserContext>;
  close(): Promise<void>;
}

export interface PersistentLaunchOptions {
  headless: boolean;
  proxy?: BrowserProxy | null;
  /**
   * Vista nativa. `offscreen` es el Chromium de Conectar con la ventana fuera
   * de la pantalla. `headless` usa `--headless=new` (no el shell). `window`
   * la muestra. Playwright 1.64 con `headless: true` arranca otro binario.
   */
  live?: LiveLaunchMode;
  /** `--start-minimized`. La sala vuelve a minimizar tras cargar, por si macOS la restaura. */
  minimized?: boolean;
  /** Google Chrome estable, para Widevine. No se combina con executablePath. */
  channel?: "chrome";
  executablePath?: string;
  /** "mac" fuerza la huella fija del Mac también con Chrome estable. Por defecto, la de FANLINK_BROWSER_IDENTITY. */
  identity?: "native" | "mac";
}

/**
 * Playwright lanza Google Chrome estable cuando FANLINK_BROWSER_CHANNEL=chrome.
 * En el contenedor va por defecto. En el Mac no se define, para no cambiar el arranque ni la huella.
 */
export function browserChannel(env: NodeJS.ProcessEnv = process.env): "chrome" | undefined {
  return env.FANLINK_BROWSER_CHANNEL?.trim().toLowerCase() === "chrome" ? "chrome" : undefined;
}

/**
 * Chrome estable en el servidor va con su identidad real (UA, platform y client
 * hints del binario Linux). Fingir el Mac/131 en un Chrome Linux más nuevo deja
 * WebGL, fuentes, APIs y los iframes de captcha diciendo otra cosa.
 * FANLINK_BROWSER_IDENTITY=mac vuelve a la huella fija del Mac.
 */
export function nativeIdentityEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FANLINK_BROWSER_IDENTITY?.trim().toLowerCase() === "mac") return false;
  return browserChannel(env) === "chrome";
}

/**
 * Playwright pone `--no-sandbox` salvo que se pida `chromiumSandbox: true`.
 * En el contenedor FANLINK_CHROME_SANDBOX=true (Dockerfile/compose) activa el sandbox
 * de Chrome; necesita deploy/seccomp/chrome.json y deploy/apparmor/fanlink-chrome en el host.
 * En el Mac no se define: el arranque y la huella no cambian.
 */
export function chromeSandboxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FANLINK_CHROME_SANDBOX?.trim().toLowerCase() === "true";
}

/**
 * Apaga navigator.webdriver (Playwright 1.64 no pasa `--enable-automation`;
 * lo activa `--remote-debugging-pipe` si falta este flag). Va en login,
 * lecturas, supervisor, vista, launch() y la sonda de identidad.
 */
export const ACCOUNT_BASE_ARGS = ["--disable-blink-features=AutomationControlled"] as const;

/** Alias histórico de la vista: la misma base que el resto de contextos. */
export const LIVE_BASE_ARGS = ACCOUNT_BASE_ARGS;

/**
 * Playwright mete `--disable-component-update`, que deja Widevine sin componente.
 * Se ignora solo en la vista. `--enable-automation` no lo pasa 1.64; se ignora por si acaso.
 */
export const LIVE_IGNORED_DEFAULT_ARGS = ["--enable-automation", "--disable-component-update"] as const;

/** Chromium completo, sin el shell. */
export const LIVE_HEADLESS_ARGS = ["--headless=new", ...LIVE_BASE_ARGS] as const;

/** La ventana real. Misma huella que Conectar, más el arranque minimizado. */
export const LIVE_WINDOW_ARGS = ["--start-minimized", ...LIVE_BASE_ARGS] as const;

export function persistentContextLaunchOptions(options: PersistentLaunchOptions, env: NodeJS.ProcessEnv = process.env): {
  headless: boolean;
  ignoreDefaultArgs?: string[];
  args?: string[];
  userAgent?: string;
  viewport: { width: number; height: number };
  screen: { width: number; height: number };
  locale: string;
  timezoneId: string;
  proxy?: BrowserProxy;
  channel?: "chrome";
  executablePath?: string;
  chromiumSandbox?: true;
} {
  const useChrome = options.channel === "chrome" && !options.executablePath;
  // Chrome estable va con su identidad real (salvo FANLINK_BROWSER_IDENTITY=mac) y nunca con --headless=new (dispara el reto de OnlyFans).
  const native = useChrome && options.identity !== "mac";
  // En el contenedor hay Xvfb (DISPLAY=:99); en un Mac este canal no se activa solo.
  const live = useChrome && options.live === "headless" ? "offscreen" : options.live;
  const isLive = live === "headless" || live === "offscreen" || live === "window";
  const windowArgs = options.minimized === false ? [...LIVE_BASE_ARGS] : [...LIVE_WINDOW_ARGS];
  const args = live === "headless" ? LIVE_HEADLESS_ARGS : isLive ? windowArgs : [...ACCOUNT_BASE_ARGS];
  return {
    headless: useChrome ? false : isLive ? false : options.headless,
    // AutomationControlled en todos los modos. ignoreDefaultArgs solo en la vista (Widevine).
    ...(isLive ? { ignoreDefaultArgs: [...LIVE_IGNORED_DEFAULT_ARGS] } : {}),
    args: [...args],
    // Chromium de Playwright y el Mac: huella fija. Chrome estable: UA nativo, sin override.
    ...(native ? {} : { userAgent: BROWSER_FINGERPRINT.userAgent }),
    viewport: BROWSER_FINGERPRINT.viewport,
    screen: DISPLAY_SIZE,
    locale: browserLocale(env),
    timezoneId: browserTimezone(env),
    ...(options.proxy ? { proxy: options.proxy } : {}),
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    ...(options.channel && !options.executablePath ? { channel: options.channel } : {}),
    ...(chromeSandboxEnabled() ? { chromiumSandbox: true as const } : {}),
  };
}

export interface BrowserFactory {
  launchPersistentContext(
    userDataDir: string,
    options: PersistentLaunchOptions,
  ): Promise<BrowserContext>;
  launch(): Promise<ManagedBrowser>;
}

export function createPlaywrightFactory(): BrowserFactory {
  return {
    async launchPersistentContext(userDataDir, options) {
      const channel = options.channel ?? browserChannel();
      const perfil = path.basename(userDataDir);
      // Perfil copiado del Mac o de un contenedor anterior: Chrome no abre con su cerrojo.
      const lock = await releaseStaleProfileLock(userDataDir).catch(() => "sin-cerrojo" as const);
      if (lock !== "sin-cerrojo" && lock !== "vivo") {
        console.info(`[fanlink:navegador] perfil=${perfil} cerrojo=limpiado motivo=${lock}`);
      }
      if (process.platform === "linux") {
        // Sin «¿Restaurar páginas?» tras un stop del contenedor. En el Mac no se toca.
        const exit = await markProfileCleanExit(userDataDir).catch(() => "ilegible" as const);
        if (exit === "corregido") console.info(`[fanlink:navegador] perfil=${perfil} salida=marcada-limpia`);
      }
      const envFix = browserEnvFix();
      if (envFix.env) {
        console.info(`[fanlink:navegador] perfil=${perfil} entorno=corregido ${envFix.fixed} (home=${envFix.home || "sin-definir"} no escribible)`);
      }
      try {
        return await chromium.launchPersistentContext(userDataDir, {
          ...persistentContextLaunchOptions({
            ...options,
            ...(channel ? { channel } : {}),
            identity: options.identity ?? (nativeIdentityEnabled() ? "native" : "mac"),
          }),
          ...(envFix.env ? { env: envFix.env } : {}),
        });
      } catch (error) {
        const origen = options.executablePath ? "ruta" : channel ?? "testing";
        console.error(
          `[fanlink:navegador] chrome-no-arranca perfil=${perfil} origen=${origen} sandbox=${chromeSandboxEnabled() ? "si" : "no"} cerrojo=${lock} entorno=${envFix.fixed}\n` +
            `  env: ${browserEnvSummary(envFix.env ?? process.env)}\n` +
            `  flags: ${launchFlagNames(error)}\n` +
            chromeLaunchErrorSummary(error),
        );
        throw error;
      }
    },
    async launch() {
      const channel = browserChannel();
      const envFix = browserEnvFix();
      const browser = await chromium.launch({
        ...(envFix.env ? { env: envFix.env } : {}),
        // Chrome estable en el contenedor va con Xvfb, no con --headless=new.
        headless: channel === "chrome" ? false : true,
        args: [...ACCOUNT_BASE_ARGS],
        ...(channel ? { channel } : {}),
        ...(chromeSandboxEnabled() ? { chromiumSandbox: true } : {}),
      });
      return {
        newContext(options) {
          return browser.newContext({
            storageState: options.storageState,
            ...(channel === "chrome" && nativeIdentityEnabled() ? {} : { userAgent: BROWSER_FINGERPRINT.userAgent }),
            viewport: BROWSER_FINGERPRINT.viewport,
            screen: DISPLAY_SIZE,
            locale: browserLocale(),
            timezoneId: browserTimezone(),
            ...(options.proxy ? { proxy: options.proxy } : {}),
          });
        },
        close() {
          return browser.close();
        },
      };
    },
  };
}

/** Tope de la lectura de identidad: arrancar Chrome, about:blank, leer y cerrar. */
export const IDENTITY_PROBE_TIMEOUT_MS = 30_000;

/**
 * Abre un momento Chrome estable sin cuenta: sin perfil de ninguna creadora
 * (contexto efímero), sin proxy de cuenta, sin override de UA y en about:blank.
 * Lee navigator.userAgent y la versión del binario y lo cierra.
 */
export async function probeBrowserIdentity(timeoutMs = IDENTITY_PROBE_TIMEOUT_MS): Promise<{ userAgent: string; version: string | null }> {
  const envFix = browserEnvFix();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    browser = await chromium.launch({
      ...(envFix.env ? { env: envFix.env } : {}),
      // Como el resto en el contenedor: Chrome estable con Xvfb, nunca --headless.
      headless: false,
      channel: "chrome",
      args: ["--start-minimized", ...ACCOUNT_BASE_ARGS],
      ...(chromeSandboxEnabled() ? { chromiumSandbox: true } : {}),
    });
    const context = await browser.newContext({
      viewport: BROWSER_FINGERPRINT.viewport,
      screen: DISPLAY_SIZE,
      locale: browserLocale(),
      timezoneId: browserTimezone(),
    });
    const page = await context.newPage();
    await page.goto("about:blank");
    const userAgent = await page.evaluate(() => navigator.userAgent);
    return { userAgent, version: browser.version() || null };
  })();
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("lectura de identidad agotada")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    work.catch(() => undefined);
    const opened = browser as Awaited<ReturnType<typeof chromium.launch>> | null;
    await opened?.close().catch(() => undefined);
  }
}

export function explainLaunchError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message.includes("Executable doesn't exist") ||
    message.includes("browserType.launch") ||
    message.includes("Please run the following command")
  ) {
    return new Error(messages.browserMissing);
  }
  return error instanceof Error ? error : new Error(message);
}
