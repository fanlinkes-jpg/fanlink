import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type BrowserContext, type Page } from "playwright";
import { BROWSER_FINGERPRINT } from "../sessions/browser-factory.ts";
import { startLiveCast, type LiveCast, type LiveFrame } from "../live/session.ts";
import { isRepeatScreencastFrame, ScreencastEcho, screencastFrameHash } from "../live/screencast-dedupe.ts";

test("un fotograma 1x idéntico se reconoce por sha1 de event.data", () => {
  const data = Buffer.from("jpeg-bytes").toString("base64");
  const hash = screencastFrameHash(data);
  assert.equal(hash.length, 40);
  assert.equal(isRepeatScreencastFrame(data, null), false);
  assert.equal(isRepeatScreencastFrame(data, hash), true);
  assert.equal(isRepeatScreencastFrame(`${data}x`, hash), false);
});

test("eco: A,B,A,B no pinta; un cambio real, uno que se revierte dentro de la captura y un gesto se resuelven", async () => {
  let clock = 0;
  const changed: string[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => clock);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 320));
  assert.equal(echo.frame("B"), "nuevo");
  echo.painted(screencastFrameHash("B"));
  assert.equal(echo.frame("B"), "ignorar", "clon exacto fuera de ventana");
  // Primera captura de una pantalla: calibra. Chromium emite A (distinto) y luego B (el original).
  echo.captureStart();
  assert.equal(echo.frame("A"), "ignorar");
  echo.captureEnd();
  clock += 10;
  assert.equal(echo.frame("B"), "ignorar");
  await settle();
  assert.deepEqual(changed, [], "el estado final es el pintado: no hay cambio");
  assert.equal(echo.frame("A"), "ignorar", "A ya es un eco aprendido también fuera de ventana");
  // Segunda captura, ya calibrada: A,B no es cambio.
  clock += 1000;
  echo.captureStart();
  echo.frame("A");
  echo.captureEnd();
  echo.frame("B");
  await settle();
  assert.deepEqual(changed, []);
  // Un fotograma desconocido (X) que se revierte dentro de la ventana: el último es B, pero X es cambio real.
  clock += 1000;
  echo.captureStart();
  echo.frame("A");
  echo.captureEnd();
  echo.frame("X");
  echo.frame("B");
  await settle();
  assert.deepEqual(changed, ["B"], "X apareció durante la captura: se repinta el estado actual y se vuelve a capturar");
  // Cambio real que se queda (C).
  clock += 1000;
  echo.captureStart();
  echo.frame("A");
  echo.captureEnd();
  echo.frame("C");
  await settle();
  assert.deepEqual(changed, ["B", "C"]);
  echo.stop();
});

test("un gesto cierra la ventana de eco: lo retenido sale ya y los fotogramas siguientes no se retienen", async () => {
  let clock = 0;
  const changed: string[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => clock);
  echo.painted(screencastFrameHash("B"));
  echo.captureStart();
  echo.captureEnd();
  assert.equal(echo.frame("S1"), "ignorar", "dentro de la ventana se retiene");
  echo.interrupt();
  assert.deepEqual(changed, ["S1"], "el gesto entrega lo pendiente");
  assert.equal(echo.frame("S2"), "nuevo", "tras el gesto no se retiene");
  // Captura en vuelo cuando llega el gesto: al terminar no reabre la ventana.
  echo.captureStart();
  echo.interrupt();
  echo.captureEnd();
  assert.equal(echo.frame("S3"), "nuevo");
  echo.stop();
});


/** Chromium real + session.ts real: solo el sitio es un HTML local servido como onlyfans.com. */
type Harness = {
  page: Page;
  context: BrowserContext;
  frames: Array<{ t: number; sharp: boolean; jpeg: Buffer }>;
  captures: () => number;
  cast: LiveCast;
  close: () => Promise<void>;
};

async function harness(html: string, wrapSend?: (page: Page, send: (method: string, params?: unknown) => Promise<unknown>) => (method: string, params?: unknown) => Promise<unknown>): Promise<Harness> {
  const browser = await chromium.launch({ headless: true });
  const viewport = BROWSER_FINGERPRINT.viewport;
  const real = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
  await real.route("https://onlyfans.com/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
  const page = await real.newPage();
  await page.goto("https://onlyfans.com/my/notifications", { waitUntil: "load" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  // El contexto es el real; solo se puede envolver el envío CDP de la sesión de screencast para provocar un cambio en la captura.
  const context = new Proxy(real, {
    get(target, prop) {
      if (prop === "newCDPSession") {
        return async (...args: Parameters<BrowserContext["newCDPSession"]>) => {
          const session = await target.newCDPSession(...args);
          if (!wrapSend) return session;
          const send = wrapSend(page, (method, params) => (session.send as (m: string, p?: unknown) => Promise<unknown>).call(session, method, params));
          return new Proxy(session, { get: (s, key) => (key === "send" ? send : typeof (s as never)[key] === "function" ? ((s as never)[key] as (...a: unknown[]) => unknown).bind(s) : (s as never)[key]) });
        };
      }
      const value = (target as never)[prop];
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as BrowserContext;
  const frames: Harness["frames"] = [];
  let captures = 0;
  const cast = await startLiveCast({
    context,
    accountId: "acc-parpadeo",
    threadKey: "",
    fanKey: null,
    accountUserId: null,
    section: "notifications",
    onFrame: (frame: LiveFrame) => frames.push({ t: Date.now(), sharp: frame.sharp === true, jpeg: frame.jpeg }),
    onSharpCapture: () => {
      captures += 1;
    },
    onFile: () => undefined,
    onOwnMessage: () => undefined,
  });
  return {
    page,
    context,
    frames,
    captures: () => captures,
    cast,
    close: async () => {
      await cast.stop();
      await browser.close();
    },
  };
}

const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Espera a una condición (hasta `ms`): el CI va lento y los tiempos fijos eran frágiles. */
async function until(condition: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition() && Date.now() < end) await quiet(25);
}
const PAGE_STATIC = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><p id="n" style="font:32px/1.4 sans-serif;padding:24px">Saldo 120</p></body></html>`;

/** Sin cambios, la captura nítida no realimenta el screencast: como mucho 2 capturas y 3 fotogramas en 10 s. */
test("session.ts real: una página estática no realimenta la captura nítida (máx. 2 capturas y 3 fotogramas en 10 s)", { timeout: 40_000 }, async () => {
  const live = await harness(PAGE_STATIC);
  try {
    await quiet(10_000);
    console.log(`[parpadeo] sesión real, página estática 10 s: capturas=${live.captures()} fotogramas=${live.frames.length}`);
    assert.ok(live.captures() <= 2, `capturas=${live.captures()} (máximo 2)`);
    assert.ok(live.frames.length <= 3, `fotogramas=${live.frames.length} (máximo 3)`);
    assert.equal(live.frames.at(-1)?.sharp, true, "termina nítido");
  } finally {
    await live.close();
  }
});

test("session.ts real: un cambio real tras la captura se repinta y se captura de nuevo", { timeout: 40_000 }, async () => {
  const live = await harness(PAGE_STATIC);
  try {
    await until(() => live.captures() >= 1);
    await quiet(1_000);
    const before = live.captures();
    assert.equal(before, 1, `primera captura: ${before}`);
    await live.page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; });
    await until(() => live.captures() >= 2);
    await quiet(1_000);
    console.log(`[parpadeo] sesión real, cambio real: capturas=${live.captures()} pintados=${live.frames.map((f) => (f.sharp ? "2x" : "1x")).join(",")}`);
    assert.equal(live.captures(), 2);
    assert.deepEqual(live.frames.map((f) => (f.sharp ? "2x" : "1x")), ["1x", "2x", "1x", "2x"]);
  } finally {
    await live.close();
  }
});

/**
 * La página cambia a «Saldo 777» justo antes de que la captura 2x mire y vuelve a «120» 100 ms después
 * (dentro de la ventana de eco). La 2x guardó 777: tiene que corregirse con otra captura de 120.
 */
test("session.ts real: un cambio que aparece y se revierte durante la captura no deja la 2x vieja", { timeout: 40_000 }, async () => {
  let armed = false;
  let flips = 0;
  const live = await harness(PAGE_STATIC, (page, send) => async (method, params) => {
    if (method === "Page.captureScreenshot" && armed) {
      armed = false;
      flips += 1;
      await page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 777"; });
      const shot = await send(method, params);
      setTimeout(() => void page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 120"; }), 100);
      return shot;
    }
    return send(method, params);
  });
  try {
    await until(() => live.frames.some((f) => f.sharp));
    await quiet(1_000);
    const calm = live.frames.filter((f) => f.sharp).at(-1)!;
    const sizeCalm = calm.jpeg.length;
    armed = true;
    await live.cast.send({ type: "wheel", x: 10, y: 10, canvasWidth: 775, canvasHeight: 885, deltaX: 0, deltaY: 0 });
    await until(() => flips === 1 && live.captures() >= 3);
    await quiet(800);
    const sharps = live.frames.filter((f) => f.sharp);
    console.log(`[parpadeo] cambio dentro de la captura: flips=${flips} capturas=${live.captures()} nitidas=${sharps.length} bytes=${sharps.map((f) => f.jpeg.length).join("/")}`);
    assert.equal(flips, 1);
    assert.ok(sharps.length >= 3, `tras revertir debe haber otra 2x (nítidas=${sharps.length})`);
    assert.equal(live.frames.at(-1)?.sharp, true, "termina nítido");
    assert.equal(live.frames.at(-1)?.jpeg.length, sizeCalm, "la última 2x es la de «Saldo 120», no la de 777");
    assert.notEqual(sharps.at(-2)?.jpeg.length, sizeCalm, "la 2x intermedia sí era la de 777");
  } finally {
    await live.close();
  }
});

/** Gesto justo al cerrarse la captura (ventana de eco recién abierta): el fotograma sale sin esperar los 300 ms. */
test("session.ts real: un scroll o una tecla dentro de la ventana de eco no esperan a que se cierre", { timeout: 60_000 }, async () => {
  const tall = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><div style="padding:24px;font:32px/1.4 sans-serif"><p id="n">Teclas 0</p>${Array.from({ length: 300 }, (_, i) => `<p>Fila ${i + 1}</p>`).join("")}</div><script>let k=0;document.addEventListener("keydown",()=>{k+=1;document.getElementById("n").textContent="Teclas "+k;});</script></body></html>`;
  const live = await harness(tall);
  try {
    const gesture = async (send: () => Promise<void>): Promise<number> => {
      const start = live.captures();
      // Se espera a que la captura acabe de salir: la ventana de eco se acaba de abrir.
      for (let i = 0; i < 200 && live.captures() === start; i += 1) await quiet(25);
      const t0 = Date.now();
      const seen = live.frames.length;
      await send();
      for (let i = 0; i < 200 && live.frames.length === seen; i += 1) await quiet(5);
      return Date.now() - t0;
    };
    await quiet(2_000);
    const scrolls: number[] = [];
    const keys: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      // Un empujón para provocar la siguiente captura y entrar en ventana.
      await live.page.evaluate(() => window.scrollBy(0, 1));
      scrolls.push(await gesture(() => live.cast.send({ type: "wheel", x: 300, y: 300, canvasWidth: 775, canvasHeight: 885, deltaX: 0, deltaY: 160 })));
      await quiet(800);
      await live.page.evaluate(() => window.scrollBy(0, 1));
      keys.push(await gesture(() => live.cast.send({ type: "key", key: "ArrowDown", code: "ArrowDown", down: true })));
      await quiet(800);
    }
    console.log(`[parpadeo] gesto en la ventana de eco (ms hasta el fotograma): scroll=${scrolls.join("/")} teclas=${keys.join("/")}`);
    assert.ok(Math.min(...scrolls) < 250, `scroll retenido: ${scrolls.join("/")} ms`);
    assert.ok(Math.min(...keys) < 250, `teclas retenidas: ${keys.join("/")} ms`);
  } finally {
    await live.close();
  }
});

/** Con un campo de texto enfocado el cursor parpadea: la captura nítida no puede reabrir el bucle. */
test("session.ts real: con un textarea enfocado el cursor no reabre el bucle de capturas", { timeout: 40_000 }, async () => {
  const form = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><textarea id="t" style="margin:24px;width:500px;height:200px;font:24px sans-serif"></textarea></body></html>`;
  const live = await harness(form);
  try {
    await live.page.focus("#t");
    await quiet(9_000);
    console.log(`[parpadeo] textarea enfocado 9 s: capturas=${live.captures()} fotogramas=${live.frames.length}`);
    assert.ok(live.captures() <= 1, `capturas=${live.captures()} (máximo 1 con el campo enfocado)`);
  } finally {
    await live.close();
  }
});
