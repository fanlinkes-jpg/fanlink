import type { BrowserContext, Page } from "playwright";
import { loginUserAgentOverride } from "../live/fingerprint.ts";

/**
 * La huella fija del Mac (894e1ed): UA Chrome/131 macOS, brands Google Chrome/131,
 * platform MacIntel, es-ES. Se pone en cada pestaña de cada contexto, también con
 * Chrome estable en el contenedor. 5f5a6e4 dejó el UA nativo de Linux en el
 * navegador mientras las lecturas api2 iban con el UA del Mac: dos huellas para
 * la misma `sess`.
 */
export function armPageFingerprint(context: BrowserContext): void {
  const apply = (page: Page) => {
    void (async () => {
      try {
        // La sesión CDP queda abierta: al soltarla, Chrome quita el override.
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setUserAgentOverride", loginUserAgentOverride() as never);
        page.once("close", () => void cdp.detach().catch(() => undefined));
      } catch {
        // Pestaña ya cerrada.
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
