import assert from "node:assert/strict";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { writeEncryptedSession } from "../crypto.ts";
import { createSessionRuntime } from "../runtime.ts";
import type { BrowserFactory } from "../sessions/browser-factory.ts";
import { startFixture } from "./fixture-site.ts";
import { removeDir, tempDataDir, TEST_SESSION_KEY, testConfig, testDisplay } from "./helpers.ts";

const ENV_KEYS = ["FANLINK_BROWSER_CHANNEL", "FANLINK_LIVE_VIEW_HEADLESS", "FANLINK_LIVE_KEEP_MS", "FANLINK_BROWSER_SUPERVISOR"] as const;

/** Chromium de Playwright sin cabeza, también en la vista: el test no necesita pantalla. */
function headlessFactory(events: string[]): BrowserFactory {
  return {
    async launchPersistentContext(dir, options) {
      events.push(`persistent:${path.basename(dir)}:${options.live ?? "lectura"}`);
      return chromium.launchPersistentContext(dir, { headless: true });
    },
    async launch() {
      events.push("launch");
      throw new Error("no debe abrirse un contexto efímero");
    },
  };
}

function captureInfo(): { lines: string[]; stop: () => void } {
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
    original(...args);
  };
  return { lines, stop: () => { console.info = original; } };
}

async function withEnv<T>(run: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.FANLINK_LIVE_VIEW_HEADLESS = "true";
  process.env.FANLINK_LIVE_KEEP_MS = "0";
  try {
    return await run();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test(
  "sin perfil pero con sesión cifrada, lectura y vista recrean el perfil persistente, lo siembran y luego lo reabren sin sembrar",
  { timeout: 120_000 },
  () => withEnv(async () => {
    const dataDir = await tempDataDir();
    const fixture = await startFixture();
    const host = new URL(fixture.origin).hostname;
    const expires = Math.floor(Date.now() / 1000) + 86_400;
    const cookie = (name: string, value: string) => ({ name, value, domain: host, path: "/", expires, httpOnly: true, secure: false, sameSite: "Lax" as const });
    const events: string[] = [];
    const log = captureInfo();
    const runtime = () => createSessionRuntime({
      config: testConfig(dataDir, { openLoginOnInvalidate: false }),
      site: fixture.site,
      browserFactory: headlessFactory(events),
      displayEnv: testDisplay,
    });
    let created = await runtime();
    try {
      const account = await created.store.create("Recreada");
      const profile = path.join(dataDir, "profiles", account.id);
      await writeEncryptedSession(
        path.join(dataDir, "sessions", `${account.id}.json`),
        { cookies: [cookie("auth_id", "42"), cookie("sess", "ok-1")], origins: [] },
        TEST_SESSION_KEY,
      );
      await created.store.update(account.id, { hasStorageState: true, status: "active" });
      await rm(profile, { recursive: true, force: true });
      const names = (cookies: Array<{ name: string }>) => cookies.map((item) => item.name).sort();
      const recreatedLines = () => log.lines.filter((line) => line.includes(`cuenta=${account.id} perfil=recreado-desde-sesion`));
      const seedLines = () => log.lines.filter((line) => line.includes(`cuenta=${account.id} siembra cookies=`));

      // Lectura: recrea y siembra.
      const first = await created.sessions.withSession(account.id, async (context) => names(await context.cookies()));
      assert.deepEqual(first, ["auth_id", "sess"]);
      assert.equal((await stat(profile)).isDirectory(), true);
      assert.equal((await stat(profile)).mode & 0o777, 0o700);
      assert.equal(recreatedLines().length, 1);
      assert.match(recreatedLines()[0] ?? "", /uso=lectura/);
      assert.equal(seedLines().length, 1);
      // Reabrir: mismo directorio, sin recrear ni sembrar (las cookies ya están en el perfil).
      const second = await created.sessions.withSession(account.id, async (context) => names(await context.cookies()));
      assert.deepEqual(second, ["auth_id", "sess"]);
      assert.equal(recreatedLines().length, 1);
      assert.equal(seedLines().length, 1);

      // Vista: lo mismo.
      await created.close();
      await rm(profile, { recursive: true, force: true });
      created = await runtime();
      const live = await created.sessions.borrowLiveProfile(account.id);
      assert.deepEqual(names(await live.context.cookies()), ["auth_id", "sess"]);
      await live.release();
      assert.equal((await stat(profile)).isDirectory(), true);
      assert.equal(recreatedLines().length, 2);
      assert.match(recreatedLines()[1] ?? "", /uso=vista/);
      assert.equal(seedLines().length, 2);
      await created.close();
      created = await runtime();
      const again = await created.sessions.borrowLiveProfile(account.id);
      assert.deepEqual(names(await again.context.cookies()), ["auth_id", "sess"]);
      await again.release();
      assert.equal(recreatedLines().length, 2);
      assert.equal(seedLines().length, 2);
      assert.equal(events.includes("launch"), false, "nunca un contexto efímero");
    } finally {
      log.stop();
      await created.close();
      await fixture.close();
      await removeDir(dataDir);
    }
  }),
);

test("si la sesión no descifra, no se crea un perfil en blanco ni se abre Chrome", { timeout: 60_000 }, () => withEnv(async () => {
  const dataDir = await tempDataDir();
  const fixture = await startFixture();
  const events: string[] = [];
  const created = await createSessionRuntime({
    config: testConfig(dataDir, { openLoginOnInvalidate: false }),
    site: fixture.site,
    browserFactory: headlessFactory(events),
    displayEnv: testDisplay,
  });
  try {
    const account = await created.store.create("Otra clave");
    const host = new URL(fixture.origin).hostname;
    const expires = Math.floor(Date.now() / 1000) + 86_400;
    const cookie = (name: string) => ({ name, value: "x", domain: host, path: "/", expires, httpOnly: true, secure: false, sameSite: "Lax" as const });
    await writeEncryptedSession(
      path.join(dataDir, "sessions", `${account.id}.json`),
      { cookies: [cookie("auth_id"), cookie("sess")], origins: [] },
      Buffer.alloc(32, 9),
    );
    await created.store.update(account.id, { hasStorageState: true, status: "active" });
    const profile = path.join(dataDir, "profiles", account.id);
    await rm(profile, { recursive: true, force: true });
    // Lectura y vista: el error de descifrado sube tal cual; no hay directorio ni Chrome.
    await assert.rejects(() => created.sessions.withSession(account.id, async () => null), /descifrar|FANLINK_SESSION_KEY/);
    await assert.rejects(() => created.sessions.borrowLiveProfile(account.id), /descifrar|FANLINK_SESSION_KEY/);
    await assert.rejects(() => stat(profile), "no queda un directorio de perfil");
    assert.equal(events.filter((event) => event.startsWith("persistent:")).length, 0);
    assert.equal(events.includes("launch"), false);
    assert.notEqual((await created.sessions.getAccount(account.id)).hasStorageState, false, "la sesión no se descarta");
  } finally {
    await created.close();
    await fixture.close();
    await removeDir(dataDir);
  }
}));
