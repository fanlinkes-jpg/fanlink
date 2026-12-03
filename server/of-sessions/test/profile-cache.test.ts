import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { BrowserContext } from "playwright";
import { createPlaywrightFactory } from "../sessions/browser-factory.ts";
import { CACHE_DIRS, cleanProfileCache } from "../sessions/profile-cache.ts";
import { writeProfileOwner } from "../sessions/profile-lock.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

async function startSite(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith("/app.js")) {
      res.setHeader("content-type", "text/javascript");
      res.setHeader("cache-control", "max-age=3600");
      res.end(`window.loaded = ${JSON.stringify("x".repeat(20_000))}.length;`);
      return;
    }
    res.setHeader("content-type", "text/html");
    res.setHeader("cache-control", "max-age=3600");
    res.end('<!doctype html><script src="/app.js"></script><body>ok');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}/`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

async function readState(context: BrowserContext, url: string) {
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(url);
  const local = await page.evaluate(() => localStorage.getItem("k"));
  const idb = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open("d", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("s");
        request.onsuccess = () => {
          const get = request.result.transaction("s").objectStore("s").get("k");
          get.onsuccess = () => resolve(get.result ?? null);
          get.onerror = () => resolve("error");
        };
        request.onerror = () => resolve("error");
      }),
  );
  const cookies = (await context.cookies()).map((cookie) => cookie.name);
  return { local, idb, cookies };
}

test("limpiar la caché deja el perfil abriendo con sus cookies, localStorage e IndexedDB", { timeout: 120_000 }, async () => {
  const site = await startSite();
  const base = await mkdtemp(path.join(tmpdir(), "fanlink-cache-"));
  const dir = path.join(base, "profiles", "acc1");
  const factory = createPlaywrightFactory();
  try {
    let context = await factory.launchPersistentContext(dir, { headless: true });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(site.url);
    await context.addCookies([{ name: "persist", value: "1", url: site.url, expires: Math.floor(Date.now() / 1000) + 86_400 }]);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          localStorage.setItem("k", "v1");
          const request = indexedDB.open("d", 1);
          request.onupgradeneeded = () => request.result.createObjectStore("s");
          request.onsuccess = () => {
            const tx = request.result.transaction("s", "readwrite");
            tx.objectStore("s").put("idb1", "k");
            tx.oncomplete = () => resolve();
          };
        }),
    );
    await page.reload();
    await context.close();

    // Con Chrome abierto (propietario fresco) no se toca nada.
    await writeProfileOwner(dir);
    assert.deepEqual(await cleanProfileCache(dir), { status: "en-uso", reason: "propietario-fresco" });
    await rm(path.join(dir, ".fanlink-owner"));
    await symlink(`${hostname()}-${process.pid}`, path.join(dir, "SingletonLock"));
    assert.deepEqual(await cleanProfileCache(dir), { status: "en-uso", reason: "cerrojo-vivo" });
    await rm(path.join(dir, "SingletonLock"));

    // Por si este Chrome no crea alguna: que existan las tres antes de limpiar.
    for (const name of CACHE_DIRS) {
      await mkdir(path.join(dir, "Default", name), { recursive: true });
      await writeFile(path.join(dir, "Default", name, "relleno"), "x".repeat(4096));
    }
    const before = await readdir(path.join(dir, "Default"));
    const result = await cleanProfileCache(dir);
    assert.equal(result.status, "limpiado");
    assert.ok(result.status === "limpiado" && result.freedBytes >= 3 * 4096);
    for (const name of CACHE_DIRS) await assert.rejects(() => stat(path.join(dir, "Default", name)));
    const after = await readdir(path.join(dir, "Default"));
    assert.deepEqual(before.filter((name) => !(CACHE_DIRS as readonly string[]).includes(name)).sort(), after.sort(), "solo se borran las tres cachés");

    context = await factory.launchPersistentContext(dir, { headless: true });
    const state = await readState(context, site.url);
    await context.close();
    assert.equal(state.local, "v1");
    assert.equal(state.idb, "idb1");
    assert.ok(state.cookies.includes("persist"), JSON.stringify(state.cookies));
  } finally {
    await site.close();
    await rm(base, { recursive: true, force: true });
  }
});

test("el script manual valida el id y no toca un perfil en uso", async () => {
  const base = await mkdtemp(path.join(tmpdir(), "fanlink-cache-cli-"));
  const script = path.join(root, "deploy", "limpiar-cache-perfil.ts");
  const run = (arg: string) =>
    spawnSync(process.execPath, ["--experimental-strip-types", script, arg], { encoding: "utf8", env: { ...process.env, FANLINK_DATA_DIR: base } });
  try {
    assert.equal(run("../etc").status, 1);
    assert.equal(run("no-existe").status, 1);
    const dir = path.join(base, "profiles", "acc1");
    await mkdir(path.join(dir, "Default", "Cache"), { recursive: true });
    await writeFile(path.join(dir, "Default", "Cookies"), "c");
    await writeProfileOwner(dir);
    const busy = run("acc1");
    assert.equal(busy.status, 2, busy.stderr);
    assert.match(busy.stderr, /en-uso/);
    await stat(path.join(dir, "Default", "Cache"));
    await rm(path.join(dir, ".fanlink-owner"));
    const ok = run("acc1");
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /limpiado=Default\/Cache/);
    await assert.rejects(() => stat(path.join(dir, "Default", "Cache")));
    await stat(path.join(dir, "Default", "Cookies"));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
