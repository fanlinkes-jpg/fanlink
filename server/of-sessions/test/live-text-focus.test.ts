import assert from "node:assert/strict";
import { test } from "node:test";
import { pageTextFocused, TEXT_FOCUS_TIMEOUT_MS } from "../live/session.ts";

test("pageTextFocused: activeElement de arriba y solo el iframe activo; un iframe colgado no se consulta", { timeout: 20_000 }, async () => {
  const inner = `<!doctype html><html><body><textarea id="t">hola</textarea></body></html>`;
  const hang = `<!doctype html><html><body><script>Object.defineProperty(Document.prototype, "activeElement", { get() { while (true) {} } });</script></body></html>`;
  const form = `<!doctype html><html><body style="margin:0">
    <iframe id="hang" src="https://onlyfans.com/hang" style="width:1px;height:1px;border:0"></iframe>
    <iframe id="f" src="https://onlyfans.com/embed-form" style="width:100%;height:80vh;border:0"></iframe>
    <input id="top" />
  </body></html>`;
  const { chromium } = await import("playwright");
  const launched = await chromium.launch({ headless: true });
  try {
    const context = await launched.newContext();
    await context.route("https://onlyfans.com/embed-form", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: inner }));
    await context.route("https://onlyfans.com/hang", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: hang }));
    await context.route("https://onlyfans.com/**", (route) => {
      const url = route.request().url();
      if (url.includes("embed-form") || url.includes("/hang")) return route.fallback();
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: form });
    });
    const page = await context.newPage();
    await page.goto("https://onlyfans.com/my/notifications", { waitUntil: "load" });
    await page.locator("#top").focus();
    const tTop = Date.now();
    assert.equal(await pageTextFocused(page), true, "input de la página de arriba");
    assert.ok(Date.now() - tTop < 200, "no espera a los iframes cuando el foco está arriba");
    await page.frameLocator("#f").locator("#t").focus();
    const tFrame = Date.now();
    assert.equal(await pageTextFocused(page), true, "textarea del iframe activo");
    assert.ok(Date.now() - tFrame < 200, "no consulta el iframe colgado");
  } finally {
    await launched.close();
  }
});

test("pageTextFocused: si el documento no responde en ~200 ms se da por enfocado (no capturar)", { timeout: 20_000 }, async () => {
  const hang = `<!doctype html><html><body><input id="x"><script>Object.defineProperty(Document.prototype, "activeElement", { configurable: true, get() { while (true) {} } });</script></body></html>`;
  const { chromium } = await import("playwright");
  const launched = await chromium.launch({ headless: true });
  try {
    const context = await launched.newContext();
    await context.route("https://onlyfans.com/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: hang }));
    const page = await context.newPage();
    await page.goto("https://onlyfans.com/my/notifications", { waitUntil: "domcontentloaded" });
    const t0 = Date.now();
    assert.equal(await pageTextFocused(page, TEXT_FOCUS_TIMEOUT_MS), true, "un timeout no se trata como «sin foco»");
    const elapsed = Date.now() - t0;
    assert.ok(elapsed >= 150, `demasiado rápido (${elapsed} ms): no se aplicó el tope`);
    assert.ok(elapsed < 800, `el tope de ~200 ms no se respetó (${elapsed} ms)`);
  } finally {
    await launched.close();
  }
});
