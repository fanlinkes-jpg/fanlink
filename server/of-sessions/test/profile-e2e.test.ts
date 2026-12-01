/**
 * Perfil persistente con Chrome real (como browser-fingerprint.test.ts), por
 * createPlaywrightFactory: lo que sobrevive a un cierre ordenado, a cerrojos
 * viejos y a un kill -9, y que la huella no cambia entre relanzamientos.
 * Lento (incluye una espera de 35 s): solo con FANLINK_FP_HEADED=1, sobre Xvfb
 * 1920x1080 y, si está instalado, Chrome estable con identidad nativa.
 * No compara valores fijos de GPU: run1 contra run2.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readlink, rm, symlink, unlink } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import { createPlaywrightFactory } from "../sessions/browser-factory.ts";
import { armPageFingerprint } from "../sessions/page-fingerprint.ts";
import { messages } from "../messages.ts";
import { readProfileOwner } from "../sessions/profile-lock.ts";
import { chromeMainPids, headedEnvironment, HEADED, killChrome, waitUntil } from "./chrome-real.ts";

const headed = await headedEnvironment();
after(() => headed?.stop());
const skip = headed ? false : HEADED ? "sin Xvfb" : "FANLINK_FP_HEADED=1 (Chrome con ventana sobre Xvfb); se ejecutó en el box";

type Fingerprint = {
  ua: string;
  platform: string;
  languages: string[];
  intl: string;
  timeZone: string;
  screen: [number, number];
  inner: [number, number];
  webdriver: boolean;
  glVendor: string | null;
  glRenderer: string | null;
};

async function startSite(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end("<!doctype html><title>perfil</title><body>ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}/`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

async function open(dir: string, url: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await createPlaywrightFactory().launchPersistentContext(dir, { headless: false });
  await armPageFingerprint(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(url);
  return { context, page };
}

function fingerprint(page: Page): Promise<Fingerprint> {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") as WebGLRenderingContext | null;
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const options = Intl.DateTimeFormat().resolvedOptions();
    return {
      ua: navigator.userAgent,
      platform: navigator.platform,
      languages: [...navigator.languages],
      intl: options.locale,
      timeZone: options.timeZone,
      screen: [screen.width, screen.height] as [number, number],
      inner: [innerWidth, innerHeight] as [number, number],
      webdriver: navigator.webdriver,
      glVendor: gl && ext ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)) : null,
      glRenderer: gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null,
    };
  });
}

async function writeState(context: BrowserContext, page: Page, url: string, tag: string): Promise<void> {
  await context.addCookies([
    { name: `persist_${tag}`, value: tag, url, expires: Math.floor(Date.now() / 1000) + 86_400 },
    { name: `sess_${tag}`, value: tag, url },
  ]);
  await page.evaluate(
    (value) =>
      new Promise<void>((resolve, reject) => {
        localStorage.setItem("k", value);
        const request = indexedDB.open("d", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("s");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction("s", "readwrite");
          tx.objectStore("s").put(value, "k");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    tag,
  );
}

async function readState(context: BrowserContext, page: Page): Promise<{ localStorage: string | null; indexedDB: unknown; cookies: string[] }> {
  const local = await page.evaluate(() => localStorage.getItem("k"));
  const idb = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open("d", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("s");
        request.onerror = () => resolve("error");
        request.onsuccess = () => {
          const get = request.result.transaction("s").objectStore("s").get("k");
          get.onsuccess = () => resolve(get.result ?? null);
          get.onerror = () => resolve("error");
        };
      }),
  );
  const cookies = (await context.cookies()).map((cookie) => `${cookie.name}:${cookie.expires > 0 ? "persistente" : "sesion"}`).sort();
  return { localStorage: local, indexedDB: idb, cookies };
}

test(
  "perfil persistente con Chrome real: cierre ordenado, cerrojos viejos, kill -9 y la misma huella",
  { timeout: 240_000, skip },
  async (t) => {
    const site = await startSite();
    const base = await mkdtemp(path.join(tmpdir(), "fanlink-perfil-e2e-"));
    const dir = path.join(base, "profiles", "acc1");
    const lock = path.join(dir, "SingletonLock");
    try {
      // (i) cookie con caducidad, cookie de sesión, localStorage e IndexedDB; cierre ordenado y relanzar.
      let { context, page } = await open(dir, site.url);
      await writeState(context, page, site.url, "v1");
      const run1 = await fingerprint(page);
      t.diagnostic(`run1 ${JSON.stringify(run1)}`);
      await context.close();
      ({ context, page } = await open(dir, site.url));
      const afterClose = await readState(context, page);
      assert.equal(afterClose.localStorage, "v1");
      assert.equal(afterClose.indexedDB, "v1");
      assert.ok(afterClose.cookies.includes("persist_v1:persistente"), JSON.stringify(afterClose.cookies));
      // La cookie de sesión depende de Chrome (restaurar sesión): se registra, no se exige; la red es la sesión cifrada.
      t.diagnostic(`cookie de sesión tras cierre ordenado: ${afterClose.cookies.includes("sess_v1:sesion") ? "sigue" : "perdida"}`);
      // (iv) la misma huella entre run1 y run2.
      const run2 = await fingerprint(page);
      assert.deepEqual(run2, run1);
      await context.close();

      // (ii) cerrojo de otro hostname con pid muerto; y otro con pid vivo que no es Chrome.
      for (const target of ["contenedor-viejo-999999", `contenedor-viejo-${process.pid}`]) {
        await unlink(lock).catch(() => undefined);
        await symlink(target, lock);
        ({ context, page } = await open(dir, site.url));
        assert.equal(chromeMainPids(dir).length, 1);
        assert.notEqual(await readlink(lock), target, "Chrome puso su propio cerrojo");
        assert.equal((await readState(context, page)).localStorage, "v1");
        await context.close();
      }

      // (iii) kill -9 esperando 35 s tras escribir: sobreviven cookie con caducidad, localStorage e IndexedDB.
      ({ context, page } = await open(dir, site.url));
      await writeState(context, page, site.url, "v2");
      await new Promise((resolve) => setTimeout(resolve, 35_000));
      killChrome(dir);
      await waitUntil(() => chromeMainPids(dir).length === 0);
      await context.close().catch(() => undefined);
      assert.ok(await readlink(lock).catch(() => null), "el kill -9 deja el cerrojo");
      ({ context, page } = await open(dir, site.url));
      const afterKill = await readState(context, page);
      assert.equal(afterKill.localStorage, "v2");
      assert.equal(afterKill.indexedDB, "v2");
      assert.ok(afterKill.cookies.includes("persist_v2:persistente"), JSON.stringify(afterKill.cookies));
      const run3 = await fingerprint(page);
      assert.deepEqual(run3, run1);

      // (v) Chrome vivo y cerrojo reescrito a otro host: el segundo lanzamiento no abre otro Chrome.
      await waitUntil(async () => (await readProfileOwner(dir))?.pid === process.pid);
      await unlink(lock).catch(() => undefined);
      await symlink("otrohost-99999", lock);
      await assert.rejects(
        () => createPlaywrightFactory().launchPersistentContext(dir, { headless: false }),
        (error: unknown) => error instanceof Error && error.message === messages.profileInUse,
      );
      assert.equal(chromeMainPids(dir).length, 1);
      await context.close();
      t.diagnostic(`host=${hostname()} chrome=${run1.ua} webgl=${run1.glVendor} / ${run1.glRenderer}`);
    } finally {
      killChrome(dir);
      await site.close();
      await rm(base, { recursive: true, force: true });
    }
  },
);
