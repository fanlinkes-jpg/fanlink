import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { after, test } from "node:test";
import { chromium, type BrowserContext, type Page } from "playwright";
import { armPageFingerprint, newArmedPage } from "../sessions/page-fingerprint.ts";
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

type LocaleProbe = { language: string; languages: string[]; intl: string };

async function listenWith(handler: (req: IncomingMessage, headers: ReturnType<typeof pickedHeaders>[]) => string): Promise<{
  url: string;
  headers: ReturnType<typeof pickedHeaders>[];
  close: () => Promise<void>;
}> {
  const headers: ReturnType<typeof pickedHeaders>[] = [];
  const server = createServer((req, res) => {
    headers.push(pickedHeaders(req));
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(handler(req, headers));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("sin puerto");
  return {
    url: `http://127.0.0.1:${address.port}`,
    headers,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

/** Página principal y un iframe en otro origen (otro puerto), como el captcha. */
async function startLocalPage(): Promise<{
  url: string;
  iframeUrl: string;
  headers: ReturnType<typeof pickedHeaders>[];
  iframeHeaders: ReturnType<typeof pickedHeaders>[];
  close: () => Promise<void>;
}> {
  const iframe = await listenWith(() => "<!doctype html><title>iframe</title><p>iframe</p>");
  const main = await listenWith(() => `<!doctype html><title>fanlink</title><iframe id="f" src="${iframe.url}/iframe"></iframe>`);
  return {
    url: `${main.url}/`,
    iframeUrl: `${iframe.url}/iframe`,
    headers: main.headers,
    iframeHeaders: iframe.headers,
    close: async () => {
      await main.close();
      await iframe.close();
    },
  };
}

function readLocale(): LocaleProbe {
  return {
    language: navigator.language,
    languages: [...navigator.languages],
    intl: Intl.DateTimeFormat().resolvedOptions().locale,
  };
}

async function localeOfIframe(page: Page): Promise<LocaleProbe | null> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const frame = page.frames().find((item) => item.url().includes("/iframe"));
    if (frame) {
      try {
        return await frame.evaluate(readLocale);
      } catch {
        // El frame aún no está listo.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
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

type Measured = {
  kind: "pestaña inicial" | "newArmedPage";
  probe: {
    webdriver: boolean;
    ua: string;
    brands: string[];
    screenWidth: number;
    screenHeight: number;
    outerWidth: number;
    outerHeight: number;
    language: string;
    languages: string[];
    intl: string;
  };
  iframe: LocaleProbe | null;
  request: ReturnType<typeof pickedHeaders> | undefined;
  iframeRequest: ReturnType<typeof pickedHeaders> | undefined;
};

/** Mide la pestaña inicial y una pestaña nueva (newPage + goto) del mismo contexto. */
async function measureContext(
  options: PersistentLaunchOptions,
  site: { url: string; headers: ReturnType<typeof pickedHeaders>[]; iframeHeaders: ReturnType<typeof pickedHeaders>[] },
  env: NodeJS.ProcessEnv,
): Promise<Measured[]> {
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
    const measure = async (kind: Measured["kind"], page: Page): Promise<Measured> => {
      const before = site.headers.length;
      const beforeIframe = site.iframeHeaders.length;
      await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 20_000 });
      const iframe = await localeOfIframe(page);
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
          language: navigator.language,
          languages: [...navigator.languages],
          intl: Intl.DateTimeFormat().resolvedOptions().locale,
        };
      });
      return {
        kind,
        probe,
        iframe,
        request: site.headers.slice(before)[0],
        iframeRequest: site.iframeHeaders.slice(beforeIframe)[0],
      };
    };
    const first = context.pages()[0] ?? (await newArmedPage(context, MAC_ENV));
    const out = [await measure("pestaña inicial", first)];
    // newPage + goto inmediato: el override tiene que estar puesto antes del primer documento.
    out.push(await measure("newArmedPage", await newArmedPage(context, MAC_ENV)));
    return out;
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
        const measured = await measureContext({ ...mode.options, headless: headed ? false : true }, site, env);
        assert.equal(measured.length, 2);
        for (const { kind, probe, request, iframe, iframeRequest } of measured) {
          const label = `${mode.name}/${kind}`;
          assert.equal(probe.webdriver, false, `${label} navigator.webdriver`);
          assert.equal(probe.ua.includes("HeadlessChrome"), false, `${label} UA`);
          assert.equal(probe.brands.some((item) => item.includes("HeadlessChrome")), false, `${label} brands`);
          assert.equal(probe.screenWidth, DISPLAY_SIZE.width, `${label} screen.width`);
          assert.equal(probe.screenHeight, DISPLAY_SIZE.height, `${label} screen.height`);
          if (probe.outerWidth > 0 && probe.outerHeight > 0) {
            assert.ok(probe.outerWidth <= probe.screenWidth, `${label} outer ${probe.outerWidth} > screen ${probe.screenWidth}`);
            assert.ok(probe.outerHeight <= probe.screenHeight, `${label} outer ${probe.outerHeight} > screen ${probe.screenHeight}`);
          }
          assert.ok(request, `${label} sin petición`);
          assert.equal(request.secChUa.includes("HeadlessChrome"), false, `${label} Sec-CH-UA=${request.secChUa}`);
          assert.equal(request.userAgent.includes("HeadlessChrome"), false, `${label} request UA`);
          assert.equal(request.acceptLanguage, "es-ES", `${label} Accept-Language=${request.acceptLanguage}`);
          assert.deepEqual(probe.languages, ["es-ES"], `${label} navigator.languages`);
          assert.equal(probe.language, "es-ES", `${label} navigator.language`);
          assert.equal(probe.intl, "es-ES", `${label} Intl`);
          assert.ok(iframe, `${label} sin iframe de otro origen`);
          assert.ok(iframeRequest, `${label} sin petición del iframe`);
          assert.equal(iframeRequest.acceptLanguage, "es-ES", `${label} iframe Accept-Language=${iframeRequest.acceptLanguage}`);
          assert.deepEqual(iframe.languages, probe.languages, `${label} languages del iframe`);
          assert.equal(iframe.language, probe.language, `${label} language del iframe`);
          assert.equal(iframe.intl, probe.intl, `${label} Intl del iframe`);
        }
      } finally {
        await site.close();
      }
    },
  );
}

test(
  "Chrome estable (identidad nativa): sin HeadlessChrome, UA del binario y es-ES coherente en la página y en un iframe de otro origen",
  { timeout: 90_000 },
  async (t) => {
    if (!xvfb || !existsSync("/opt/google/chrome/chrome")) {
      t.skip("necesita Chrome estable y FANLINK_FP_HEADED=1 (Xvfb); se midió en el box");
      return;
    }
    const site = await startLocalPage();
    const dir = await mkdtemp(path.join(tmpdir(), "fanlink-fp-native-"));
    const nativeEnv: NodeJS.ProcessEnv = { FANLINK_BROWSER_CHANNEL: "chrome" };
    let context: BrowserContext | undefined;
    try {
      const launch = persistentContextLaunchOptions({ headless: false, channel: "chrome" }, nativeEnv);
      context = await chromium.launchPersistentContext(dir, { ...launch, env: { ...process.env, DISPLAY: xvfb.display } });
      await armPageFingerprint(context, nativeEnv);
      const pages = [context.pages()[0] ?? (await newArmedPage(context, nativeEnv)), await newArmedPage(context, nativeEnv)];
      for (const page of pages) {
        const before = site.headers.length;
        const beforeIframe = site.iframeHeaders.length;
        await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 20_000 });
        const iframe = await localeOfIframe(page);
        const probe = await page.evaluate(() => ({
          webdriver: navigator.webdriver,
          ua: navigator.userAgent,
          language: navigator.language,
          languages: [...navigator.languages],
          intl: Intl.DateTimeFormat().resolvedOptions().locale,
        }));
        const request = site.headers.slice(before)[0];
        const iframeRequest = site.iframeHeaders.slice(beforeIframe)[0];
        assert.equal(probe.webdriver, false);
        assert.equal(probe.ua.includes("HeadlessChrome"), false);
        assert.equal(probe.ua.includes("Macintosh"), false, "no se falsea el sistema operativo");
        assert.ok(request);
        assert.equal(request.secChUa.includes("HeadlessChrome"), false);
        assert.equal(request.acceptLanguage, "es-ES");
        assert.equal(request.userAgent, probe.ua);
        assert.deepEqual(probe.languages, ["es-ES"]);
        assert.equal(probe.language, "es-ES");
        assert.equal(probe.intl, "es-ES");
        assert.ok(iframe, "sin iframe de otro origen");
        assert.ok(iframeRequest, "sin petición del iframe");
        assert.equal(iframeRequest.acceptLanguage, "es-ES");
        assert.deepEqual(iframe.languages, probe.languages);
        assert.equal(iframe.language, probe.language);
        assert.equal(iframe.intl, probe.intl);
      }
    } finally {
      await context?.close().catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
      await site.close();
    }
  },
);
