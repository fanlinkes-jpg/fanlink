import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type BrowserContext, type Page } from "playwright";
import { BROWSER_FINGERPRINT } from "../sessions/browser-factory.ts";
import { startLiveCast, type LiveCast, type LiveFrame } from "../live/session.ts";
import { SHARP_QUIET_MS } from "../live/sharp.ts";
import { isRepeatScreencastFrame, MAX_FAILED_CALIBRATIONS, ScreencastEcho, screencastFrameHash } from "../live/screencast-dedupe.ts";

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
  const calibrated: number[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => clock, () => calibrated.push(clock));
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
  assert.equal(calibrated.length, 1, "tras una calibración limpia se pide la captura de confirmación");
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

test("un gesto durante la captura no pinta los ecos ni pide otra captura", async () => {
  const changed: string[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => 0);
  echo.painted(screencastFrameHash("B"));
  echo.captureStart();
  assert.equal(echo.frame("A"), "ignorar");
  echo.interrupt();
  assert.deepEqual(changed, [], "los ecos de la captura en vuelo no se pintan");
  assert.equal(echo.frame("S2"), "nuevo");
  echo.captureEnd();
  assert.equal(echo.frame("S3"), "nuevo", "captureEnd tras el gesto no reabre la ventana");
  echo.stop();
});

test("calibración: un X que se revierte en la PRIMERA captura no se aprende como eco y se entrega el estado actual", async () => {
  let clock = 0;
  const changed: string[] = [];
  const calibrated: number[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => clock, () => calibrated.push(1));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 320));
  echo.painted(screencastFrameHash("B"));
  // Primera captura de una pantalla nueva: A, X (777), B. No aprender X.
  echo.captureStart();
  echo.frame("A");
  echo.captureEnd();
  echo.frame("X");
  echo.frame("B");
  await settle();
  clock += 1000;
  assert.deepEqual(changed, ["B"], "se entrega el estado actual para recapturar");
  assert.deepEqual(calibrated, [], "no se calibra con un extraño en la ventana");
  assert.equal(echo.frame("X"), "nuevo", "X no quedó aprendido como eco");
  echo.stop();
});

test("tras 3 calibraciones fallidas con ≥2 ecos desconocidos se acepta la pantalla y no se pide otra", async () => {
  let clock = 0;
  const changed: string[] = [];
  const calibrated: number[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => clock, () => calibrated.push(1));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 320));
  const dirty = async () => {
    echo.captureStart();
    echo.frame("A");
    echo.captureEnd();
    echo.frame("X");
    echo.frame("B");
    await settle();
    clock += 1000;
  };
  echo.painted(screencastFrameHash("B"));
  assert.equal(MAX_FAILED_CALIBRATIONS, 3);
  await dirty();
  await dirty();
  assert.deepEqual(changed, ["B", "B"], "las dos primeras sucias piden recaptura");
  await dirty();
  assert.deepEqual(changed, ["B", "B"], "al llegar al tope se acepta y no se pinta otra vez");
  assert.deepEqual(calibrated, [], "una calibración sucia no dispara confirmación");
  assert.equal(echo.frame("X"), "nuevo", "X no quedó aprendido como eco");
  echo.stop();
});

test("tras aceptar una calibración sucia, los ecos naturales de un gesto no reabren el bucle", async () => {
  let clock = 0;
  const changed: string[] = [];
  const calibrated: number[] = [];
  const echo = new ScreencastEcho((data) => changed.push(data), 300, () => clock, () => calibrated.push(1));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 320));
  const dirty = async () => {
    echo.captureStart();
    echo.frame("A");
    echo.captureEnd();
    echo.frame("X");
    echo.frame("B");
    await settle();
    clock += 1000;
  };
  const natural = async () => {
    echo.captureStart();
    echo.frame("A");
    echo.captureEnd();
    echo.frame("B");
    await settle();
    clock += 1000;
  };
  echo.painted(screencastFrameHash("B"));
  await dirty();
  await dirty();
  await dirty();
  assert.deepEqual(changed, ["B", "B"], "al tope se acepta y no se pide otra");
  // Reproduce el bucle de f97944d: un gesto lanza una captura cuyos ecos
  // naturales (A,B) contaban como cambio y se pedía otra, una y otra vez.
  for (let i = 0; i < 5; i++) await natural();
  assert.deepEqual(changed, ["B", "B"], "cinco capturas con ecos naturales no piden recaptura");
  assert.equal(calibrated.length, 1, "la primera ventana limpia calibra y aprende los ecos");
  assert.equal(echo.frame("A"), "ignorar", "A quedó aprendido tras la ventana limpia");
  assert.equal(echo.frame("X"), "nuevo", "X no se aprendió en las ventanas sucias");
  // Ya calibrada de verdad: un 777 que se revierte es cambio real.
  echo.captureStart();
  echo.frame("A");
  echo.captureEnd();
  echo.frame("X");
  echo.frame("B");
  await settle();
  assert.deepEqual(changed, ["B", "B", "B"], "un desconocido que se revierte, ya calibrado, se pinta");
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
  if (!condition()) throw new Error("la condición no se cumplió a tiempo");
}
/** Espera a que `probe` no cambie durante `stableMs` (reloj real, pero por condición, no un sleep fijo). */
async function untilStable(probe: () => number, stableMs: number, maxMs = 20_000): Promise<void> {
  const end = Date.now() + maxMs;
  let last = probe();
  let lastChange = Date.now();
  while (Date.now() < end) {
    await quiet(25);
    const value = probe();
    if (value !== last) {
      last = value;
      lastChange = Date.now();
    } else if (Date.now() - lastChange >= stableMs) return;
  }
  throw new Error(`no se estabilizó (último=${last})`);
}
const PAGE_STATIC = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><p id="n" style="font:32px/1.4 sans-serif;padding:24px">Saldo 120</p></body></html>`;

/** Sin cambios, la captura nítida no realimenta el screencast: como mucho 2 capturas y 3 fotogramas una vez estable. */
test("session.ts real: una página estática no realimenta la captura nítida (máx. 2 capturas y 3 fotogramas)", { timeout: 40_000 }, async () => {
  const live = await harness(PAGE_STATIC);
  try {
    await until(() => live.captures() >= 1 && live.frames.some((f) => f.sharp === true));
    await untilStable(() => live.captures() + live.frames.length, SHARP_QUIET_MS * 4);
    const captures = live.captures();
    const frames = live.frames.length;
    console.log(`[parpadeo] sesión real, página estática estable: capturas=${captures} fotogramas=${frames}`);
    assert.ok(captures <= 2, `capturas=${captures} (máximo 2)`);
    assert.ok(frames <= 3, `fotogramas=${frames} (máximo 3)`);
    assert.equal(live.frames.at(-1)?.sharp, true, "termina nítido");
    await untilStable(() => live.captures() + live.frames.length, SHARP_QUIET_MS * 4);
    assert.equal(live.captures(), captures, "en el silencio no hay más capturas");
    assert.equal(live.frames.length, frames, "en el silencio no hay más fotogramas");
  } finally {
    await live.close();
  }
});

test("session.ts real: un cambio real tras la captura se repinta y se captura de nuevo", { timeout: 40_000 }, async () => {
  const live = await harness(PAGE_STATIC);
  try {
    await until(() => live.captures() >= 2);
    await quiet(1_000);
    const before = live.captures();
    assert.equal(before, 2, `calibración + confirmación de la primera pantalla: ${before}`);
    await live.page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; });
    await until(() => live.captures() >= 4);
    await quiet(1_000);
    const kinds = live.frames.map((f) => (f.sharp ? "2x" : "1x"));
    console.log(`[parpadeo] sesión real, cambio real: capturas=${live.captures()} pintados=${kinds.join(",")}`);
    assert.ok(live.captures() >= 4, `tras el cambio, calibración y confirmación (capturas=${live.captures()})`);
    assert.ok(kinds.slice(0, 3).join(",") === "1x,2x,2x", kinds.join(","));
    assert.ok(kinds.includes("1x", 3), "el cambio se pinta en 1x");
    assert.equal(kinds.at(-1), "2x", "termina nítido");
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
  const shotText: string[] = [];
  const live = await harness(PAGE_STATIC, (page, send) => async (method, params) => {
    if (method === "Page.captureScreenshot") {
      if (armed) {
        armed = false;
        flips += 1;
        await page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 777"; });
      }
      const text = await page.evaluate(() => document.getElementById("n")?.textContent ?? "");
      const shot = await send(method, params);
      shotText.push(text);
      // Revertir en cuanto termina la captura, dentro de la ventana de eco (sin un 100 ms fijo).
      if (text === "Saldo 777") {
        await page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 120"; });
      }
      return shot;
    }
    return send(method, params);
  });
  try {
    await until(() => live.captures() >= 2 && live.frames.some((f) => f.sharp));
    await untilStable(() => live.captures(), SHARP_QUIET_MS * 2);
    assert.equal(shotText.at(-1), "Saldo 120");
    armed = true;
    await live.cast.send({ type: "wheel", x: 10, y: 10, canvasWidth: 775, canvasHeight: 885, deltaX: 0, deltaY: 0 });
    await until(() => flips === 1 && shotText.includes("Saldo 777") && shotText.at(-1) === "Saldo 120" && live.frames.at(-1)?.sharp === true);
    await untilStable(() => live.captures() + live.frames.length, SHARP_QUIET_MS * 2);
    console.log(`[parpadeo] cambio dentro de la captura: flips=${flips} capturas=${live.captures()} textos=${shotText.join("/")}`);
    assert.equal(flips, 1);
    assert.ok(shotText.includes("Saldo 777"), "hubo una captura de «Saldo 777»");
    assert.equal(shotText.at(-1), "Saldo 120", "la última captura es la de «Saldo 120», no la de 777");
    assert.equal(live.frames.at(-1)?.sharp, true, "termina nítido");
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

/**
 * El 777 en la PRIMERA captura tras un cambio real (calibración): la 2x no se puede
 * quedar en 777. Adaptado del test del Auditor (exp58), con aserción.
 */
test("session.ts real: un 777 en la primera captura tras una pantalla nueva no se queda (calibración)", { timeout: 40_000 }, async () => {
  let armed = false;
  let flips = 0;
  const live = await harness(PAGE_STATIC, (page, send) => async (method, params) => {
    if (method === "Page.captureScreenshot" && armed) {
      armed = false;
      flips += 1;
      await page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 777"; });
      const shot = await send(method, params);
      setTimeout(() => void page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; }), 100);
      return shot;
    }
    return send(method, params);
  });
  try {
    await until(() => live.captures() >= 2);
    await quiet(1_000);
    const before = live.captures();
    await live.page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; });
    armed = true;
    await until(() => flips === 1 && live.captures() >= before + 2);
    await quiet(1_500);
    const sharps = live.frames.filter((f) => f.sharp);
    const last = live.frames.at(-1)!;
    const cdp = await live.context.newCDPSession(live.page);
    const shot = await cdp.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 82,
      clip: { x: 0, y: 0, width: BROWSER_FINGERPRINT.viewport.width, height: BROWSER_FINGERPRINT.viewport.height, scale: 2 },
    }) as { data: string };
    const ref250 = Buffer.from(shot.data, "base64");
    await cdp.detach().catch(() => undefined);
    console.log(`[parpadeo] calibración: flips=${flips} capturas=${before}->${live.captures()} nitidas=${sharps.map((f) => f.jpeg.length).join("/")} ultimo=${last.sharp ? "2x" : "1x"} bytesUltimo=${last.jpeg.length} ref250=${ref250.length}`);
    assert.equal(flips, 1);
    assert.ok(live.captures() >= before + 2, `hace falta recaptura y confirmación (capturas=${live.captures()})`);
    assert.equal(last.sharp, true, "termina nítido");
    const mid = sharps.slice(before).find((f) => f.jpeg.length !== ref250.length && f.jpeg.length !== last.jpeg.length) ?? sharps[before];
    assert.notEqual(last.jpeg.length, mid?.jpeg.length, "la última 2x no es la de «Saldo 777»");
    assert.ok(Math.abs(last.jpeg.length - ref250.length) <= Math.abs(last.jpeg.length - (mid?.jpeg.length ?? 0)), "la última 2x está más cerca de «Saldo 250» que de 777");
  } finally {
    await live.close();
  }
});


/** El cursor de un textarea dentro de un iframe también apaga la captura nítida. */
test("session.ts real: con un textarea enfocado dentro de un iframe el cursor no reabre el bucle", { timeout: 40_000 }, async () => {
  const inner = `<!doctype html><html><body style="margin:0"><textarea id="t" style="width:500px;height:200px;font:24px sans-serif"></textarea></body></html>`;
  const form = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><iframe id="f" src="https://onlyfans.com/embed-form" style="width:100%;height:100vh;border:0"></iframe></body></html>`;
  const { chromium } = await import("playwright");
  const launched = await chromium.launch({ headless: true });
  try {
    const viewport = BROWSER_FINGERPRINT.viewport;
    const real = await launched.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
    await real.route("https://onlyfans.com/embed-form", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: inner }));
    await real.route("https://onlyfans.com/**", (route) => {
      if (route.request().url().includes("embed-form")) return route.fallback();
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: form });
    });
    const page = await real.newPage();
    await page.goto("https://onlyfans.com/my/notifications", { waitUntil: "load" });
    await page.frameLocator("#f").locator("#t").focus();
    const frames: Array<{ sharp: boolean }> = [];
    let captures = 0;
    const { startLiveCast } = await import("../live/session.ts");
    const cast = await startLiveCast({
      context: real,
      accountId: "acc-iframe",
      threadKey: "",
      fanKey: null,
      accountUserId: null,
      section: "notifications",
      onFrame: (frame) => frames.push({ sharp: frame.sharp === true }),
      onSharpCapture: () => { captures += 1; },
      onFile: () => undefined,
      onOwnMessage: () => undefined,
    });
    await quiet(9_000);
    console.log(`[parpadeo] textarea en iframe 9 s: capturas=${captures} fotogramas=${frames.length}`);
    assert.ok(captures <= 1, `capturas=${captures} (máximo 1 con el campo del iframe enfocado)`);
    await cast.stop();
  } finally {
    await launched.close();
  }
});
