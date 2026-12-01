import type { BrowserContext, Page } from "playwright";
import { loginUserAgentOverride } from "../live/fingerprint.ts";
import { acceptLanguageList, browserAcceptLanguage } from "./browser-factory.ts";
import { nativeIdentityEnabled, rememberNativeUserAgent } from "./native-identity.ts";

/**
 * Huella de cada pestaña.
 *
 * - Chrome estable en el servidor (identidad nativa): ningún override de UA,
 *   plataforma ni client hints (userAgent vacío = el del binario). Se lee el UA
 *   real del navegador para que las lecturas de Node (api2 firmada) usen el
 *   mismo y la `sess` vea una sola huella.
 * - En ambos modos se fija Accept-Language (FANLINK_BROWSER_ACCEPT_LANGUAGE)
 *   porque Playwright con `locale` solo manda «es-ES».
 * - Mac / Chromium de Playwright: la huella fija del Mac (894e1ed): UA
 *   Chrome/131 macOS, brands Google Chrome/131, platform MacIntel, es-ES.
 *   Ojo: el override va por la sesión CDP de la pestaña y no llega a los
 *   iframes de otro origen (OOPIF), como el del captcha.
 */
async function applyPageFingerprint(
  context: BrowserContext,
  page: Page,
  native: boolean,
  acceptLanguage: string,
  onNative: (ua: string) => void,
): Promise<void> {
  try {
    // La sesión CDP queda abierta: al soltarla, Chrome quita el override.
    const cdp = await context.newCDPSession(page);
    const base = native ? { userAgent: "" } : loginUserAgentOverride();
    await cdp.send("Emulation.setUserAgentOverride", { ...base, acceptLanguage } as never);
    page.once("close", () => void cdp.detach().catch(() => undefined));
    if (native) onNative(await page.evaluate(() => navigator.userAgent));
  } catch {
    // Pestaña ya cerrada.
  }
}

type Armed = {
  native: boolean;
  acceptLanguage: string;
  listening: boolean;
  remembered: boolean;
  pages: WeakMap<Page, Promise<void>>;
};

const armedContexts = new WeakMap<BrowserContext, Armed>();

function armedState(context: BrowserContext, env: NodeJS.ProcessEnv): Armed {
  let state = armedContexts.get(context);
  if (!state) {
    state = {
      native: nativeIdentityEnabled(env),
      acceptLanguage: acceptLanguageList(browserAcceptLanguage(env)),
      listening: false, remembered: false, pages: new WeakMap() };
    armedContexts.set(context, state);
  }
  return state;
}

/** Aplica la huella a una pestaña una sola vez; las llamadas siguientes esperan la misma promesa. */
function armPage(context: BrowserContext, page: Page, state: Armed): Promise<void> {
  const existing = state.pages.get(page);
  if (existing) return existing;
  const done = applyPageFingerprint(context, page, state.native, state.acceptLanguage, (ua) => {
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
