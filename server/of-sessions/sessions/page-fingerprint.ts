import type { BrowserContext, Page } from "playwright";
import { loginUserAgentOverride } from "../live/fingerprint.ts";
import { nativeIdentityEnabled, rememberNativeUserAgent } from "./native-identity.ts";

/**
 * Huella de cada pestaña.
 *
 * - Chrome estable en el servidor (identidad nativa): no se pone ningún
 *   override. Se lee el UA real del navegador para que las lecturas de Node
 *   (api2 firmada) usen el mismo y la `sess` vea una sola huella.
 * - Mac / Chromium de Playwright: la huella fija del Mac (894e1ed): UA
 *   Chrome/131 macOS, brands Google Chrome/131, platform MacIntel, es-ES.
 *   Ojo: el override va por la sesión CDP de la pestaña y no llega a los
 *   iframes de otro origen (OOPIF), como el del captcha.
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

/**
 * Aplica la huella a las pestañas ya abiertas (y se espera) antes de navegar,
 * para que el primer documento no salga con Sec-CH-UA «HeadlessChrome».
 */
export async function armPageFingerprint(context: BrowserContext, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const native = nativeIdentityEnabled(env);
  let read = false;
  const remember = (ua: string) => {
    if (read) return;
    read = true;
    rememberNativeUserAgent(ua);
  };
  const apply = (page: Page) => applyPageFingerprint(context, page, native, remember).catch(() => undefined);
  try {
    context.on("page", (page) => { void apply(page); });
    await Promise.all(context.pages().map((page) => apply(page)));
  } catch {
    // Contexto de prueba sin pestañas.
  }
}
