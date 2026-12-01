import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { isRepeatScreencastFrame, screencastFrameHash } from "../live/screencast-dedupe.ts";
import { captureSharp, SharpStill } from "../live/sharp.ts";

test("un fotograma 1x idéntico se reconoce por sha1 de event.data", () => {
  const data = Buffer.from("jpeg-bytes").toString("base64");
  const hash = screencastFrameHash(data);
  assert.equal(hash.length, 40);
  assert.equal(isRepeatScreencastFrame(data, null), false);
  assert.equal(isRepeatScreencastFrame(data, hash), true);
  assert.equal(isRepeatScreencastFrame(`${data}x`, hash), false);
});

/**
 * Chromium real, página estática, sin OnlyFans. Con el filtro por hash, la
 * captura nítida no realimenta el screencast: como mucho 2 capturas y 3
 * fotogramas enviados en 10 s (un 1x, su 2x, y como mucho un eco de más).
 */
test("una página estática no realimenta la captura nítida: como mucho 2 capturas y 3 fotogramas en 10 s", { timeout: 30_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 743, height: 685 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><p style="font:32px/1.4 sans-serif;padding:24px">Página quieta 12345</p></body></html>`,
      { waitUntil: "load" },
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const cdp = await context.newCDPSession(page);
    const viewport = { width: 743, height: 685 };
    let painted = 0;
    let captures = 0;
    let lastHash: string | null = null;
    const sharp = new SharpStill(
      async () => {
        captures += 1;
        return captureSharp((method, params) => cdp.send(method as never, params as never), viewport);
      },
      () => {
        painted += 1;
      },
      450,
    );
    cdp.on("Page.screencastFrame", (event: { data: string; sessionId: number }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
      const hash = screencastFrameHash(event.data);
      if (lastHash != null && hash === lastHash) return;
      lastHash = hash;
      painted += 1;
      sharp.touch();
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    sharp.stop();
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    assert.ok(captures <= 2, `capturas=${captures} (máximo 2)`);
    assert.ok(painted <= 3, `fotogramas=${painted} (máximo 3)`);
  } finally {
    await browser.close();
  }
});
