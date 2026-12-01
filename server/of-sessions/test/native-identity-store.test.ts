import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BROWSER_FINGERPRINT } from "../sessions/browser-factory.ts";
import {
  awaitNativeUserAgent,
  configureNativeIdentity,
  effectiveUserAgent,
  flushNativeIdentityWrites,
  IDENTITY_FILE,
  loadStoredNativeUserAgent,
  NativeUserAgentUnavailableError,
  normalizeChromeVersion,
  readStoredIdentity,
  rememberNativeUserAgent,
  resetNativeUserAgent,
  writeStoredIdentity,
} from "../sessions/native-identity.ts";
import { bootNativeIdentity, ensureNativeIdentityForCli } from "../sessions/native-identity-boot.ts";
import { signedHeaders } from "../sync/of-chat-api.ts";
import { sessionThumbHeaders } from "../sync/vault-thumbs.ts";
import { clearSignRulesCache, loadSignRules } from "../sync/of-sign.ts";

const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const CHROME = { FANLINK_BROWSER_CHANNEL: "chrome" } as NodeJS.ProcessEnv;
const MAC = BROWSER_FINGERPRINT.userAgent;
const RULES = { staticParam: "s", format: "1:{}:{:x}:0", checksumIndexes: [0], checksumConstants: [1], checksumConstant: 1, appToken: "t", removeHeaders: [] };

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "fanlink-identidad-"));
}

/** process.env con identidad nativa solo durante la prueba. */
async function withNativeEnv<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env.FANLINK_BROWSER_CHANNEL;
  const identity = process.env.FANLINK_BROWSER_IDENTITY;
  process.env.FANLINK_BROWSER_CHANNEL = "chrome";
  delete process.env.FANLINK_BROWSER_IDENTITY;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.FANLINK_BROWSER_CHANNEL;
    else process.env.FANLINK_BROWSER_CHANNEL = before;
    if (identity !== undefined) process.env.FANLINK_BROWSER_IDENTITY = identity;
  }
}

test("el UA leído se guarda con versión y fecha, 0600, sin nada más y sin restos .tmp", async () => {
  resetNativeUserAgent();
  const dir = await tempDir();
  try {
    configureNativeIdentity({ dataDir: dir, chromeVersion: "Google Chrome 158.0.8127.88" });
    rememberNativeUserAgent(LINUX_UA, "158.0.8127.88");
    await flushNativeIdentityWrites();
    const file = path.join(dir, IDENTITY_FILE);
    const info = await stat(file);
    assert.equal(info.mode & 0o777, 0o600);
    const parsed = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(parsed).sort(), ["chromeVersion", "savedAt", "userAgent"]);
    assert.equal(parsed.userAgent, LINUX_UA);
    assert.equal(parsed.chromeVersion, "158.0.8127.88");
    assert.equal(Number.isFinite(Date.parse(String(parsed.savedAt))), true);
    assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith(".tmp")), []);
  } finally {
    resetNativeUserAgent();
    await rm(dir, { recursive: true, force: true });
  }
});

test("al arrancar se carga el UA guardado si es del mismo binario", async () => {
  resetNativeUserAgent();
  const dir = await tempDir();
  try {
    await writeStoredIdentity(dir, { userAgent: LINUX_UA, chromeVersion: "158.0.8127.88", savedAt: "2026-12-01T13:00:00.000Z" });
    assert.equal(await loadStoredNativeUserAgent(dir, "Google Chrome 158.0.8127.88"), "cargado");
    assert.equal(effectiveUserAgent(CHROME), LINUX_UA);
  } finally {
    resetNativeUserAgent();
    await rm(dir, { recursive: true, force: true });
  }
});

test("un fichero de otra versión de Chrome se descarta y se borra; sin versión del binario no se usa", async () => {
  resetNativeUserAgent();
  const dir = await tempDir();
  try {
    await writeStoredIdentity(dir, { userAgent: LINUX_UA, chromeVersion: "157.0.1.2", savedAt: "2026-11-30T10:00:00.000Z" });
    assert.equal(await loadStoredNativeUserAgent(dir, "158.0.8127.88"), "otra-version");
    assert.equal(await readStoredIdentity(dir), null);
    assert.throws(() => effectiveUserAgent(CHROME), NativeUserAgentUnavailableError);
    await writeStoredIdentity(dir, { userAgent: LINUX_UA, chromeVersion: "158.0.8127.88", savedAt: "2026-12-01T13:00:00.000Z" });
    assert.equal(await loadStoredNativeUserAgent(dir, null), "sin-version");
    assert.throws(() => effectiveUserAgent(CHROME), NativeUserAgentUnavailableError);
    await writeFile(path.join(dir, IDENTITY_FILE), "{roto");
    assert.equal(await loadStoredNativeUserAgent(dir, "158.0.8127.88"), "sin-fichero");
    assert.equal(normalizeChromeVersion("Google Chrome 158.0.8127.88 "), "158.0.8127.88");
  } finally {
    resetNativeUserAgent();
    await rm(dir, { recursive: true, force: true });
  }
});

test("la espera se resuelve cuando llega el UA y se agota con error claro", async () => {
  resetNativeUserAgent();
  const waiting = awaitNativeUserAgent({ env: CHROME, timeoutMs: 2_000 });
  setTimeout(() => rememberNativeUserAgent(LINUX_UA), 20);
  await waiting;
  assert.equal(effectiveUserAgent(CHROME), LINUX_UA);
  resetNativeUserAgent();
  await assert.rejects(awaitNativeUserAgent({ env: CHROME, timeoutMs: 30 }), (error: unknown) => {
    assert.equal(error instanceof NativeUserAgentUnavailableError, true);
    assert.match((error as Error).message, /no sale con otra huella/);
    return true;
  });
  // Con la huella del Mac no se espera nada.
  await awaitNativeUserAgent({ env: {}, timeoutMs: 1 });
  await awaitNativeUserAgent({ env: { ...CHROME, FANLINK_BROWSER_IDENTITY: "mac" }, timeoutMs: 1 });
  resetNativeUserAgent();
});

test("en modo nativo las cabeceras de Node nunca llevan el UA del Mac", async () => {
  await withNativeEnv(async () => {
    resetNativeUserAgent();
    const auth = { cookie: "sess=x; auth_id=1", userId: "1", xBc: "bc" };
    assert.throws(() => signedHeaders(RULES, "/api2/v2/users/me", auth, 1_700_000_000_000), NativeUserAgentUnavailableError);
    const state = { cookies: [
      { name: "sess", value: "x", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const },
      { name: "auth_id", value: "1", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const },
      { name: "fp", value: "bc", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const },
    ], origins: [] };
    assert.throws(() => sessionThumbHeaders(state, 1_700_000_000_000), NativeUserAgentUnavailableError);
    rememberNativeUserAgent(LINUX_UA);
    const headers = signedHeaders(RULES, "/api2/v2/users/me", auth, 1_700_000_000_000);
    assert.equal(headers["user-agent"], LINUX_UA);
    assert.notEqual(headers["user-agent"], MAC);
    resetNativeUserAgent();
  });
});

test("el arranque lee el UA con la sonda, lo guarda y no rompe si falla (reintenta)", async () => {
  resetNativeUserAgent();
  const dir = await tempDir();
  const logs: string[] = [];
  const scheduled: Array<{ run: () => void; ms: number }> = [];
  try {
    let calls = 0;
    const result = await bootNativeIdentity(dir, {
      env: CHROME,
      binaryVersion: async () => "158.0.8127.88",
      probe: async () => {
        calls += 1;
        if (calls === 1) throw new Error("lectura de identidad agotada /opt/secreto --proxy=user:pass@h");
        return { userAgent: LINUX_UA, version: "158.0.8127.88" };
      },
      schedule: (run, ms) => scheduled.push({ run, ms }),
      log: (line) => logs.push(line),
    });
    assert.equal(result, "pendiente");
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].ms, 5_000);
    assert.equal(logs.some((line) => line.includes("lectura=fallo") && line.includes("motivo=tiempo-agotado")), true);
    assert.equal(logs.join("\n").includes("pass"), false);
    assert.equal(logs.join("\n").includes("/opt/secreto"), false);
    scheduled[0].run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushNativeIdentityWrites();
    assert.equal(effectiveUserAgent(CHROME), LINUX_UA);
    assert.equal((await readStoredIdentity(dir))?.userAgent, LINUX_UA);
  } finally {
    resetNativeUserAgent();
    await rm(dir, { recursive: true, force: true });
  }
});

test("con la huella del Mac el arranque no abre Chrome", async () => {
  resetNativeUserAgent();
  let probed = false;
  const result = await bootNativeIdentity("/nunca", { env: {}, probe: async () => { probed = true; return { userAgent: LINUX_UA, version: null }; } });
  assert.equal(result, "mac");
  assert.equal(probed, false);
});

test("las sondas por terminal toman el UA del fichero o fallan claro, nunca como Mac", async () => {
  resetNativeUserAgent();
  const dir = await tempDir();
  try {
    await assert.rejects(ensureNativeIdentityForCli(dir, { env: CHROME, binaryVersion: async () => "158.0.8127.88" }), /No hay UA nativo guardado/);
    await writeStoredIdentity(dir, { userAgent: LINUX_UA, chromeVersion: "158.0.8127.88", savedAt: "2026-12-01T13:00:00.000Z" });
    await ensureNativeIdentityForCli(dir, { env: CHROME, binaryVersion: async () => "158.0.8127.88" });
    assert.equal(effectiveUserAgent(CHROME), LINUX_UA);
    resetNativeUserAgent();
    await ensureNativeIdentityForCli(dir, { env: {} });
  } finally {
    resetNativeUserAgent();
    await rm(dir, { recursive: true, force: true });
  }
});

test("las peticiones firmadas esperan al UA nativo antes de pedir nada", async () => {
  await withNativeEnv(async () => {
    resetNativeUserAgent();
    clearSignRulesCache();
    let fetched = 0;
    const fakeFetch = (async () => {
      fetched += 1;
      return new Response(JSON.stringify({ static_param: "s", format: "1:{}:{:x}:0", app_token: "t", checksum_indexes: [0], checksum_constant: 1 }), { status: 200 });
    }) as typeof fetch;
    const pending = loadSignRules(fakeFetch, 1_700_000_000_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(fetched, 0);
    rememberNativeUserAgent(LINUX_UA);
    const rules = await pending;
    assert.equal(rules.appToken, "t");
    assert.equal(fetched, 1);
    clearSignRulesCache();
    resetNativeUserAgent();
  });
});

test("al arrancar con otro Chrome que el del fichero, el log avisa del cambio de versión", async () => {
  const dir = await tempDir();
  const logs: string[] = [];
  try {
    await writeStoredIdentity(dir, { userAgent: LINUX_UA, chromeVersion: "156.0.8078.47", savedAt: new Date().toISOString() });
    await bootNativeIdentity(dir, {
      env: CHROME,
      binaryVersion: async () => "158.0.8127.88",
      probe: async () => ({ userAgent: LINUX_UA, version: "158.0.8127.88" }),
      schedule: () => undefined,
      log: (line) => logs.push(line),
    });
    assert.equal(logs.some((line) => line.includes("fichero=otra-version")), true);
    assert.equal(logs.some((line) => line.includes("AVISO chrome-version=cambia antes=156.0.8078.47 ahora=158.0.8127.88")), true);
    logs.length = 0;
    await flushNativeIdentityWrites();
    await bootNativeIdentity(dir, {
      env: CHROME,
      binaryVersion: async () => "158.0.8127.88",
      probe: async () => ({ userAgent: LINUX_UA, version: "158.0.8127.88" }),
      schedule: () => undefined,
      log: (line) => logs.push(line),
    });
    assert.equal(logs.some((line) => line.includes("AVISO chrome-version")), false, "misma versión: sin aviso");
  } finally {
    resetNativeUserAgent();
    await rm(dir, { recursive: true, force: true });
  }
});
