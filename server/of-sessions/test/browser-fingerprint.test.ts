import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { after, test } from "node:test";
import { chromium, type BrowserContext } from "playwright";
import { armPageFingerprint } from "../sessions/page-fingerprint.ts";
import {
  DISPLAY_SIZE,
  persistentContextLaunchOptions,
  type PersistentLaunchOptions,
} from "../sessions/browser-factory.ts";

type Mode = {
  name: "login" | "lectura" | "vista";
  options: PersistentLaunchOptions;
  headed: boolean;
};

const MODES: Mode[] = [
  { name: "login", options: { headless: false, identity: "mac" }, headed: true },
  { name: "lectura", options: { headless: true, identity: "mac" }, headed: false },
  { name: "vista", options: { headless: false, live: "window", minimized: false, identity: "mac" }, headed: true },
];

const MAC_ENV: NodeJS.ProcessEnv = { FANLINK_BROWSER_IDENTITY: "mac" };

function pickedHeaders(req: IncomingMessage): { secChUa: string; acceptLanguage: string; userAgent: string } {
  return {
    secChUa: String(req.headers["sec-ch-ua"] ?? ""),
    acceptLanguage: String(req.headers["accept-language"] ?? ""),
    userAgent: String(req.headers["user-agent"] ?? ""),
  };
}

async function startLocalPage(): Promise<{ url: string; headers: ReturnType<typeof pickedHeaders>[]; close: () => Promise<void> }> {
  const headers: ReturnType<typeof pickedHeaders>[] = [];
  const server = createServer((req, res) => {
    headers.push(pickedHeaders(req));
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end("<!doctype html><title>fanlink</title><p>ok</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("sin puerto");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    headers,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function startXvfb(): Promise<{ display: string; stop: () => void } | null> {
  if (process.platform !== "linux" || !existsSync("/usr/bin/Xvfb")) return null;
  for (let display = 70; display < 90; display += 1) {
    if (existsSync(`/tmp/.X${display}-lock`) || existsSync(`/tmp/.X11-unix/X${display}`)) continue;
    const child: ChildProcess = spawn("/usr/bin/Xvfb", [`:${display}`, "-screen", "0", "1920x1080x24", "-ac", "+extension", "RANDR"], {
      stdio: "ignore",
    });
    const ready = await new Promise<boolean>((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (existsSync(`/tmp/.X11-unix/X${display}`)) return resolve(true);
        if (Date.now() - started > 3_000) return resolve(false);
        setTimeout(tick, 50);
      };
      child.once("exit", () => resolve(false));
      tick();
    });
    if (!ready) {
      child.kill("SIGTERM");
      continue;
    }
    return {
      display: `:${display}`,
      stop: () => {
        child.kill("SIGTERM");
      },
    };
  }
  return null;
}

async function measureContext(options: PersistentLaunchOptions, url: string, env: NodeJS.ProcessEnv) {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-fp-"));
  const launch = persistentContextLaunchOptions(options, MAC_ENV);
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(dir, {
      ...launch,
      // Si el modo es headed de verdad, las opciones ya lo dicen; si no, forzamos headless
      // aunque la vista ponga headless:false (no hace falta pantalla en CI).
      headless: options.headless,
      ...(env.DISPLAY && !options.headless ? { env } : {}),
    });
    await armPageFingerprint(context, MAC_ENV);
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    const probe = await page.evaluate(() => {
      const nav = navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string; version: string }> } };
      return {
        webdriver: navigator.webdriver,
        ua: navigator.userAgent,
        brands: nav.userAgentData?.brands?.map((item) => `${item.brand} ${item.version}`) ?? [],
        screenWidth: screen.width,
        screenHeight: screen.height,
        outerWidth: window.outerWidth,
        outerHeight: window.outerHeight,
      };
    });
    return probe;
  } finally {
    await context?.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Por defecto los tres modos van headless (más liviano en CI y en `npm test` en paralelo).
 * Con FANLINK_FP_HEADED=1 se arranca un Xvfb 1920x1080 y login/vista van con ventana,
 * como en el servidor. Eso ya se midió en el box (Chrome 156, Playwright 1.64).
 */
const xvfb = process.env.FANLINK_FP_HEADED === "1" ? await startXvfb() : null;
after(() => xvfb?.stop());

for (const mode of MODES) {
  test(
    `contexto ${mode.name}: webdriver oculto, screen coherente con outer y sin HeadlessChrome en Sec-CH-UA`,
    { timeout: 90_000 },
    async (t) => {
      const headed = Boolean(mode.headed && xvfb);
      if (mode.headed && !headed) {
        t.diagnostic("login/vista en headless (FANLINK_FP_HEADED=1 para Xvfb 1920x1080, ya verificado en el box)");
      }
      const site = await startLocalPage();
      try {
        const env: NodeJS.ProcessEnv = { ...process.env, ...MAC_ENV, ...(headed && xvfb ? { DISPLAY: xvfb.display } : {}) };
        const probe = await measureContext({ ...mode.options, headless: headed ? false : true }, site.url, env);
        assert.equal(probe.webdriver, false, `${mode.name} navigator.webdriver`);
        assert.equal(probe.ua.includes("HeadlessChrome"), false, `${mode.name} UA`);
        assert.equal(probe.brands.some((item) => item.includes("HeadlessChrome")), false, `${mode.name} brands`);
        assert.equal(probe.screenWidth, DISPLAY_SIZE.width, `${mode.name} screen.width`);
        assert.equal(probe.screenHeight, DISPLAY_SIZE.height, `${mode.name} screen.height`);
        if (probe.outerWidth > 0 && probe.outerHeight > 0) {
          assert.ok(probe.outerWidth <= probe.screenWidth, `${mode.name} outer ${probe.outerWidth} > screen ${probe.screenWidth}`);
          assert.ok(probe.outerHeight <= probe.screenHeight, `${mode.name} outer ${probe.outerHeight} > screen ${probe.screenHeight}`);
        }
        const request = site.headers.at(-1);
        assert.ok(request, `${mode.name} sin petición`);
        assert.equal(request.secChUa.includes("HeadlessChrome"), false, `${mode.name} Sec-CH-UA=${request.secChUa}`);
        assert.equal(request.userAgent.includes("HeadlessChrome"), false, `${mode.name} request UA`);
        assert.match(request.acceptLanguage, /es-ES/);
        assert.equal(/q=0\.9;q=/.test(request.acceptLanguage), false, `${mode.name} Accept-Language malformado: ${request.acceptLanguage}`);
      } finally {
        await site.close();
      }
    },
  );
}
