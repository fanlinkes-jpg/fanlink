import type { BrowserContext, Page } from "playwright";
import { parseStorageState } from "./storage-state.ts";
import { onlyFansSite } from "./onlyfans.ts";
import { sessionForApi, signedHeaders } from "../sync/of-chat-api.ts";
import { loadSignRules, type SignRules } from "../sync/of-sign.ts";
import type { Account } from "../types.ts";
import { launchErrorHeadline } from "./launch-log.ts";

/** Lectura firmada barata: el recuento de avisos. */
export const KEEP_ALIVE_PATH = "/api2/v2/users/notifications/count";
export const PROXY_REQUIRED_LABEL = "Falta el proxy de esta cuenta. No se ha abierto el navegador.";
const DEFAULT_KEEP_ALIVE_MS = 3 * 60_000;
const BACKOFF_CAP_MS = 5 * 60_000;
/** Tope de relanzamientos seguidos de un Chrome que no arranca o se cierra. */
export const RESTART_MAX_ATTEMPTS = 8;
const PROXY_RETRY_MS = 5 * 60_000;
/** Un Chrome que aguanta abierto esto sin cerrarse se da por estable y el contador de intentos vuelve a 0. */
export const STABLE_OPEN_MS = 5 * 60_000;
export const SUPERVISOR_STOPPED_LABEL =
  "El navegador de esta cuenta se paró tras varios cierres seguidos y no se reintenta solo. Pulsa Reconectar.";

/** Chrome estable con identidad nativa no arrancó para la vista o el supervisor: no se prueba otro navegador. */
export const LIVE_CHROME_FAILED_LABEL =
  "Chrome no arrancó para esta cuenta y no se prueba con otro navegador (misma huella siempre). Pulsa Reconectar.";

export function isLiveChromeFailedError(text: string | null | undefined): boolean {
  return text === LIVE_CHROME_FAILED_LABEL;
}

export type SupervisedAccount = Pick<
  Account,
  "id" | "hasStorageState" | "loginInProgress" | "identityState" | "sessionRejected" | "connection" | "status"
> & { paused?: boolean };

export type ProfileLease = {
  context: BrowserContext;
  release: () => Promise<void>;
};

export function envFlagOn(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  return v === "true" || v === "1" || v === "on" || v === "yes";
}

/** Solo se enciende con un valor explícito. En el contenedor va a true; en el Mac no se define. */
export function supervisorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return envFlagOn(env.FANLINK_BROWSER_SUPERVISOR);
}

export function keepAliveMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.FANLINK_BROWSER_KEEPALIVE_MS);
  if (Number.isFinite(raw) && raw >= 30_000) return Math.min(raw, 15 * 60_000);
  return DEFAULT_KEEP_ALIVE_MS;
}

/** Jitter de ±20 % para no alinear todas las cuentas. */
export function keepAliveDelay(baseMs: number, random: () => number = Math.random): number {
  const jitter = 0.2;
  return Math.max(1_000, Math.round(baseMs * (1 - jitter + random() * jitter * 2)));
}

/** 1s, 2s, 4s… hasta 5 min, con jitter de ±20 %. */
export function restartBackoffMs(attempt: number, random: () => number = Math.random): number {
  const exp = 1_000 * 2 ** Math.max(0, Math.min(16, attempt));
  return keepAliveDelay(Math.min(BACKOFF_CAP_MS, exp), random);
}

export function shouldRestartChrome(attempt: number): boolean {
  return attempt < RESTART_MAX_ATTEMPTS;
}

export function shouldSupervise(account: SupervisedAccount): boolean {
  if (account.paused) return false;
  if (!account.hasStorageState) return false;
  if (account.loginInProgress) return false;
  if (account.identityState === "mismatch") return false;
  if (account.sessionRejected) return false;
  if (account.connection === "login_required") return false;
  if (account.status === "expired" || account.status === "pending_login") return false;
  return true;
}

export function isSupervisorStoppedError(text: string | null | undefined): boolean {
  return Boolean(text && text.includes("no se reintenta solo"));
}

export function isProxyRequiredError(text: string | null | undefined): boolean {
  return Boolean(text && text.includes("Falta el proxy de esta cuenta"));
}

export function isSessionProbePath(raw: string): boolean {
  try {
    const path = new URL(raw).pathname;
    return (
      path === "/api2/v2/users/me" ||
      path === KEEP_ALIVE_PATH ||
      path === "/api2/v2/chats"
    );
  } catch {
    return false;
  }
}

export type SupervisorDeps = {
  listAccounts: () => Promise<SupervisedAccount[]>;
  hasProxy: (accountId: string) => Promise<boolean>;
  markProxyMissing: (accountId: string) => Promise<void>;
  clearProxyMissing?: (accountId: string) => Promise<void>;
  /** Tope de reintentos agotado: se marca en el estado de la cuenta (panel) hasta que alguien reconecte. */
  markStopped?: (accountId: string) => Promise<void>;
  clearStopped?: (accountId: string) => Promise<void>;
  leaseAlwaysOn: (accountId: string) => Promise<ProfileLease>;
  /** true solo si la API firmada con la sesión guardada confirma 401 o invitado. */
  confirmLoginRequired?: (accountId: string) => Promise<boolean>;
  /** Al arrancar, revive una cuenta caída si la API firmada la acepta. */
  reviveIfApiAccepts?: (accountId: string) => Promise<string>;
  markLoginRequired: (accountId: string) => Promise<void>;
  keepAlive?: (accountId: string, context: BrowserContext) => Promise<{ logout: boolean; status?: number | null }>;
  /** Tras abrir: deja la ventana visible en la sesión (no en about:blank). */
  showHome?: (accountId: string, context: BrowserContext) => Promise<string>;
  isLoginUrl?: (url: string) => boolean;
  isChallengeUrl?: (url: string) => boolean;
  now?: () => number;
  random?: () => number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
  log?: (message: string) => void;
  keepAliveMs?: number;
};

type Watched = {
  lease: ProfileLease;
  unwatch: () => void;
};

export class BrowserSupervisor {
  private stopped = false;
  private readonly running = new Map<string, Watched>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly attempts = new Map<string, number>();
  /** Cuentas paradas tras agotar el tope: solo una acción manual (resume/clearHalt) las suelta. */
  private readonly halted = new Set<string>();
  private readonly openedAt = new Map<string, number>();
  private readonly verified = new Set<string>();
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly deps: SupervisorDeps;
  private readonly wait: typeof setTimeout;
  private readonly cancel: typeof clearTimeout;
  private readonly random: () => number;
  private readonly baseKeepAliveMs: number;

  constructor(deps: SupervisorDeps) {
    this.deps = deps;
    this.wait = deps.setTimeout ?? setTimeout;
    this.cancel = deps.clearTimeout ?? clearTimeout;
    this.random = deps.random ?? Math.random;
    this.baseKeepAliveMs = deps.keepAliveMs ?? keepAliveMs();
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.reviveWebRejected();
    await this.reconcile();
    this.armReconcile();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconcileTimer) {
      this.cancel(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
    for (const timer of this.timers.values()) this.cancel(timer);
    this.timers.clear();
    const ids = [...this.running.keys()];
    for (const id of ids) await this.yield(id);
  }

  /**
   * Al arrancar: las cuentas marcadas caídas con la sesión guardada se
   * comprueban una vez con la API firmada. Si la acepta, vuelven a activas.
   */
  private async reviveWebRejected(): Promise<void> {
    if (!this.deps.reviveIfApiAccepts) return;
    let accounts: SupervisedAccount[] = [];
    try {
      accounts = await this.deps.listAccounts();
    } catch {
      return;
    }
    for (const account of accounts) {
      if (!account.hasStorageState || account.loginInProgress || !account.sessionRejected) continue;
      if (account.identityState === "mismatch") continue;
      const result = await this.deps.reviveIfApiAccepts(account.id).catch(() => "sin-dato");
      this.deps.log?.(`[fanlink:navegador] supervisor perfil=${account.id} revisar-caida=${result}`);
    }
  }

  async reconcile(): Promise<void> {
    if (this.stopped) return;
    const accounts = await this.deps.listAccounts();
    const wanted = new Set<string>();
    for (const account of accounts) {
      if (!shouldSupervise(account)) {
        if (this.running.has(account.id)) await this.yield(account.id);
        // Pausar o pedir reconexión es una acción manual: suelta la parada.
        if (this.halted.has(account.id)) await this.clearHalt(account.id);
        continue;
      }
      wanted.add(account.id);
      if (this.halted.has(account.id)) continue;
      if (!this.running.has(account.id) && !this.timers.has(account.id)) {
        await this.adopt(account.id);
      }
    }
    for (const id of [...this.running.keys()]) {
      if (!wanted.has(id)) await this.yield(id);
    }
  }

  /** Acción manual (reconectar, reactivar): suelta la parada y el contador de intentos. */
  async clearHalt(accountId: string): Promise<void> {
    const wasHalted = this.halted.delete(accountId);
    this.attempts.delete(accountId);
    if (wasHalted) {
      this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=reanudado motivo=accion-manual`);
      await this.deps.clearStopped?.(accountId).catch(() => undefined);
    }
  }

  /** Acción manual: suelta la parada y vuelve a abrir el navegador. */
  async resume(accountId: string): Promise<void> {
    await this.clearHalt(accountId);
    await this.adopt(accountId);
  }

  /** Tras agotar el tope: no se programa nada más y el panel lo muestra. */
  private async halt(accountId: string, failed: number): Promise<void> {
    this.halted.add(accountId);
    this.clearTimer(accountId);
    this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=parado motivo=reintentos-agotados intentos=${failed} accion=reconectar`);
    try {
      await this.deps.markStopped?.(accountId);
    } catch {
      /* el aviso del panel se reintenta con la siguiente acción */
    }
  }

  async adopt(accountId: string): Promise<void> {
    if (this.stopped || this.running.has(accountId) || this.halted.has(accountId)) return;
    this.clearTimer(accountId);
    const hasProxy = await this.deps.hasProxy(accountId);
    if (!hasProxy) {
      await this.deps.markProxyMissing(accountId);
      this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} proxy=falta`);
      this.schedule(accountId, PROXY_RETRY_MS);
      return;
    }
    try {
      const lease = await this.deps.leaseAlwaysOn(accountId);
      if (this.stopped) {
        await lease.release();
        return;
      }
      await this.deps.clearProxyMissing?.(accountId);
      // El contador NO se pone a 0 al abrir: un Chrome que abre y muere enseguida
      // seguiría en bucle. Vuelve a 0 con el primer keepalive bueno o tras STABLE_OPEN_MS abierto.
      this.openedAt.set(accountId, (this.deps.now ?? Date.now)());
      const unwatch = watchOpenContext(lease.context as WatchableContext, {
        isLoginUrl: this.deps.isLoginUrl ?? ((url) => onlyFansSite.isLoginUrl(url)),
        isChallengeUrl: this.deps.isChallengeUrl ?? ((url) => onlyFansSite.isInconclusiveUrl?.(url) ?? url.includes("/challenge")),
        onClose: () => {
          void this.onBrowserClosed(accountId);
        },
        onLogout: (reason) => {
          void this.onLogout(accountId, reason);
        },
      });
      this.running.set(accountId, { lease, unwatch });
      this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=abierto`);
      if (this.deps.showHome) {
        void this.deps
          .showHome(accountId, lease.context)
          .then((note) => this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} inicio=${note}`))
          .catch((error) => {
            const detail = error instanceof Error ? error.message.split("\n")[0] : "error";
            this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} inicio=fallo detalle=${detail.slice(0, 120)}`);
          });
      }
      this.armKeepAlive(accountId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "error";
      if (isProxyRequiredError(message)) {
        await this.deps.markProxyMissing(accountId);
        this.schedule(accountId, PROXY_RETRY_MS);
        return;
      }
      const failed = (this.attempts.get(accountId) ?? 0) + 1;
      this.attempts.set(accountId, failed);
      if (!shouldRestartChrome(failed)) {
        await this.halt(accountId, failed);
        return;
      }
      const wait = restartBackoffMs(failed - 1, this.random);
      this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=reintento intento=${failed} espera=${wait}ms motivo="${launchErrorHeadline(error)}"`);
      this.schedule(accountId, wait);
    }
  }

  async yield(accountId: string): Promise<void> {
    this.clearTimer(accountId);
    const watched = this.running.get(accountId);
    if (!watched) return;
    this.running.delete(accountId);
    this.openedAt.delete(accountId);
    this.verified.delete(accountId);
    watched.unwatch();
    await watched.lease.release();
  }

  private async onBrowserClosed(accountId: string): Promise<void> {
    if (this.stopped) return;
    if (!this.running.has(accountId)) return;
    this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=cerrado`);
    const opened = this.openedAt.get(accountId);
    const openFor = opened === undefined ? 0 : (this.deps.now ?? Date.now)() - opened;
    await this.yield(accountId);
    if (this.stopped) return;
    if (openFor >= STABLE_OPEN_MS) this.attempts.set(accountId, 0);
    const failed = (this.attempts.get(accountId) ?? 0) + 1;
    this.attempts.set(accountId, failed);
    if (!shouldRestartChrome(failed)) {
      await this.halt(accountId, failed);
      return;
    }
    const wait = restartBackoffMs(failed - 1, this.random);
    this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=reintento intento=${failed} espera=${wait}ms motivo=cerrado`);
    this.schedule(accountId, wait);
  }

  private async onLogout(accountId: string, reason: "login" | "challenge" | "401"): Promise<void> {
    if (this.stopped) return;
    if (reason === "challenge") {
      this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=reto`);
      return;
    }
    if (this.deps.confirmLoginRequired) {
      // La señal viene de la web o del ping de la pestaña. Solo la API firmada
      // con la sesión guardada decide; si la acepta, la cuenta sigue activa.
      const confirmed = await this.deps.confirmLoginRequired(accountId).catch(() => false);
      if (!confirmed) {
        this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=sesion-web motivo=${reason} api=no-confirma accion=sigue`);
        return;
      }
    }
    this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} estado=sesion motivo=${reason}`);
    this.clearTimer(accountId);
    try {
      await this.deps.markLoginRequired(accountId);
    } catch {
      /* la alerta se reintenta en el siguiente recuento */
    }
    await this.yield(accountId);
  }

  private armKeepAlive(accountId: string): void {
    const delay = keepAliveDelay(this.baseKeepAliveMs, this.random);
    this.schedule(accountId, delay, () => {
      void this.tickKeepAlive(accountId);
    });
  }

  private async tickKeepAlive(accountId: string): Promise<void> {
    const watched = this.running.get(accountId);
    if (!watched || this.stopped) return;
    try {
      const ping = this.deps.keepAlive
        ?? ((_, context) => signedKeepAliveFromContext(context));
      const result = await ping(accountId, watched.lease.context);
      if (result.logout) {
        await this.onLogout(accountId, "401");
        return;
      }
      // Solo un keepalive con status 200 cuenta como estable. Un status null
      // (sin pestaña, sin UA, sin sesión) no pone el contador a 0.
      if (result.status === 200) {
        if (this.attempts.has(accountId)) this.attempts.delete(accountId);
        if (!this.verified.has(accountId)) {
          this.verified.add(accountId);
          await this.deps.clearStopped?.(accountId).catch(() => undefined);
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "error";
      this.deps.log?.(`[fanlink:navegador] supervisor perfil=${accountId} keepalive=fallo detalle=${detail.slice(0, 80)}`);
    }
    if (this.running.has(accountId)) this.armKeepAlive(accountId);
  }

  private armReconcile(): void {
    if (this.stopped) return;
    this.reconcileTimer = this.wait(() => {
      void this.reconcile().finally(() => this.armReconcile());
    }, this.baseKeepAliveMs);
  }

  private schedule(accountId: string, ms: number, fn?: () => void): void {
    this.clearTimer(accountId);
    const timer = this.wait(() => {
      this.timers.delete(accountId);
      if (fn) fn();
      else void this.adopt(accountId);
    }, ms);
    this.timers.set(accountId, timer);
  }

  private clearTimer(accountId: string): void {
    const timer = this.timers.get(accountId);
    if (timer) this.cancel(timer);
    this.timers.delete(accountId);
  }
}

export type WatchableContext = {
  on: (event: string, listener: (...args: any[]) => void) => unknown;
  off?: (event: string, listener: (...args: any[]) => void) => unknown;
  pages?: () => Array<{
    url: () => string;
    on: (event: string, listener: (...args: any[]) => void) => unknown;
    off?: (event: string, listener: (...args: any[]) => void) => unknown;
  }>;
};

export function watchOpenContext(
  context: WatchableContext,
  hooks: {
    isLoginUrl: (url: string) => boolean;
    isChallengeUrl: (url: string) => boolean;
    onLogout: (reason: "login" | "challenge" | "401") => void;
    onClose?: () => void;
  },
): () => void {
  let armed = true;
  const fire = (reason: "login" | "challenge" | "401"): void => {
    if (!armed) return;
    if (reason === "challenge") {
      hooks.onLogout(reason);
      return;
    }
    armed = false;
    hooks.onLogout(reason);
  };
  const inspectUrl = (raw: string): void => {
    if (!armed || !raw) return;
    if (hooks.isLoginUrl(raw)) fire("login");
    else if (hooks.isChallengeUrl(raw)) fire("challenge");
  };
  const onResponse = ((response: { url: () => string; status: () => number }) => {
    if (!armed) return;
    try {
      if (response.status() === 401 && isSessionProbePath(response.url())) fire("401");
    } catch {
      /* respuesta ya cerrada */
    }
  }) as (...args: any[]) => void;
  let closed = false;
  const onClose = (() => {
    if (closed) return;
    closed = true;
    hooks.onClose?.();
  }) as (...args: any[]) => void;
  const onPage = ((page: { url: () => string; on: (event: string, listener: (...args: any[]) => void) => void }) => {
    bindPage(page);
  }) as (...args: any[]) => void;
  const pages: Array<{ on: (event: string, listener: (...args: any[]) => void) => void; off?: (event: string, listener: (...args: any[]) => void) => void }> = [];
  const pageHandlers = new Map<object, (...args: any[]) => void>();

  function bindPage(page: { url: () => string; on: (event: string, listener: (...args: any[]) => void) => void; off?: (event: string, listener: (...args: any[]) => void) => void }): void {
    try {
      inspectUrl(page.url());
    } catch {
      /* página cerrada */
    }
    const onNav = ((frame?: { url?: () => string }) => {
      const raw = frame && typeof frame.url === "function" ? frame.url() : page.url();
      inspectUrl(raw);
    }) as (...args: any[]) => void;
    page.on("framenavigated", onNav);
    pageHandlers.set(page, onNav);
    pages.push(page);
  }

  context.on("response", onResponse);
  context.on("close", onClose);
  context.on("page", onPage);
  try {
    for (const page of context.pages?.() ?? []) bindPage(page);
  } catch {
    /* contexto ya cerrado */
  }

  return () => {
    armed = false;
    context.off?.("response", onResponse);
    context.off?.("close", onClose);
    context.off?.("page", onPage);
    for (const page of pages) {
      const handler = pageHandlers.get(page);
      if (handler) page.off?.("framenavigated", handler);
    }
  };
}

export async function signedKeepAliveFromContext(
  context: BrowserContext,
  deps: {
    now?: () => number;
    fetch?: typeof fetch;
    userAgent?: string;
    rules?: SignRules;
    evaluate?: (page: Page, path: string, headers: Record<string, string>) => Promise<{ status: number; body: unknown }>;
  } = {},
): Promise<{ logout: boolean; status: number | null }> {
  const now = deps.now ?? Date.now;
  const page = await pageForKeepAlive(context);
  if (!page) return { logout: false, status: null };
  const userAgent = deps.userAgent ?? await page.evaluate(() => navigator.userAgent).catch(() => "");
  if (!userAgent) return { logout: false, status: null };
  let stateRaw: unknown;
  try {
    stateRaw = await context.storageState();
  } catch {
    return { logout: false, status: null };
  }
  const state = parseStorageState(stateRaw);
  const auth = sessionForApi(state, now());
  if ("reason" in auth) return { logout: false, status: null };
  const rules = deps.rules ?? await loadSignRules(deps.fetch ?? fetch, now());
  const headers = signedHeaders(rules, KEEP_ALIVE_PATH, auth, now(), userAgent);
  const safe: Record<string, string> = {
    accept: headers.accept,
    "app-token": headers["app-token"],
    sign: headers.sign,
    time: headers.time,
    "x-bc": headers["x-bc"],
    referer: headers.referer,
    "user-id": headers["user-id"],
  };
  const evaluate = deps.evaluate ?? defaultEvaluate;
  const result = await evaluate(page, `https://onlyfans.com${KEEP_ALIVE_PATH}`, safe);
  return { logout: result.status === 401, status: result.status };
}

async function defaultEvaluate(page: Page, url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  return page.evaluate(async (input) => {
    const response = await fetch(input.url, { method: "GET", credentials: "include", headers: input.headers });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }, { url, headers });
}

async function pageForKeepAlive(context: BrowserContext): Promise<Page | null> {
  try {
    const pages = context.pages();
    const of = pages.find((page) => {
      try {
        return new URL(page.url()).hostname.includes("onlyfans");
      } catch {
        return false;
      }
    });
    return of ?? pages[0] ?? null;
  } catch {
    return null;
  }
}

/** Cierra el supervisor y las sesiones. No borra perfiles, sesiones ni proxies. */
export async function orderlyShutdown(deps: {
  stopSupervisor?: () => Promise<void>;
  closeSessions: () => Promise<void>;
}): Promise<void> {
  try {
    await deps.stopSupervisor?.();
  } finally {
    await deps.closeSessions();
  }
}

export function attachProcessShutdown(
  deps: { stopSupervisor?: () => Promise<void>; closeSessions: () => Promise<void>; exit?: (code: number) => void },
  proc: { once: (event: string, listener: () => void) => void } = process,
  argv: string[] = process.execArgv,
): () => void {
  if (argv.includes("--test")) return () => undefined;
  const halt = (signal: string) => {
    console.info(`[fanlink:navegador] cierre ordenado señal=${signal}`);
    void orderlyShutdown(deps).finally(() => {
      (deps.exit ?? process.exit)(0);
    });
  };
  proc.once("SIGTERM", () => halt("SIGTERM"));
  proc.once("SIGINT", () => halt("SIGINT"));
  return () => undefined;
}
