// Lee qué Chrome y qué renderer WebGL salen en este contenedor, con el mismo
// lanzador que el supervisor y un perfil TEMPORAL: nunca abre data/profiles de
// una creadora, ni sesiones, ni proxies. Solo informa: no cambia la huella.
// En el contenedor (como pwuser):
//   docker compose exec -u pwuser app node --experimental-strip-types deploy/check-webgl.ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { browserChannel, createPlaywrightFactory } from "../server/of-sessions/sessions/browser-factory.ts";

const dir = await mkdtemp(path.join(tmpdir(), "fanlink-webgl-"));
let ok = false;
try {
  const channel = browserChannel();
  const context = await createPlaywrightFactory().launchPersistentContext(dir, {
    headless: false,
    ...(channel ? { channel } : {}),
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("about:blank");
    const info = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl") as WebGLRenderingContext | null;
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      return {
        ua: navigator.userAgent,
        platform: navigator.platform,
        vendor: gl && ext ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)) : null,
        renderer: gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null,
      };
    });
    console.log(`[webgl] binario=${context.browser()?.version() ?? "desconocido"} canal=${channel ?? "testing"}`);
    console.log(`[webgl] ua=${info.ua}`);
    console.log(`[webgl] platform=${info.platform}`);
    console.log(`[webgl] vendor=${info.vendor ?? "sin-webgl"}`);
    console.log(`[webgl] renderer=${info.renderer ?? "sin-webgl"}`);
    ok = Boolean(info.renderer);
  } finally {
    await context.close();
  }
} catch (error) {
  console.error(`[webgl] Chrome no arrancó: ${error instanceof Error ? error.message.split("\n").slice(0, 6).join(" | ") : String(error)}`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
