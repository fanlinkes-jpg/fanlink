/**
 * Identidad del navegador en el servidor.
 *
 * Con Chrome estable (FANLINK_BROWSER_CHANNEL=chrome) el navegador va con su
 * identidad real: UA, navigator.platform, userAgentData y Sec-CH-UA del binario
 * (Chrome Linux). No se puede disfrazar de Mac: WebGL, fuentes, APIs JS y los
 * iframes de otro origen (captcha) siguen diciendo Linux y la versión real.
 *
 * Las peticiones de Node (api2 firmada, miniaturas, HLS) usan el mismo UA que
 * el navegador, leído del propio Chrome al arrancar, para que la `sess` no
 * vea dos huellas. FANLINK_BROWSER_IDENTITY=mac vuelve a la huella fija del Mac.
 */
import { BROWSER_FINGERPRINT, nativeIdentityEnabled } from "./browser-factory.ts";

export { nativeIdentityEnabled };

let nativeUserAgent: string | null = null;
let warnedFallback = false;

/** Guarda el UA real que dio el navegador (navigator.userAgent sin override). */
export function rememberNativeUserAgent(userAgent: string): void {
  const value = userAgent.trim();
  // Solo un UA de navegador de escritorio; nunca el de Headless.
  if (!value.startsWith("Mozilla/5.0") || /HeadlessChrome/i.test(value)) return;
  if (value !== nativeUserAgent) console.info(`[fanlink:navegador] identidad=nativa ua=${value}`);
  nativeUserAgent = value;
}

export function resetNativeUserAgent(): void {
  nativeUserAgent = null;
  warnedFallback = false;
}

/** UA para las peticiones de Node: el del navegador si va con identidad real. */
export function effectiveUserAgent(env: NodeJS.ProcessEnv = process.env): string {
  if (!nativeIdentityEnabled(env)) return BROWSER_FINGERPRINT.userAgent;
  if (nativeUserAgent) return nativeUserAgent;
  if (!warnedFallback) {
    warnedFallback = true;
    console.info("[fanlink:navegador] identidad=nativa ua=aun-sin-leer usando=mac-fijo");
  }
  return BROWSER_FINGERPRINT.userAgent;
}
