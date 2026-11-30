// Comprueba que el Chrome de la app arranca CON sandbox (sin --no-sandbox), con el mismo
// lanzador que el supervisor. Usa un perfil temporal: no toca data/profiles ni sesiones.
// En el contenedor (como pwuser):
//   docker compose exec -u pwuser app node --experimental-strip-types deploy/check-chrome-sandbox.ts
// Sale 0 si chrome://sandbox dice "adequately sandboxed"; 1 si no.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { browserChannel, chromeSandboxEnabled, createPlaywrightFactory } from "../server/of-sessions/sessions/browser-factory.ts";

if (!chromeSandboxEnabled()) {
  console.error("[sandbox] FANLINK_CHROME_SANDBOX no es true: Playwright añadiría --no-sandbox.");
  process.exit(1);
}
const dir = await mkdtemp(path.join(tmpdir(), "fanlink-sandbox-"));
let ok = false;
try {
  const channel = browserChannel();
  const context = await createPlaywrightFactory().launchPersistentContext(dir, {
    headless: false,
    ...(channel ? { channel } : {}),
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("chrome://sandbox");
    await page.waitForTimeout(1_500);
    const text = (await page.innerText("body")).replace(/\s+/g, " ");
    console.log(`[sandbox] ${context.browser()?.version() ?? "chrome"}: ${text.slice(0, 400)}`);
    ok = /adequately sandboxed/i.test(text) && /Namespace Sandbox Yes|Layer 1 Sandbox Namespace/i.test(text);
  } finally {
    await context.close();
  }
} catch (error) {
  console.error(`[sandbox] Chrome no arrancó: ${error instanceof Error ? error.message.split("\n").slice(0, 6).join(" | ") : String(error)}`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log(ok ? "[sandbox] OK: Chrome con sandbox de namespaces." : "[sandbox] FALLO");
process.exit(ok ? 0 : 1);
