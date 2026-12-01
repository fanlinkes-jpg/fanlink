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
export function armPageFingerprint(context: BrowserContext, env: NodeJS.ProcessEnv = process.env): void {
  const native = nativeIdentityEnabled(env);
  let read = false;
  const apply = (page: Page) => {
    void (async () => {
      try {
        if (native) {
          if (read) return;
          read = true;
          const ua = await page.evaluate(() => navigator.userAgent);
          rememberNativeUserAgent(ua);
          return;
        }
        // La sesión CDP queda abierta: al soltarla, Chrome quita el override.
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setUserAgentOverride", loginUserAgentOverride() as never);
        page.once("close", () => void cdp.detach().catch(() => undefined));
      } catch {
        // Pestaña ya cerrada.
        read = false;
      }
    })();
  };
  try {
    for (const page of context.pages()) apply(page);
    context.on("page", apply);
  } catch {
    // Contexto de prueba sin pestañas.
  }
}
