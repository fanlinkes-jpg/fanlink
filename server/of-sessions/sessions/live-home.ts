import type { BrowserContext, Page } from "playwright";
import { newArmedPage } from "./page-fingerprint.ts";

type HomePage = Pick<Page, "url" | "goto" | "close" | "bringToFront">;
type HomeContext = { pages: () => HomePage[]; newPage: () => Promise<HomePage> };

function isBlank(url: string): boolean {
  return url === "" || url === "about:blank" || url.startsWith("chrome://newtab") || url.startsWith("chrome://new-tab-page");
}

function onSite(url: string, host: string): boolean {
  try {
    return new URL(url).hostname === host || new URL(url).hostname.endsWith(`.${host}`);
  } catch {
    return false;
  }
}

/**
 * Ventana del supervisor en el servidor: una pestaña con la sesión de OnlyFans
 * en vez de about:blank. Reusa la primera pestaña en blanco, cierra las demás
 * en blanco (las que Chrome restaura en cada arranque) y no toca las que ya
 * tienen una página. La navegación pasa por el contexto de Playwright, así que
 * la autenticación del proxy se resuelve sin diálogo.
 * Con `navigate: false` solo ordena las pestañas en blanco.
 */
export async function showSiteHome(
  context: BrowserContext | HomeContext,
  homeUrl: string,
  options: { timeoutMs?: number; navigate?: boolean } = {},
): Promise<{ result: "ya" | "abierta" | "fallo" | "sin-navegar"; closed: number; status: number | null; detail?: string }> {
  const host = new URL(homeUrl).hostname.replace(/^www\./, "");
  const pages = (context as HomeContext).pages();
  const existing = pages.find((page) => onSite(page.url(), host));
  const blanks = pages.filter((page) => isBlank(page.url()));
  const target = existing ?? blanks[0] ?? (await newArmedPage(context as BrowserContext));
  let closed = 0;
  for (const page of blanks) {
    if (page === target) continue;
    await page.close().then(() => (closed += 1)).catch(() => undefined);
  }
  if (existing) {
    await existing.bringToFront().catch(() => undefined);
    return { result: "ya", closed, status: null };
  }
  // Por defecto no se navega: la web de OnlyFans en el Chrome del servidor manda
  // el UA real de Linux y su propia huella. Con sesiones creadas en otro equipo
  // OnlyFans responde 401 en /users/me (ver DEPLOY.md 2c-quater).
  if (options.navigate === false) return { result: "sin-navegar", closed, status: null };
  try {
    const response = await target.goto(homeUrl, { waitUntil: "domcontentloaded", timeout: options.timeoutMs ?? 60_000 });
    await target.bringToFront().catch(() => undefined);
    return { result: "abierta", closed, status: response?.status() ?? null };
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split("\n")[0].slice(0, 160);
    return { result: "fallo", closed, status: null, detail };
  }
}
