import type { BrowserContext, Page } from "playwright";
import { observeChromeHeaders } from "../net/cdn-headers.ts";
import { loginUserAgentOverride } from "../live/fingerprint.ts";
import { nativeIdentityEnabled, rememberNativeUserAgent } from "./native-identity.ts";

/**
 * Huella de cada pestaña.
 *
 * - Chrome estable en el servidor (identidad nativa): ningún override de UA,
 *   plataforma, client hints ni Accept-Language (userAgent vacío = el del
 *   binario). Se lee el UA real del navegador para que las lecturas de Node
 *   (api2 firmada) usen el mismo y la `sess` vea una sola huella.
 * - Mac / Chromium de Playwright: la huella fija del Mac (894e1ed): UA
 *   Chrome/131 macOS, brands Google Chrome/131, platform MacIntel.
 *   El override CDP va por la sesión de la pestaña y no llega a los iframes
 *   de otro origen (OOPIF), como el del captcha: por eso Accept-Language no
 *   se pone aquí. Lo fija el `locale` del contexto (es-ES), que sí llega al
 *   iframe: cabecera, navigator.languages e Intl quedan en «es-ES» en la
 *   página y en el iframe. Una lista más larga (p. ej. es-ES,es) por CDP
 *   dejaba el iframe en ['es-ES'] y la página en ['es-ES','es'];
 *   `--accept-lang=es-ES,es` igualaba página e iframe, pero Intl daba «es».
 */
async function applyPageFingerprint(context: BrowserContext, page: Page, native: boolean, onNative: (ua: string) => void): Promise<void> {
  try {
    if (native) {
      const ua = await page.evaluate(() => navigator.userAgent);
      onNative(ua);
      return;
    }
    // La sesión CDP queda abierta: al soltarla, Chrome quita el override.
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setUserAgentOverride", loginUserAgentOverride() as never);
    page.once("close", () => void cdp.detach().catch(() => undefined));
  } catch {
    // Pestaña ya cerrada.
  }
}

type Armed = {
  native: boolean;
  listening: boolean;
  remembered: boolean;
  pages: WeakMap<Page, Promise<void>>;
};

const armedContexts = new WeakMap<BrowserContext, Armed>();

function armedState(context: BrowserContext, env: NodeJS.ProcessEnv): Armed {
  let state = armedContexts.get(context);
  if (!state) {
    state = { native: nativeIdentityEnabled(env), listening: false, remembered: false, pages: new WeakMap() };
    armedContexts.set(context, state);
  }
  return state;
}

/** Aplica la huella a una pestaña una sola vez; las llamadas siguientes esperan la misma promesa. */
function armPage(context: BrowserContext, page: Page, state: Armed): Promise<void> {
  const existing = state.pages.get(page);
  if (existing) return existing;
  const done = applyPageFingerprint(context, page, state.native, (ua) => {
    if (state.remembered) return;
    state.remembered = true;
    rememberNativeUserAgent(ua);
  }).catch(() => undefined);
  state.pages.set(page, done);
  return done;
}

/**
 * Aplica la huella a las pestañas ya abiertas (y se espera) antes de navegar,
 * para que el primer documento no salga con Sec-CH-UA «HeadlessChrome».
 * Las pestañas nuevas se abren con `newArmedPage`; el evento `page` queda como
 * red de seguridad para las que abra la propia web (window.open).
 */
export async function armPageFingerprint(context: BrowserContext, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const state = armedState(context, env);
  try {
    if (!state.listening) {
      state.listening = true;
      observeChromeHeaders(context);
      context.on("page", (page) => {
        void armPage(context, page, state);
      });
    }
    await Promise.all(context.pages().map((page) => armPage(context, page, state)));
  } catch {
    // Contexto de prueba sin pestañas.
  }
}

/**
 * context.newPage() + el override de huella aplicado ANTES de que nadie navegue.
 * Con `context.on("page")` solo, el primer goto podía salir con HeadlessChrome.
 */
export async function newArmedPage(context: BrowserContext, env: NodeJS.ProcessEnv = process.env): Promise<Page> {
  const page = await context.newPage();
  await armPage(context, page, armedState(context, env));
  return page;
}
