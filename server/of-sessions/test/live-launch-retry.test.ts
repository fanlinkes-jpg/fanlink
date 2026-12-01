import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { writeEncryptedSession } from "../crypto.ts";
import { createSessionRuntime } from "../runtime.ts";
import { onlyFansSite } from "../sessions/onlyfans.ts";
import type { BrowserFactory, PersistentLaunchOptions } from "../sessions/browser-factory.ts";
import { LIVE_CHROME_FAILED_LABEL } from "../sessions/browser-supervisor.ts";
import { liveProcessHideEnabled, setLiveProcessHide } from "../live/window.ts";
import { removeDir, tempDataDir, TEST_SESSION_KEY, testConfig, testDisplay } from "./helpers.ts";

const ENV_KEYS = ["FANLINK_BROWSER_CHANNEL", "FANLINK_BROWSER_IDENTITY", "FANLINK_LIVE_VIEW_CHROME_PATH", "FANLINK_LIVE_VIEW_HEADLESS", "FANLINK_BROWSER_SUPERVISOR"] as const;

function cookieRow(name: string, value: string) {
  return { name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const };
}

/** Factoría falsa: cada lanzamiento falla y se apunta con sus opciones. */
function failingFactory(calls: PersistentLaunchOptions[]): BrowserFactory {
  return {
    async launchPersistentContext(_dir, options) {
      calls.push(options);
      throw new Error("chrome no arranca (falso)");
    },
    async launch() {
      throw new Error("launch() no debe llamarse");
    },
  };
}

async function withLiveAccount(env: Partial<Record<(typeof ENV_KEYS)[number], string>>, run: (input: {
  borrow: () => Promise<unknown>;
  calls: PersistentLaunchOptions[];
  lastError: () => Promise<string | null>;
}) => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  const dataDir = await tempDataDir();
  const calls: PersistentLaunchOptions[] = [];
  const created = await createSessionRuntime({
    config: testConfig(dataDir, { openLoginOnInvalidate: false }),
    site: onlyFansSite,
    browserFactory: failingFactory(calls),
    displayEnv: testDisplay,
  });
  try {
    const account = await created.store.create("Vista");
    await writeEncryptedSession(
      path.join(dataDir, "sessions", `${account.id}.json`),
      { cookies: [cookieRow("auth_id", "42"), cookieRow("sess", "ok")], origins: [] },
      TEST_SESSION_KEY,
    );
    await mkdir(path.join(dataDir, "profiles", account.id), { recursive: true, mode: 0o700 });
    await created.store.update(account.id, { hasStorageState: true, status: "active" });
    setLiveProcessHide(false);
    await run({
      borrow: () => created.sessions.borrowLiveProfile(account.id),
      calls,
      lastError: async () => (await created.sessions.getAccount(account.id)).lastError ?? null,
    });
  } finally {
    await created.close();
    await removeDir(dataDir);
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    setLiveProcessHide(false);
  }
}

test("con identidad nativa la vista no reintenta con otras opciones y el fallo queda en la cuenta", async () => {
  await withLiveAccount({ FANLINK_BROWSER_CHANNEL: "chrome", FANLINK_LIVE_VIEW_HEADLESS: "false" }, async ({ borrow, calls, lastError }) => {
    await assert.rejects(borrow, /chrome no arranca/);
    assert.equal(calls.length, 1, "un solo launchPersistentContext");
    assert.equal(calls[0]?.channel, "chrome");
    assert.equal(liveProcessHideEnabled(), false, "no se oculta un proceso de testing que no existe");
    assert.equal(await lastError(), LIVE_CHROME_FAILED_LABEL);
  });
});

test("sin identidad nativa (Mac) la vista reintenta una vez sin la ruta propia", async () => {
  await withLiveAccount({ FANLINK_LIVE_VIEW_CHROME_PATH: process.execPath, FANLINK_LIVE_VIEW_HEADLESS: "false" }, async ({ borrow, calls, lastError }) => {
    await assert.rejects(borrow, /chrome no arranca/);
    assert.equal(calls.length, 2, "el primero y un solo reintento");
    assert.equal(calls[0]?.executablePath, process.execPath);
    assert.equal(calls[1]?.executablePath, undefined);
    assert.equal(calls[1]?.channel, undefined);
    assert.equal(liveProcessHideEnabled(), true, "el reintento es Chromium de testing");
    assert.notEqual(await lastError(), LIVE_CHROME_FAILED_LABEL);
  });
});
