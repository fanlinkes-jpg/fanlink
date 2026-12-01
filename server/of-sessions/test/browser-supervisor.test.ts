import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright";
import {
  attachProcessShutdown,
  BrowserSupervisor,
  envFlagOn,
  isProxyRequiredError,
  isSessionProbePath,
  keepAliveDelay,
  keepAliveMs,
  KEEP_ALIVE_PATH,
  orderlyShutdown,
  PROXY_REQUIRED_LABEL,
  restartBackoffMs,
  STABLE_OPEN_MS,
  SUPERVISOR_STOPPED_LABEL,
  shouldRestartChrome,
  RESTART_MAX_ATTEMPTS,
  shouldSupervise,
  signedKeepAliveFromContext,
  supervisorEnabled,
  watchOpenContext,
  type SupervisedAccount,
  type WatchableContext,
} from "../sessions/browser-supervisor.ts";
import { ProfileOwner, liveKeepMs } from "../sessions/profile-owner.ts";
import { parseSignRules } from "../sync/of-sign.ts";

function account(partial: Partial<SupervisedAccount> & { id: string }): SupervisedAccount {
  return {
    hasStorageState: true,
    loginInProgress: false,
    identityState: "verified",
    sessionRejected: false,
    connection: "live",
    status: "active",
    ...partial,
  };
}

function fakeContext(): BrowserContext & EventEmitter {
  const emitter = new EventEmitter();
  const context = Object.assign(emitter, {
    pages() {
      return [];
    },
  });
  return context as unknown as BrowserContext & EventEmitter;
}

test("el supervisor solo se enciende con un valor explícito", () => {
  assert.equal(supervisorEnabled({}), false);
  assert.equal(supervisorEnabled({ FANLINK_BROWSER_SUPERVISOR: undefined }), false);
  assert.equal(supervisorEnabled({ FANLINK_BROWSER_SUPERVISOR: "false" }), false);
  assert.equal(supervisorEnabled({ FANLINK_BROWSER_SUPERVISOR: "true" }), true);
  assert.equal(supervisorEnabled({ FANLINK_BROWSER_SUPERVISOR: "1" }), true);
  assert.equal(supervisorEnabled({ FANLINK_BROWSER_SUPERVISOR: "ON" }), true);
  assert.equal(supervisorEnabled({ FANLINK_BROWSER_SUPERVISOR: "yes" }), true);
  assert.equal(envFlagOn("true"), true);
  assert.equal(keepAliveMs({}), 3 * 60_000);
  assert.equal(keepAliveMs({ FANLINK_BROWSER_KEEPALIVE_MS: "120000" }), 120_000);
  const mid = () => 0.5;
  assert.equal(restartBackoffMs(0, mid), 1_000);
  assert.equal(restartBackoffMs(1, mid), 2_000);
  assert.equal(restartBackoffMs(2, mid), 4_000);
  assert.equal(restartBackoffMs(20, mid), 5 * 60_000);
  // 1 s queda en 1000 por el mínimo de keepAliveDelay; el jitter se ve a partir de 2 s.
  assert.equal(restartBackoffMs(0, () => 0), 1_000);
  assert.equal(restartBackoffMs(3, () => 0), 6_400);
  assert.equal(restartBackoffMs(3, () => 1), 9_600);
  assert.equal(shouldRestartChrome(0), true);
  assert.equal(shouldRestartChrome(RESTART_MAX_ATTEMPTS - 1), true);
  assert.equal(shouldRestartChrome(RESTART_MAX_ATTEMPTS), false);
  const delay = keepAliveDelay(100_000, () => 0.5);
  assert.equal(delay, 100_000);
  const low = keepAliveDelay(100_000, () => 0);
  const high = keepAliveDelay(100_000, () => 1);
  assert.equal(low, 80_000);
  assert.equal(high, 120_000);
});

test("solo supervisa cuentas conectadas con perfil y sin login pendiente", () => {
  assert.equal(shouldSupervise(account({ id: "ok" })), true);
  assert.equal(shouldSupervise(account({ id: "a", hasStorageState: false })), false);
  assert.equal(shouldSupervise(account({ id: "a", loginInProgress: true })), false);
  assert.equal(shouldSupervise(account({ id: "a", identityState: "mismatch" })), false);
  assert.equal(shouldSupervise(account({ id: "a", sessionRejected: true })), false);
  assert.equal(shouldSupervise(account({ id: "a", connection: "login_required" })), false);
  assert.equal(shouldSupervise(account({ id: "a", status: "expired" })), false);
  assert.equal(shouldSupervise(account({ id: "a", status: "pending_login" })), false);
  assert.equal(shouldSupervise(account({ id: "ok", paused: true })), false);
});

test("arranca las cuentas conectadas con el mismo perfil y no las de 10 min", async () => {
  const opened: string[] = [];
  const proxies = new Set(["acc-ok"]);
  const contexts = new Map<string, BrowserContext & EventEmitter>();
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [
      account({ id: "acc-ok" }),
      account({ id: "acc-login", loginInProgress: true }),
      account({ id: "acc-empty", hasStorageState: false }),
    ],
    hasProxy: async (id) => proxies.has(id),
    markProxyMissing: async () => {
      throw new Error("no debería marcarse acc-ok");
    },
    leaseAlwaysOn: async (id) => {
      opened.push(id);
      const context = fakeContext();
      contexts.set(id, context);
      return { context, release: async () => undefined };
    },
    markLoginRequired: async () => undefined,
    keepAlive: async () => ({ logout: false }),
    keepAliveMs: 60_000,
    setTimeout: ((fn: () => void) => {
      fn();
      return 0;
    }) as unknown as typeof setTimeout,
    clearTimeout: () => undefined,
    random: () => 0.5,
  });
  await supervisor.adopt("acc-ok");
  assert.deepEqual(opened, ["acc-ok"]);
  await supervisor.stop();
});

test("sin el proxy cifrado la cuenta no arranca y deja el aviso", async () => {
  const opened: string[] = [];
  const missing: string[] = [];
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "acc-sin" })],
    hasProxy: async () => false,
    markProxyMissing: async (id) => {
      missing.push(id);
    },
    leaseAlwaysOn: async (id) => {
      opened.push(id);
      return { context: fakeContext(), release: async () => undefined };
    },
    markLoginRequired: async () => undefined,
    setTimeout: (() => 1) as unknown as typeof setTimeout,
    clearTimeout: () => undefined,
  });
  await supervisor.start();
  assert.deepEqual(opened, []);
  assert.deepEqual(missing, ["acc-sin"]);
  assert.equal(isProxyRequiredError(PROXY_REQUIRED_LABEL), true);
  await supervisor.stop();
});

test("si el Chrome muere lo relanza con backoff y el mismo perfil", async () => {
  const opened: string[] = [];
  const waits: number[] = [];
  const timers = new Map<number, () => void>();
  let nextId = 1;
  const context = fakeContext();
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "acc-ok" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async (id) => {
      opened.push(id);
      return {
        context: opened.length === 1 ? context : fakeContext(),
        release: async () => undefined,
      };
    },
    markLoginRequired: async () => undefined,
    keepAlive: async () => ({ logout: false }),
    setTimeout: ((fn: () => void, ms?: number) => {
      const id = nextId++;
      if (ms && ms >= 500) waits.push(ms);
      timers.set(id, fn);
      return id;
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => {
      timers.delete(id);
    }) as unknown as typeof clearTimeout,
    random: () => 0.5,
    keepAliveMs: 180_000,
  });
  await supervisor.adopt("acc-ok");
  assert.deepEqual(opened, ["acc-ok"]);
  context.emit("close");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(waits.includes(1_000), true);
  const restart = [...timers.values()].at(-1);
  assert.ok(restart);
  await restart?.();
  await Promise.resolve();
  assert.deepEqual(opened, ["acc-ok", "acc-ok"]);
  await supervisor.stop();
});

test("una lectura 401 o el login de OnlyFans avisan al momento", async () => {
  const reasons: string[] = [];
  const marked: string[] = [];
  const loginContext = fakeContext();
  const challengeContext = fakeContext();
  const authContext = fakeContext();

  const loginHits: Array<"login" | "challenge" | "401"> = [];
  watchOpenContext(loginContext as WatchableContext, {
    isLoginUrl: (url) => url.includes("/login"),
    isChallengeUrl: (url) => url.includes("/challenge"),
    onLogout: (reason) => loginHits.push(reason),
  });
  loginContext.emit("response", { url: () => "https://cdn.example/asset", status: () => 401 });
  loginContext.emit("page", {
    url: () => "https://onlyfans.com/login",
    on: () => undefined,
  });
  assert.deepEqual(loginHits, ["login"]);

  const challengeHits: Array<"login" | "challenge" | "401"> = [];
  watchOpenContext(challengeContext as WatchableContext, {
    isLoginUrl: () => false,
    isChallengeUrl: (url) => url.includes("/challenge"),
    onLogout: (reason) => challengeHits.push(reason),
  });
  challengeContext.emit("page", {
    url: () => "https://onlyfans.com/challenge",
    on: () => undefined,
  });
  assert.deepEqual(challengeHits, ["challenge"]);

  const authHits: Array<"login" | "challenge" | "401"> = [];
  watchOpenContext(authContext as WatchableContext, {
    isLoginUrl: () => false,
    isChallengeUrl: () => false,
    onLogout: (reason) => authHits.push(reason),
  });
  authContext.emit("response", { url: () => "https://onlyfans.com/api2/v2/users/me", status: () => 401 });
  assert.deepEqual(authHits, ["401"]);
  assert.equal(isSessionProbePath("https://onlyfans.com/api2/v2/users/me"), true);
  assert.equal(isSessionProbePath("https://onlyfans.com/api2/v2/chats"), true);
  assert.equal(isSessionProbePath("https://onlyfans.com/front/static/app.js"), false);

  const context = fakeContext();
  const scheduled: Array<() => void> = [];
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "acc-ok" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async () => ({ context, release: async () => undefined }),
    markLoginRequired: async (id) => {
      marked.push(id);
    },
    keepAlive: async () => ({ logout: true }),
    setTimeout: ((fn: () => void) => {
      scheduled.push(fn);
      return scheduled.length;
    }) as unknown as typeof setTimeout,
    clearTimeout: () => undefined,
    random: () => 0.5,
    keepAliveMs: 180_000,
  });
  await supervisor.adopt("acc-ok");
  assert.equal(scheduled.length, 1);
  await scheduled[0]?.();
  await Promise.resolve();
  assert.deepEqual(marked, ["acc-ok"]);
  assert.equal(reasons.length, 0);
  await supervisor.stop();
});

test("un reto transitorio o un relanzamiento solo se registran en el log", async () => {
  const marked: string[] = [];
  const logs: string[] = [];
  const context = fakeContext();
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "acc-ok" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async () => ({ context, release: async () => undefined }),
    markLoginRequired: async (id) => {
      marked.push(id);
    },
    keepAlive: async () => ({ logout: false }),
    log: (message) => logs.push(message),
    setTimeout: (() => 1) as unknown as typeof setTimeout,
    clearTimeout: () => undefined,
    random: () => 0.5,
    keepAliveMs: 180_000,
  });
  await supervisor.adopt("acc-ok");
  context.emit("page", {
    url: () => "https://onlyfans.com/challenge",
    on: () => undefined,
  });
  await Promise.resolve();
  assert.deepEqual(marked, []);
  assert.equal(logs.some((line) => line.includes("estado=reto")), true);
  context.emit("close");
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(marked, []);
  assert.equal(logs.some((line) => line.includes("estado=cerrado") || line.includes("estado=reintento")), true);
  await supervisor.stop();
});

test("el keep-alive firma desde el contexto con el UA nativo y sin cookie en la página", async () => {
  const sent: Array<{ url: string; headers: Record<string, string> }> = [];
  const nativeUa = "Mozilla/5.0 NativeChrome/158.0.0.0";
  const page = {
    url: () => "https://onlyfans.com/",
    evaluate: async (fn: (input: { url: string; headers: Record<string, string> }) => unknown, input?: { url: string; headers: Record<string, string> }) => {
      if (typeof fn === "function" && fn.length === 0) return nativeUa;
      return { status: 200, body: { count: 0 } };
    },
  };
  const context = {
    pages: () => [page],
    storageState: async () => ({
      cookies: [
        { name: "sess", value: "no-imprimir", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
        { name: "auth_id", value: "123", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
        { name: "fp", value: "huella", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" },
      ],
      origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
    }),
  } as unknown as BrowserContext;
  const rules = parseSignRules({
    static_param: "param",
    format: "1:{}:{:x}:2",
    checksum_indexes: [0, 1],
    checksum_constants: [4, 6],
    checksum_constant: 10,
    app_token: "token",
    remove_headers: ["user-id"],
  });
  assert.ok(rules);
  const result = await signedKeepAliveFromContext(context, {
    now: () => 1_700_000_000_000,
    rules,
    userAgent: nativeUa,
    evaluate: async (_page, url, headers) => {
      sent.push({ url, headers });
      return { status: 200, body: { count: 1 } };
    },
  });
  assert.equal(result.logout, false);
  assert.equal(result.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url.endsWith(KEEP_ALIVE_PATH), true);
  assert.equal(Object.hasOwn(sent[0]?.headers ?? {}, "cookie"), false);
  assert.equal(Object.hasOwn(sent[0]?.headers ?? {}, "Cookie"), false);
  assert.equal(Object.hasOwn(sent[0]?.headers ?? {}, "user-agent"), false);
  assert.ok(sent[0]?.headers.sign);
  assert.ok(sent[0]?.headers.time);
  const dump = JSON.stringify(sent);
  assert.equal(dump.includes("no-imprimir"), false);
  assert.equal(dump.includes("cookie"), false);
});

test("el cierre ordenado no borra perfiles, sesiones ni proxies", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "fanlink-supervisor-"));
  const profile = path.join(root, "profiles", "acc-ok", "Preferences");
  const session = path.join(root, "sessions", "acc-ok.bin");
  const proxy = path.join(root, "proxies", "acc-ok.bin");
  await mkdir(path.dirname(profile), { recursive: true });
  await mkdir(path.dirname(session), { recursive: true });
  await mkdir(path.dirname(proxy), { recursive: true });
  await writeFile(profile, "perfil");
  await writeFile(session, "sesion");
  await writeFile(proxy, "proxy");
  let closed = 0;
  let stopped = 0;
  await orderlyShutdown({
    stopSupervisor: async () => {
      stopped += 1;
    },
    closeSessions: async () => {
      closed += 1;
    },
  });
  assert.equal(stopped, 1);
  assert.equal(closed, 1);
  assert.equal(await readFile(profile, "utf8"), "perfil");
  assert.equal(await readFile(session, "utf8"), "sesion");
  assert.equal(await readFile(proxy, "utf8"), "proxy");
  await rm(root, { recursive: true, force: true });
});

test("SIGTERM en prueba no registra el apagado; fuera de test sí cierra sin borrar", async () => {
  const events = new EventEmitter();
  let exited: number | undefined;
  let closed = 0;
  const detach = attachProcessShutdown(
    {
      closeSessions: async () => {
        closed += 1;
      },
      exit: (code) => {
        exited = code;
      },
    },
    events,
    ["--test"],
  );
  events.emit("SIGTERM");
  assert.equal(closed, 0);
  assert.equal(exited, undefined);
  detach();

  const live = new EventEmitter();
  const stop = attachProcessShutdown(
    {
      closeSessions: async () => {
        closed += 1;
      },
      exit: (code) => {
        exited = code;
      },
    },
    live,
    [],
  );
  live.emit("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(closed, 1);
  assert.equal(exited, 0);
  stop();
});

test("un perfil always-on no se aparca a los 10 minutos", async () => {
  const previous = process.env.FANLINK_LIVE_KEEP_MS;
  process.env.FANLINK_LIVE_KEEP_MS = "20";
  let closed = 0;
  const context = fakeContext();
  const owner = new ProfileOwner({
    async openShared() {
      return fakeContext();
    },
    async openExclusive() {
      return fakeContext();
    },
    async openVisible() {
      return context;
    },
    async persist() {},
    async closeContext() {
      closed += 1;
    },
    isStopped() {
      return false;
    },
  });
  try {
    const lease = await owner.leaseAlwaysOn("acc-24h");
    await lease.release();
    assert.equal(owner.isAlwaysOn("acc-24h"), true);
    await new Promise((resolve) => setTimeout(resolve, Math.max(liveKeepMs(), 20) + 30));
    assert.equal(closed, 0, "el supervisor no debe dropar el perfil por park");
    const again = await owner.leaseVisible("acc-24h");
    assert.equal(again.context, context);
    await again.release();
    assert.equal(closed, 0);
  } finally {
    if (previous == null) delete process.env.FANLINK_LIVE_KEEP_MS;
    else process.env.FANLINK_LIVE_KEEP_MS = previous;
    await owner.closeAll();
  }
});

test("el login hace ceder el supervisor y closeAll no borra el perfil", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "fanlink-profile-"));
  const file = path.join(root, "Preferences");
  await writeFile(file, "vivo");
  let yielded = 0;
  let openedExclusive = 0;
  const shared = fakeContext();
  const exclusive = fakeContext();
  const owner = new ProfileOwner({
    async openShared() {
      return shared;
    },
    async openExclusive() {
      openedExclusive += 1;
      return exclusive;
    },
    async openVisible() {
      return shared;
    },
    async persist() {},
    async closeContext() {},
    isStopped() {
      return false;
    },
  });
  owner.setYieldHandler(async () => {
    yielded += 1;
    await held?.release();
  });
  const held = await owner.leaseAlwaysOn("acc-login");
  const login = await owner.login("acc-login");
  assert.equal(yielded, 1);
  assert.equal(openedExclusive, 1);
  assert.equal(login.context, exclusive);
  await login.release();
  await owner.closeAll();
  assert.equal(await readFile(file, "utf8"), "vivo");
  await rm(root, { recursive: true, force: true });
});

test("al abrir, el supervisor deja la ventana en la sesión con showHome", async () => {
  const context = fakeContext();
  const logs: string[] = [];
  const shown: string[] = [];
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "a1" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async () => ({ context, release: async () => undefined }),
    markLoginRequired: async () => undefined,
    showHome: async (accountId) => {
      shown.push(accountId);
      return "abierta cerradas=1 status=200";
    },
    setTimeout: (() => 0) as unknown as typeof setTimeout,
    clearTimeout: (() => undefined) as unknown as typeof clearTimeout,
    log: (line) => logs.push(line),
  });
  await supervisor.adopt("a1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(shown, ["a1"]);
  assert.equal(logs.some((line) => line.includes("estado=abierto")), true);
  assert.equal(logs.some((line) => line.includes("inicio=abierta cerradas=1 status=200")), true);
  await supervisor.stop();
});

test("un 401 de la web no marca la cuenta caída si la API firmada no lo confirma", async () => {
  const context = fakeContext();
  const marked: string[] = [];
  const logs: string[] = [];
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "a1" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async () => ({ context, release: async () => undefined }),
    markLoginRequired: async (id) => {
      marked.push(id);
    },
    confirmLoginRequired: async () => false,
    setTimeout: (() => 0) as unknown as typeof setTimeout,
    clearTimeout: (() => undefined) as unknown as typeof clearTimeout,
    log: (line) => logs.push(line),
  });
  await supervisor.adopt("a1");
  context.emit("response", { url: () => "https://onlyfans.com/api2/v2/users/me", status: () => 401 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(marked, []);
  assert.equal(logs.some((line) => line.includes("estado=sesion-web motivo=401 api=no-confirma accion=sigue")), true);
  await supervisor.stop();
});

test("con 401 confirmado por la API firmada sí se marca", async () => {
  const context = fakeContext();
  const marked: string[] = [];
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "a1" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async () => ({ context, release: async () => undefined }),
    markLoginRequired: async (id) => {
      marked.push(id);
    },
    confirmLoginRequired: async () => true,
    setTimeout: (() => 0) as unknown as typeof setTimeout,
    clearTimeout: (() => undefined) as unknown as typeof clearTimeout,
  });
  await supervisor.adopt("a1");
  context.emit("response", { url: () => "https://onlyfans.com/api2/v2/users/me", status: () => 401 });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(marked, ["a1"]);
  await supervisor.stop();
});

test("al arrancar revisa las cuentas caídas con sesión guardada y no toca las demás", async () => {
  const checked: string[] = [];
  const logs: string[] = [];
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [
      account({ id: "caida", sessionRejected: true, status: "expired", connection: "login_required" }),
      account({ id: "sin-sesion", sessionRejected: true, hasStorageState: false, status: "expired" }),
      account({ id: "ok" }),
    ],
    hasProxy: async () => false,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async () => ({ context: fakeContext(), release: async () => undefined }),
    markLoginRequired: async () => undefined,
    reviveIfApiAccepts: async (id) => {
      checked.push(id);
      return "revivida";
    },
    setTimeout: (() => 0) as unknown as typeof setTimeout,
    clearTimeout: (() => undefined) as unknown as typeof clearTimeout,
    log: (line) => logs.push(line),
  });
  await supervisor.start();
  assert.deepEqual(checked, ["caida"]);
  assert.equal(logs.some((line) => line.includes("perfil=caida revisar-caida=revivida")), true);
  await supervisor.stop();
});

test("el supervisor deja de relanzar Chrome al agotar los intentos", async () => {
  const opened: string[] = [];
  const logs: string[] = [];
  const timers = new Map<number, () => void>();
  let nextId = 1;
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "acc-ok" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    leaseAlwaysOn: async () => {
      opened.push("acc-ok");
      throw new Error("no arranca");
    },
    markLoginRequired: async () => undefined,
    setTimeout: ((fn: () => void) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => {
      timers.delete(id);
    }) as unknown as typeof clearTimeout,
    random: () => 0.5,
    log: (line) => logs.push(line),
  });
  await supervisor.adopt("acc-ok");
  assert.equal(opened.length, 1);
  for (let i = 0; i < RESTART_MAX_ATTEMPTS; i += 1) {
    const pending = [...timers.values()];
    timers.clear();
    if (i === RESTART_MAX_ATTEMPTS - 1) {
      assert.equal(pending.length, 0);
      break;
    }
    assert.equal(pending.length > 0, true, `falta el reintento ${i + 1}`);
    await pending.at(-1)?.();
    await Promise.resolve();
    await Promise.resolve();
  }
  assert.equal(opened.length, RESTART_MAX_ATTEMPTS);
  assert.equal(logs.some((line) => line.includes("estado=parado") && line.includes("reintentos-agotados")), true);
  await supervisor.stop();
});

type Harness = {
  supervisor: BrowserSupervisor;
  contexts: Array<BrowserContext & EventEmitter>;
  waits: number[];
  logs: string[];
  stopped: string[];
  cleared: string[];
  clock: { now: number };
  timers: Map<number, { fn: () => void; ms: number }>;
  flush: () => Promise<void>;
  /** Cierra el Chrome abierto y lanza el reintento programado. Devuelve la espera usada o null si no hay reintento. */
  dieAndRestart: () => Promise<number | null>;
};

function harness(options: { keepAlive?: () => Promise<{ logout: boolean; status?: number | null }> } = {}): Harness {
  const contexts: Array<BrowserContext & EventEmitter> = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const waits: number[] = [];
  const logs: string[] = [];
  const stopped: string[] = [];
  const cleared: string[] = [];
  const clock = { now: 1_000_000 };
  let nextId = 1;
  const flush = async () => {
    for (let i = 0; i < 6; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => [account({ id: "acc-ok" })],
    hasProxy: async () => true,
    markProxyMissing: async () => undefined,
    markStopped: async (id) => {
      stopped.push(id);
    },
    clearStopped: async (id) => {
      cleared.push(id);
    },
    leaseAlwaysOn: async () => {
      const context = fakeContext();
      contexts.push(context);
      return { context, release: async () => undefined };
    },
    markLoginRequired: async () => undefined,
    keepAlive: options.keepAlive ?? (async () => ({ logout: false, status: 200 })),
    now: () => clock.now,
    setTimeout: ((fn: () => void, ms?: number) => {
      const id = nextId++;
      timers.set(id, { fn, ms: ms ?? 0 });
      return id;
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => {
      timers.delete(id);
    }) as unknown as typeof clearTimeout,
    random: () => 0.5,
    keepAliveMs: 180_000,
    log: (line) => logs.push(line),
  });
  const dieAndRestart = async () => {
    contexts.at(-1)?.emit("close");
    await flush();
    const restart = [...timers.entries()].filter(([, timer]) => timer.ms < 180_000).at(-1);
    if (!restart) return null;
    timers.delete(restart[0]);
    waits.push(restart[1].ms);
    restart[1].fn();
    await flush();
    return restart[1].ms;
  };
  return { supervisor, contexts, waits, logs, stopped, cleared, clock, timers, flush, dieAndRestart };
}

test("un Chrome que abre y muere enseguida no entra en un bucle de 1 s: el backoff crece y se agota el tope", async () => {
  const h = harness();
  await h.supervisor.adopt("acc-ok");
  for (let i = 0; i < RESTART_MAX_ATTEMPTS + 2; i += 1) {
    if ((await h.dieAndRestart()) === null) break;
  }
  assert.equal(h.contexts.length, RESTART_MAX_ATTEMPTS);
  assert.equal(h.waits.length, RESTART_MAX_ATTEMPTS - 1);
  assert.deepEqual(h.waits, [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000]);
  assert.deepEqual(h.stopped, ["acc-ok"]);
  assert.equal(h.logs.some((line) => line.includes("estado=parado") && line.includes("accion=reconectar")), true);
  await h.supervisor.stop();
});

test("tras el tope, reconcile cada 3 min no vuelve a abrir Chrome hasta una acción manual", async () => {
  const h = harness();
  await h.supervisor.adopt("acc-ok");
  for (let i = 0; i < RESTART_MAX_ATTEMPTS + 2; i += 1) {
    if ((await h.dieAndRestart()) === null) break;
  }
  const launched = h.contexts.length;
  assert.equal(launched, RESTART_MAX_ATTEMPTS);
  for (let i = 0; i < 5; i += 1) {
    await h.supervisor.reconcile();
    await h.flush();
  }
  assert.equal(h.contexts.length, launched, "reconcile no debe relanzar una cuenta parada");
  assert.equal([...h.timers.values()].filter((timer) => timer.ms < 180_000).length, 0);
  await h.supervisor.resume("acc-ok");
  assert.equal(h.contexts.length, launched + 1, "reconectar sí la reabre");
  assert.deepEqual(h.cleared, ["acc-ok"]);
  assert.equal(h.logs.some((line) => line.includes("estado=reanudado")), true);
  await h.supervisor.stop();
});

test("el contador de intentos vuelve a 0 tras estar abierto el tiempo estable", async () => {
  const h = harness();
  await h.supervisor.adopt("acc-ok");
  assert.equal(await h.dieAndRestart(), 1_000);
  assert.equal(await h.dieAndRestart(), 2_000);
  h.clock.now += STABLE_OPEN_MS + 1_000;
  assert.equal(await h.dieAndRestart(), 1_000);
  await h.supervisor.stop();
});

test("el primer keepalive bueno pone el contador de intentos a 0 y quita el aviso de parada", async () => {
  const h = harness();
  await h.supervisor.adopt("acc-ok");
  assert.equal(await h.dieAndRestart(), 1_000);
  assert.equal(await h.dieAndRestart(), 2_000);
  const keepAlive = [...h.timers.entries()].find(([, timer]) => timer.ms >= 100_000);
  assert.ok(keepAlive);
  h.timers.delete(keepAlive[0]);
  keepAlive[1].fn();
  await h.flush();
  assert.deepEqual(h.cleared, ["acc-ok"]);
  assert.equal(await h.dieAndRestart(), 1_000);
  await h.supervisor.stop();
});

test("un keepalive con status null no pone el contador de intentos a 0", async () => {
  const h = harness({ keepAlive: async () => ({ logout: false, status: null }) });
  await h.supervisor.adopt("acc-ok");
  assert.equal(await h.dieAndRestart(), 1_000);
  assert.equal(await h.dieAndRestart(), 2_000);
  const keepAlive = [...h.timers.entries()].find(([, timer]) => timer.ms >= 100_000);
  assert.ok(keepAlive);
  h.timers.delete(keepAlive[0]);
  keepAlive[1].fn();
  await h.flush();
  assert.deepEqual(h.cleared, []);
  assert.equal(await h.dieAndRestart(), 4_000);
  await h.supervisor.stop();
});

test("una cuenta parada se suelta al pausarla y reactivarla (acción manual)", async () => {
  const h = harness();
  await h.supervisor.adopt("acc-ok");
  for (let i = 0; i < RESTART_MAX_ATTEMPTS + 2; i += 1) {
    if ((await h.dieAndRestart()) === null) break;
  }
  await h.supervisor.clearHalt("acc-ok");
  await h.supervisor.reconcile();
  assert.equal(h.contexts.length, RESTART_MAX_ATTEMPTS + 1);
  assert.equal(SUPERVISOR_STOPPED_LABEL.includes("Reconectar"), true);
  await h.supervisor.stop();
});
