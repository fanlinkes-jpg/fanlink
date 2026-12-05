import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import { BROWSER_FINGERPRINT } from "../sessions/browser-factory.ts";
import { startLiveCast, type LiveCast, type LiveFrame } from "../live/session.ts";
import { isRepeatScreencastFrame, isSharpCaptureFrame, jpegPixelSize, MAX_FAILED_CALIBRATIONS, ScreencastEcho, screencastFrameHash } from "../live/screencast-dedupe.ts";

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



type Step = { state: "ok" } | { state: "timeout" } | { state: "error"; error: unknown };

/** Espera `work` como mucho `ms` y dice cómo acabó: nunca esconde un rechazo ni un cuelgue. */
async function step(ms: number, work: () => Promise<unknown>): Promise<Step> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work).then((): Step => ({ state: "ok" }), (error: unknown): Step => ({ state: "error", error })),
      new Promise<Step>((resolve) => { timer = setTimeout(() => resolve({ state: "timeout" }), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const describeStep = (result: Step): string => (result.state === "error" ? `falló (${result.error instanceof Error ? result.error.message : String(result.error)})` : result.state === "timeout" ? "no terminó" : "ok");

/** Procesos principales de Chromium (no los `--type=`) que cuelgan de este proceso. Linux: /proc. */
function chromeMainPids(root = process.pid): number[] {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return [];
  }
  const parent = new Map<number, number>();
  const argv = new Map<number, string>();
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      parent.set(Number(entry), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
      argv.set(Number(entry), readFileSync(`/proc/${entry}/cmdline`, "utf8"));
    } catch {
      // el proceso terminó mientras se leía
    }
  }
  const descends = (pid: number): boolean => {
    for (let at = pid, hops = 0; at > 1 && hops < 64; at = parent.get(at) ?? 0, hops += 1) if (at === root) return true;
    return false;
  };
  return [...argv].filter(([pid, cmd]) => pid !== root && /chrom/i.test(cmd.split("\0")[0] ?? "") && !cmd.includes("--type=") && descends(pid)).map(([pid]) => pid);
}

function processAlive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return false;
  }
}

async function stillAlive(pids: number[], ms: number): Promise<number[]> {
  const end = Date.now() + ms;
  let alive = pids.filter(processAlive);
  while (alive.length > 0 && Date.now() < end) {
    await quiet(25);
    alive = alive.filter(processAlive);
  }
  return alive;
}

type Launched = { browser: Browser; pids: number[] };

/** Lanza Chromium y anota su proceso principal para poder matarlo si el cierre se cuelga. */
async function launchBrowser(deps: { launch: () => Promise<Browser>; mainPids: () => number[]; procAvailable: boolean } = {
  launch: () => chromium.launch({ headless: true, timeout: 30_000 }),
  mainPids: chromeMainPids,
  procAvailable: existsSync("/proc/self/stat"),
}): Promise<Launched> {
  const before = new Set(deps.mainPids());
  const browser = await deps.launch();
  const pids = deps.mainPids().filter((pid) => !before.has(pid));
  if (pids.length === 0 && deps.procAvailable) {
    // Sin pids no habría con qué matar un Chromium colgado: el cierre se saltaría el SIGKILL sin avisar.
    await browser.close().catch(() => undefined);
    throw new Error("launchBrowser: no se encontró el proceso principal de Chromium que cuelga de este proceso");
  }
  return { browser, pids };
}

const CLOSE_LIMITS = { close: 8_000, cdp: 5_000, exit: 2_000, kill: 2_000 };

/**
 * Cierra siempre el navegador y no deja procesos: `browser.close()` con tope; si no cierra
 * (cuelga o falla) se intenta SIEMPRE `Browser.close` por CDP; y si el proceso de Chromium
 * sigue vivo, SIGKILL. Un cierre colgado dejó un test de 10 s ocupando más de 4 minutos.
 */
async function closeBrowser({ browser, pids }: Launched, label: string, limits = CLOSE_LIMITS): Promise<void> {
  const notes: string[] = [];
  const closed = await step(limits.close, () => browser.close());
  if (closed.state !== "ok") {
    notes.push(`browser.close() ${describeStep(closed)}`);
    const viaCdp = await step(limits.cdp, async () => {
      const cdp = await browser.newBrowserCDPSession();
      await cdp.send("Browser.close");
    });
    notes.push(`Browser.close por CDP ${describeStep(viaCdp)}`);
  }
  let alive = await stillAlive(pids, limits.exit);
  if (alive.length > 0) {
    for (const pid of alive) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ya no está
      }
    }
    notes.push(`SIGKILL a ${alive.join(",")}`);
    alive = await stillAlive(alive, limits.kill);
  }
  if (notes.length > 0) console.warn(`[parpadeo] ${label}: ${notes.join("; ")}`);
  assert.deepEqual(alive, [], `${label}: quedan procesos de Chromium vivos`);
}

test("closeBrowser: si close() se cuelga se intenta Browser.close por CDP y, si el proceso sigue, se mata", async () => {
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  const pid = child.pid!;
  let cdpTried = false;
  const browser = {
    close: () => new Promise<void>(() => undefined),
    newBrowserCDPSession: async () => {
      cdpTried = true;
      throw new Error("sin CDP");
    },
  } as unknown as Browser;
  try {
    await closeBrowser({ browser, pids: [pid] }, "prueba", { close: 100, cdp: 100, exit: 100, kill: 2_000 });
    assert.equal(cdpTried, true, "con close() colgado se intenta Browser.close por CDP");
    assert.equal(processAlive(pid), false, "el proceso se mató con SIGKILL");
  } finally {
    child.kill("SIGKILL");
  }
});

test("closeBrowser: si close() rechaza no se salta Browser.close por CDP", async () => {
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  const pid = child.pid!;
  let cdpSent: string | null = null;
  const browser = {
    close: async () => {
      throw new Error("close roto");
    },
    newBrowserCDPSession: async () => ({
      send: async (method: string) => {
        cdpSent = method;
        child.kill("SIGKILL");
      },
    }),
  } as unknown as Browser;
  try {
    await closeBrowser({ browser, pids: [pid] }, "prueba", { close: 100, cdp: 1_000, exit: 1_000, kill: 1_000 });
    assert.equal(cdpSent, "Browser.close", "un close() que rechaza no cuenta como cerrado");
    assert.equal(processAlive(pid), false);
  } finally {
    child.kill("SIGKILL");
  }
});

/** node con «chrom» en argv[0]: sirve para probar chromeMainPids sin lanzar un Chromium. */
function fakeChromeBin(): { dir: string; bin: string } {
  const dir = mkdtempSync(join(tmpdir(), "fake-chrome-"));
  const bin = join(dir, "chromium-fake");
  symlinkSync(process.execPath, bin);
  return { dir, bin };
}

test("chromeMainPids: lista un Chromium hijo de este proceso y no uno ajeno (otro agente)", async () => {
  const { dir, bin } = fakeChromeBin();
  const kill = (pid: number | undefined) => {
    if (!pid) return;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ya no está
    }
  };
  let mine: number | undefined;
  let foreign: number | undefined;
  try {
    // node como «chromium»: espera 60 s. Descendiente directo de este proceso.
    const child = spawn(bin, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    mine = child.pid!;
    // Ajeno: lo lanza un sh que termina, así que queda huérfano (colgando de init, no de este proceso).
    const launcher = spawn("sh", ["-c", `"${bin}" -e "setTimeout(() => {}, 60000)" >/dev/null 2>&1 & echo $!`], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    launcher.stdout!.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    await new Promise((resolve) => launcher.once("close", resolve));
    foreign = Number(out.trim());
    assert.ok(Number.isInteger(foreign) && foreign > 1, `pid del Chromium ajeno: «${out}»`);
    // Esperar a que el huérfano se haya reparentado y a que ambos tengan ya su argv[0].
    const end = Date.now() + 5_000;
    let listed = chromeMainPids();
    while (Date.now() < end && !listed.includes(mine)) {
      await quiet(25);
      listed = chromeMainPids();
    }
    assert.ok(listed.includes(mine), "el Chromium hijo de este proceso sí se lista");
    assert.ok(!listed.includes(foreign), "un Chromium que no cuelga de este proceso no se lista (no se mataría)");
  } finally {
    kill(mine);
    kill(foreign);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("launchBrowser: falla si no identifica el proceso principal de Chromium (y cierra el navegador)", async () => {
  let closed = false;
  const fake = { close: async () => { closed = true; } } as unknown as Browser;
  await assert.rejects(
    launchBrowser({ launch: async () => fake, mainPids: () => [], procAvailable: true }),
    /no se encontró el proceso principal de Chromium/,
  );
  assert.equal(closed, true, "el navegador lanzado se cierra antes de fallar");
  // Sin /proc (no Linux) no hay forma de saberlo: no se exige.
  const launched = await launchBrowser({ launch: async () => fake, mainPids: () => [], procAvailable: false });
  assert.deepEqual(launched.pids, []);
  // Con un pid nuevo, lo devuelve.
  let calls = 0;
  const found = await launchBrowser({ launch: async () => fake, mainPids: () => (calls++ === 0 ? [10] : [10, 42]), procAvailable: true });
  assert.deepEqual(found.pids, [42]);
});

test("un fotograma al tamaño de la captura nítida (2x del viewport) se reconoce y uno 1x no", () => {
  const viewport = { width: 1440, height: 900 };
  assert.equal(isSharpCaptureFrame({ deviceWidth: 2880, deviceHeight: 1800 }, viewport), true);
  assert.equal(isSharpCaptureFrame({ deviceWidth: 1440, deviceHeight: 900 }, viewport), false);
  assert.equal(isSharpCaptureFrame({ deviceWidth: 2880, deviceHeight: 900 }, viewport), false);
  assert.equal(isSharpCaptureFrame({}, viewport), false);
  assert.equal(isSharpCaptureFrame(undefined, viewport), false);
  // La imagen manda: metadata del 1x pero píxeles de la captura (lo medido en el fallo) también es un artefacto.
  assert.equal(isSharpCaptureFrame({ deviceWidth: 1440, deviceHeight: 900 }, viewport, { width: 2880, height: 1800 }), true);
  assert.equal(isSharpCaptureFrame(undefined, viewport, { width: 2880, height: 1800 }), true);
  assert.equal(isSharpCaptureFrame({ deviceWidth: 1440, deviceHeight: 900 }, viewport, { width: 1440, height: 900 }), false);
  assert.equal(isSharpCaptureFrame({ deviceWidth: 1440, deviceHeight: 900 }, viewport, null), false);
});

/** JPEG mínimo (solo cabeceras) con relleno, un APPn grande (p. ej. un perfil ICC) antes del SOF y las dimensiones indicadas. */
function fakeJpegHeader(width: number, height: number, appBytes = 0): string {
  const be = (n: number) => Buffer.from([n >> 8, n & 0xff]);
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0]), be(16), Buffer.alloc(14, 0x41)];
  if (appBytes > 0) parts.push(Buffer.from([0xff, 0xe2]), be(appBytes + 2), Buffer.alloc(appBytes, 0x42));
  parts.push(Buffer.from([0xff, 0xff])); // relleno antes del marcador
  parts.push(Buffer.from([0xff, 0xdb]), be(67), Buffer.alloc(65, 1));
  parts.push(Buffer.from([0xff, 0xc0]), be(17), Buffer.from([8]), be(height), be(width), Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
  parts.push(Buffer.from([0xff, 0xda, 0x00, 0x0c, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]), Buffer.alloc(50, 0x55), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts).toString("base64");
}

test("jpegPixelSize: lee ancho y alto del SOF sin decodificar, también tras un APPn grande; null si no hay JPEG", () => {
  assert.deepEqual(jpegPixelSize(fakeJpegHeader(1440, 900)), { width: 1440, height: 900 });
  assert.deepEqual(jpegPixelSize(fakeJpegHeader(2880, 1800)), { width: 2880, height: 1800 });
  assert.deepEqual(jpegPixelSize(fakeJpegHeader(2880, 1800, 40_000)), { width: 2880, height: 1800 }, "tras un APP2 de 40 KB");
  assert.equal(jpegPixelSize(Buffer.from("no es un jpeg").toString("base64")), null);
  assert.equal(jpegPixelSize(""), null);
  assert.equal(jpegPixelSize(fakeJpegHeader(2880, 1800).slice(0, 12)), null, "truncado antes del SOF");
});

/** Chromium real + session.ts real: solo el sitio es un HTML local servido como onlyfans.com. */
type Harness = {
  page: Page;
  context: BrowserContext;
  frames: Array<{ t: number; sharp: boolean; jpeg: Buffer; width: number; height: number }>;
  captures: () => number;
  cast: LiveCast;
  close: () => Promise<void>;
};

type WrapSend = (page: Page, send: (method: string, params?: unknown) => Promise<unknown>) => (method: string, params?: unknown) => Promise<unknown>;

async function harness(html: string, wrapSend?: WrapSend, onSession?: (session: CDPSession) => void): Promise<Harness> {
  const launched = await launchBrowser();
  try {
    return await harnessOn(launched, html, wrapSend, onSession);
  } catch (error) {
    // Si el montaje falla a medias el test no llega a su finally: el navegador se cierra aquí.
    await closeBrowser(launched, "montaje").catch(() => undefined);
    throw error;
  }
}

async function harnessOn({ browser, pids }: Launched, html: string, wrapSend?: WrapSend, onSession?: (session: CDPSession) => void): Promise<Harness> {
  const viewport = BROWSER_FINGERPRINT.viewport;
  const real = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
  await real.route("https://onlyfans.com/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
  const page = await real.newPage();
  await page.goto("https://onlyfans.com/my/notifications", { waitUntil: "load", timeout: 20_000 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  // El contexto es el real; solo se puede envolver el envío CDP de la sesión de screencast para provocar un cambio en la captura.
  const context = new Proxy(real, {
    get(target, prop) {
      if (prop === "newCDPSession") {
        return async (...args: Parameters<BrowserContext["newCDPSession"]>) => {
          const session = await target.newCDPSession(...args);
          onSession?.(session);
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
    onFrame: (frame: LiveFrame) => frames.push({ t: Date.now(), sharp: frame.sharp === true, jpeg: frame.jpeg, width: frame.width, height: frame.height }),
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
      const stopped = await step(5_000, () => cast.stop());
      if (stopped.state !== "ok") console.warn(`[parpadeo] cierre: cast.stop() ${describeStep(stopped)}`);
      await closeBrowser({ browser, pids }, "cierre");
    },
  };
}

const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Espera a una condición (hasta `ms`): el CI va lento y los tiempos fijos eran frágiles. */
async function until(condition: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition() && Date.now() < end) await quiet(25);
}

/**
 * Última captura nítida (2x). Tras `captureScreenshot`, Chromium puede emitir un
 * fotograma 1x de eco del screencast fuera de la ventana de 300 ms: ese 1x puede
 * quedar al final de `frames` sin invalidar la 2x del estado final.
 */
function lastSharp(frames: Harness["frames"]) {
  for (let i = frames.length - 1; i >= 0; i -= 1) if (frames[i]!.sharp) return frames[i];
  return undefined;
}

/**
 * Espera a que no lleguen más capturas nítidas durante `stableMs`.
 * Sustituye a un `quiet()` fijo, que a veces cae en medio de la confirmación o de un eco.
 */
async function untilQuietCaptures(live: Harness, stableMs: number, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  let n = live.captures();
  let since = Date.now();
  while (Date.now() < end) {
    const now = live.captures();
    if (now !== n) {
      n = now;
      since = Date.now();
    }
    if (Date.now() - since >= stableMs) return true;
    await quiet(25);
  }
  return Date.now() - since >= stableMs;
}
const PAGE_STATIC = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><p id="n" style="font:32px/1.4 sans-serif;padding:24px">Saldo 120</p></body></html>`;

/**
 * Sin cambios, la captura nítida no realimenta el screencast. Se espera a
 * calibración + confirmación (exactamente 2 capturas), y luego 10 s sin más
 * capturas ni fotogramas. No se exige que el último de la lista sea 2x.
 */
test("session.ts real: una página estática no realimenta la captura nítida (sin capturas de más en 10 s)", { timeout: 60_000 }, async () => {
  const live = await harness(PAGE_STATIC);
  try {
    await until(() => live.captures() >= 2 && lastSharp(live.frames) != null);
    assert.ok(await untilQuietCaptures(live, 800), `la página estática no se estabilizó (capturas=${live.captures()})`);
    const startCaptures = live.captures();
    const startFrames = live.frames.length;
    assert.ok(lastSharp(live.frames), "hay una captura nítida del estado final");
    await quiet(10_000);
    const extraCaptures = live.captures() - startCaptures;
    const extraFrames = live.frames.length - startFrames;
    console.log(`[parpadeo] sesión real, página estática 10 s: capturas=${live.captures()} (inicio=${startCaptures}, más ${extraCaptures}) fotogramas=${live.frames.length} (inicio=${startFrames}, más ${extraFrames})`);
    assert.equal(startCaptures, 2, `capturas al estabilizar=${startCaptures} (calibración + confirmación)`);
    assert.equal(extraCaptures, 0, `capturas de más en 10 s=${extraCaptures} (la nítida no debe realimentar)`);
    assert.equal(extraFrames, 0, `fotogramas de más en 10 s=${extraFrames}`);
    assert.ok(lastSharp(live.frames), "sigue habiendo una captura nítida del estado final");
  } finally {
    await live.close();
  }
});

/**
 * Medido en Chromium real: durante y justo después de `Page.captureScreenshot` con clip.scale=2 llegan,
 * además de los ecos 1x, fotogramas del screencast al tamaño de la captura (2880x1800), a veces tarde.
 * Contados como estados nuevos hacían pintar un 1x y pedir otra captura nítida en una página quieta.
 * Aquí se inyecta uno en la sesión real, ya estabilizada: ni se pinta ni pide captura. El control
 * con un fotograma 1x nuevo comprueba que la inyección llega a la sesión (ese sí se pinta).
 */
test("session.ts real: un fotograma del screencast al tamaño de la captura nítida no se pinta ni pide otra captura", { timeout: 60_000 }, async () => {
  const sessions: CDPSession[] = [];
  const live = await harness(PAGE_STATIC, undefined, (session) => sessions.push(session));
  try {
    await until(() => live.captures() >= 2 && lastSharp(live.frames) != null);
    assert.ok(await untilQuietCaptures(live, 800), `la página estática no se estabilizó (capturas=${live.captures()})`);
    assert.ok(sessions.length >= 1, "la sesión de screencast está disponible");
    const emit = (width: number, height: number, tag: string) => {
      const jpeg = live.frames.find((f) => !f.sharp)!.jpeg;
      const payload = { data: Buffer.concat([jpeg, Buffer.from(tag)]).toString("base64"), sessionId: 987654, metadata: { deviceWidth: width, deviceHeight: height } };
      for (const session of sessions) (session as unknown as { emit(event: string, payload: unknown): boolean }).emit("Page.screencastFrame", payload);
    };
    const capturesBefore = live.captures();
    const framesBefore = live.frames.length;
    emit(BROWSER_FINGERPRINT.viewport.width * 2, BROWSER_FINGERPRINT.viewport.height * 2, "tarde-2x");
    await quiet(2_000);
    assert.equal(live.frames.length, framesBefore, "el fotograma 2x no se pinta");
    assert.equal(live.captures(), capturesBefore, "el fotograma 2x no pide otra captura nítida");
    emit(BROWSER_FINGERPRINT.viewport.width, BROWSER_FINGERPRINT.viewport.height, "control-1x");
    await until(() => live.frames.length > framesBefore, 3_000);
    assert.ok(live.frames.length > framesBefore && live.frames[framesBefore]!.sharp === false, "el control 1x sí se pinta (la inyección llega a la sesión)");
  } finally {
    await live.close();
  }
});

/**
 * Medido en Chromium real (traza bajo carga): durante la captura de confirmación llegó un fotograma con
 * `deviceWidth/Height` 1440x900 pero la imagen a 2880x1800 (47988 caracteres base64 contra 13540 del 1x). La metadata
 * no lo delataba, entraba en la ventana de eco como «cambio», se pintaba y pedía 3 capturas más en una página quieta.
 * Se inyecta la propia captura 2x con metadata 1x: ni se pinta ni pide captura.
 */
test("session.ts real: un fotograma con metadata 1x pero imagen a 2x no se pinta ni pide otra captura", { timeout: 60_000 }, async () => {
  const sessions: CDPSession[] = [];
  const live = await harness(PAGE_STATIC, undefined, (session) => sessions.push(session));
  try {
    await until(() => live.captures() >= 2 && lastSharp(live.frames) != null);
    assert.ok(await untilQuietCaptures(live, 800), `la página estática no se estabilizó (capturas=${live.captures()})`);
    const sharp = lastSharp(live.frames)!;
    assert.deepEqual(jpegPixelSize(sharp.jpeg.toString("base64")), { width: BROWSER_FINGERPRINT.viewport.width * 2, height: BROWSER_FINGERPRINT.viewport.height * 2 }, "la captura real de Chromium es 2x");
    const one = live.frames.find((f) => !f.sharp)!;
    assert.deepEqual(jpegPixelSize(one.jpeg.toString("base64")), { width: BROWSER_FINGERPRINT.viewport.width, height: BROWSER_FINGERPRINT.viewport.height }, "el fotograma del screencast es 1x");
    const emit = (jpeg: Buffer, tag: string) => {
      const payload = { data: Buffer.concat([jpeg, Buffer.from(tag)]).toString("base64"), sessionId: 987655, metadata: { deviceWidth: BROWSER_FINGERPRINT.viewport.width, deviceHeight: BROWSER_FINGERPRINT.viewport.height } };
      for (const session of sessions) (session as unknown as { emit(event: string, payload: unknown): boolean }).emit("Page.screencastFrame", payload);
    };
    const capturesBefore = live.captures();
    const framesBefore = live.frames.length;
    emit(sharp.jpeg, "2x-con-metadata-1x");
    await quiet(2_000);
    assert.equal(live.frames.length, framesBefore, "el fotograma con imagen 2x no se pinta aunque su metadata diga 1x");
    assert.equal(live.captures(), capturesBefore, "y no pide otra captura nítida");
    emit(one.jpeg, "control-1x-real");
    await until(() => live.frames.length > framesBefore, 3_000);
    assert.ok(live.frames.length > framesBefore && live.frames[framesBefore]!.sharp === false, "el control 1x sí se pinta (la inyección llega a la sesión)");
  } finally {
    await live.close();
  }
});

/**
 * R1: el viewport de la sesión solo cambia si `Emulation.setDeviceMetricsOverride` se resuelve. Si falla y se
 * asignara igualmente, con un panel justo a la mitad del real (720x450) los fotogramas reales de 1440x900
 * pasarían por «capturas nítidas» (2x del viewport supuesto) y se descartarían sin pintar ni autocorregirse.
 */
test("session.ts real: si Emulation.setDeviceMetricsOverride falla, el viewport no cambia y un cambio real se sigue pintando", { timeout: 40_000 }, async () => {
  const half = { width: BROWSER_FINGERPRINT.viewport.width / 2, height: BROWSER_FINGERPRINT.viewport.height / 2 };
  let overrides = 0;
  const live = await harness(PAGE_STATIC, (_page, send) => async (method, params) => {
    if (method === "Emulation.setDeviceMetricsOverride") {
      overrides += 1;
      throw new Error("override rechazado");
    }
    return send(method, params);
  });
  try {
    await until(() => live.captures() >= 2 && lastSharp(live.frames) != null);
    assert.ok(await untilQuietCaptures(live, 800), `la página estática no se estabilizó (capturas=${live.captures()})`);
    await live.cast.send({ type: "resize", width: half.width, height: half.height });
    assert.equal(overrides, 1, "el resize intentó el override (y falló)");
    const before = live.frames.length;
    await live.page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; });
    await until(() => live.frames.slice(before).some((f) => !f.sharp), 5_000);
    const repainted = live.frames.slice(before).find((f) => !f.sharp);
    assert.ok(repainted, "el cambio real se pinta en 1x: sus fotogramas de 1440x900 no se confunden con capturas nítidas");
    assert.deepEqual([repainted!.width, repainted!.height], [BROWSER_FINGERPRINT.viewport.width, BROWSER_FINGERPRINT.viewport.height], "el viewport de la sesión sigue siendo el real");
    // Un segundo resize al mismo tamaño reintenta el override (no se dio por aplicado).
    await live.cast.send({ type: "resize", width: half.width, height: half.height });
    assert.equal(overrides, 2, "al fallar no se marca como aplicado: el siguiente resize reintenta");
  } finally {
    await live.close();
  }
});

test("session.ts real: un cambio real tras la captura se repinta y se captura de nuevo", { timeout: 40_000 }, async () => {
  const live = await harness(PAGE_STATIC);
  try {
    await until(() => live.captures() >= 2 && lastSharp(live.frames) != null);
    assert.ok(await untilQuietCaptures(live, 800), `la primera pantalla no se estabilizó (capturas=${live.captures()})`);
    const before = live.captures();
    const calm = lastSharp(live.frames)!.jpeg;
    const atChange = live.frames.length;
    const initialKinds = live.frames.map((f) => (f.sharp ? "2x" : "1x"));
    assert.ok(before >= 2, `calibración + confirmación de la primera pantalla: ${before}`);
    assert.ok(initialKinds.filter((k) => k === "2x").length >= 2 && initialKinds[0] === "1x", `inicio=${initialKinds.join(",")}`);
    await live.page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; });
    await until(() => live.captures() >= before + 2 && lastSharp(live.frames)?.jpeg.equals(calm) === false && live.frames.slice(atChange).some((f) => !f.sharp));
    await quiet(1_000);
    const kinds = live.frames.map((f) => (f.sharp ? "2x" : "1x"));
    const sharp = lastSharp(live.frames);
    console.log(`[parpadeo] sesión real, cambio real: capturas=${live.captures()} pintados=${kinds.join(",")}`);
    assert.ok(live.captures() >= before + 2, `tras el cambio, calibración y confirmación (capturas=${live.captures()})`);
    assert.ok(live.frames.slice(atChange).some((f) => !f.sharp), "el cambio se pinta en 1x");
    assert.ok(sharp, "hay una captura nítida del estado final");
    assert.ok(!sharp!.jpeg.equals(calm), "la última 2x es la de «Saldo 250», no la de 120 (buffer distinto)");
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
    await until(() => live.captures() >= 2 && lastSharp(live.frames) != null);
    assert.ok(await untilQuietCaptures(live, 800), `la pantalla en calma no se estabilizó (capturas=${live.captures()})`);
    const calm = lastSharp(live.frames)!.jpeg;
    armed = true;
    await live.cast.send({ type: "wheel", x: 10, y: 10, canvasWidth: 775, canvasHeight: 885, deltaX: 0, deltaY: 0 });
    await until(() => flips === 1 && live.captures() >= 4 && lastSharp(live.frames)?.jpeg.equals(calm) === true);
    await quiet(500);
    const sharps = live.frames.filter((f) => f.sharp);
    const sharp = lastSharp(live.frames);
    console.log(`[parpadeo] cambio dentro de la captura: flips=${flips} capturas=${live.captures()} nitidas=${sharps.length} bytes=${sharps.map((f) => f.jpeg.length).join("/")} ultimo=${live.frames.at(-1)?.sharp ? "2x" : "1x"}`);
    assert.equal(flips, 1);
    assert.ok(sharps.length >= 4, `tras revertir debe haber otra 2x (nítidas=${sharps.length})`);
    assert.ok(sharp, "hay una captura nítida del estado final");
    assert.ok(sharp!.jpeg.equals(calm), "la última 2x es byte a byte la de «Saldo 120», no la de 777");
    assert.ok(sharps.some((f) => !f.jpeg.equals(calm)), "hubo una 2x intermedia de «Saldo 777»");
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
    await until(() => live.captures() >= 2 && lastSharp(live.frames) != null);
    assert.ok(await untilQuietCaptures(live, 800), `la primera pantalla no se estabilizó (capturas=${live.captures()})`);
    const before = live.captures();
    await live.page.evaluate(() => { document.getElementById("n")!.textContent = "Saldo 250"; });
    armed = true;
    await until(() => flips === 1 && live.captures() >= before + 2 && lastSharp(live.frames) != null);
    await quiet(1_500);
    const sharps = live.frames.filter((f) => f.sharp);
    const sharp = lastSharp(live.frames);
    const cdp = await live.context.newCDPSession(live.page);
    const shot = await cdp.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 82,
      clip: { x: 0, y: 0, width: BROWSER_FINGERPRINT.viewport.width, height: BROWSER_FINGERPRINT.viewport.height, scale: 2 },
    }) as { data: string };
    const ref250 = Buffer.from(shot.data, "base64");
    await cdp.detach().catch(() => undefined);
    console.log(`[parpadeo] calibración: flips=${flips} capturas=${before}->${live.captures()} nitidas=${sharps.map((f) => f.jpeg.length).join("/")} ultimo=${live.frames.at(-1)?.sharp ? "2x" : "1x"} bytesNitida=${sharp?.jpeg.length} ref250=${ref250.length}`);
    assert.equal(flips, 1);
    assert.ok(live.captures() >= before + 2, `hace falta recaptura y confirmación (capturas=${live.captures()})`);
    assert.ok(sharp, "hay una captura nítida del estado final");
    assert.ok(sharp!.jpeg.equals(ref250), "la última 2x es byte a byte la de «Saldo 250», no la de 777");
    assert.ok(sharps.slice(before).some((f) => !f.jpeg.equals(ref250)), "hubo una 2x intermedia de «Saldo 777»");
  } finally {
    await live.close();
  }
});


/** El cursor de un textarea dentro de un iframe también apaga la captura nítida. */
test("session.ts real: con un textarea enfocado dentro de un iframe el cursor no reabre el bucle", { timeout: 40_000 }, async () => {
  const inner = `<!doctype html><html><body style="margin:0"><textarea id="t" style="width:500px;height:200px;font:24px sans-serif"></textarea></body></html>`;
  const form = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f4f4"><iframe id="f" src="https://onlyfans.com/embed-form" style="width:100%;height:100vh;border:0"></iframe></body></html>`;
  const launched = await launchBrowser();
  try {
    const viewport = BROWSER_FINGERPRINT.viewport;
    const real = await launched.browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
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
    await closeBrowser(launched, "iframe");
  }
});
