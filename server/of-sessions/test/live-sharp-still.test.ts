import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { isRepeatScreencastFrame, ScreencastEcho, screencastFrameHash } from "../live/screencast-dedupe.ts";
import { captureSharp, SharpStill } from "../live/sharp.ts";

test("un fotograma 1x idéntico se reconoce por sha1 de event.data", () => {
  const data = Buffer.from("jpeg-bytes").toString("base64");
  const hash = screencastFrameHash(data);
  assert.equal(hash.length, 40);
  assert.equal(isRepeatScreencastFrame(data, null), false);
  assert.equal(isRepeatScreencastFrame(data, hash), true);
  assert.equal(isRepeatScreencastFrame(`${data}x`, hash), false);
});

test("eco de la captura: A,B,A,B no pinta ni hace touch; un cambio real al final de la ventana sí", async () => {
  let clock = 0;
  const changed: string[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => clock);
  assert.equal(echo.frame("B"), "nuevo");
  echo.painted(screencastFrameHash("B"));
  assert.equal(echo.frame("B"), "ignorar", "clon exacto fuera de ventana");
  // Captura: Chromium emite A (distinto) y luego B (el original).
  echo.captureStart();
  assert.equal(echo.frame("A"), "ignorar");
  echo.captureEnd();
  clock += 10;
  assert.equal(echo.frame("B"), "ignorar");
  await new Promise((resolve) => setTimeout(resolve, 320));
  assert.deepEqual(changed, [], "el estado final es el pintado: no hay cambio");
  // Segunda captura, pero la página cambió de verdad (C) dentro de la ventana.
  clock += 1000;
  echo.captureStart();
  assert.equal(echo.frame("A"), "ignorar");
  echo.captureEnd();
  assert.equal(echo.frame("C"), "ignorar");
  await new Promise((resolve) => setTimeout(resolve, 320));
  assert.deepEqual(changed, ["C"], "el cambio real se entrega al cerrarse la ventana");
  echo.stop();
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
    let sharp: SharpStill;
    const echo = new ScreencastEcho(() => {
      painted += 1;
      sharp.touch();
    });
    sharp = new SharpStill(
      async () => {
        captures += 1;
        echo.captureStart();
        try {
          return await captureSharp((method, params) => cdp.send(method as never, params as never), viewport);
        } finally {
          echo.captureEnd();
        }
      },
      () => {
        painted += 1;
      },
      450,
    );
    cdp.on("Page.screencastFrame", (event: { data: string; sessionId: number }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
      if (echo.frame(event.data) === "ignorar") return;
      echo.painted(screencastFrameHash(event.data));
      painted += 1;
      sharp.touch();
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    sharp.stop();
    echo.stop();
    console.log(`[parpadeo] página estática 10 s: capturas=${captures} fotogramas=${painted}`);
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    assert.ok(captures <= 2, `capturas=${captures} (máximo 2)`);
    assert.ok(painted <= 3, `fotogramas=${painted} (máximo 3)`);
  } finally {
    await browser.close();
  }
});

/** Con el filtro de eco, un cambio real de la página después de una captura se repinta y vuelve a quedar nítido. */
test("un cambio real tras la captura nítida se repinta y se captura de nuevo", { timeout: 30_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 743, height: 685 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><p id="n" style="font:32px/1.4 sans-serif;padding:24px">Saldo 100</p></body></html>`,
      { waitUntil: "load" },
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const cdp = await context.newCDPSession(page);
    const viewport = { width: 743, height: 685 };
    let captures = 0;
    const paints: string[] = [];
    let sharp: SharpStill;
    const echo = new ScreencastEcho(() => {
      paints.push("1x-eco");
      sharp.touch();
    });
    sharp = new SharpStill(
      async () => {
        captures += 1;
        echo.captureStart();
        try {
          return await captureSharp((method, params) => cdp.send(method as never, params as never), viewport);
        } finally {
          echo.captureEnd();
        }
      },
      () => {
        paints.push("2x");
      },
      450,
    );
    cdp.on("Page.screencastFrame", (event: { data: string; sessionId: number }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
      if (echo.frame(event.data) === "ignorar") return;
      echo.painted(screencastFrameHash(event.data));
      paints.push("1x");
      sharp.touch();
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.equal(captures, 1, `primera captura: ${captures}`);
    await page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; });
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    sharp.stop();
    echo.stop();
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    console.log(`[parpadeo] cambio real: capturas=${captures} pintados=${paints.join(",")}`);
    assert.equal(captures, 2, `tras el cambio debe haber una segunda captura (capturas=${captures})`);
    assert.equal(paints.filter((p) => p === "1x").length, 2, `un 1x por estado: ${paints.join(",")}`);
    assert.equal(paints.filter((p) => p === "2x").length, 2, `un 2x por estado: ${paints.join(",")}`);
    assert.equal(paints.at(-1), "2x", "termina nítido");
  } finally {
    await browser.close();
  }
});
