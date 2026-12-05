import { statsPagesFromEnv } from "../sync/stats-capture.ts";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import type { DisplayEnv, FanlinkConfig } from "../config.ts";
import {
  decryptBytes,
  SessionCryptoError,
  writeEncryptedSession,
} from "../crypto.ts";
import {
  identityFailureReason,
  identityFromDom,
  identityFromMenu,
  identityFromStateCandidates,
  isCurrentUserResponseUrl,
  isLoginChallengeUrl,
  usersMeKeepsSession,
  usersMeVerdict,
  jsonUrlWithoutSecrets,
  judgeIdentityMatch,
  readPageSignals,
  type IdentityNotes,
  type ReadIdentity,
} from "../identity.ts";
import { messages, publicErrorMessage } from "../messages.ts";
import { liveHoldsAccount, stopLiveForAccount } from "../live/hold.ts";
import type { AccountRepository } from "../store/repository.ts";
import type { Account } from "../types.ts";
import {
  assertAccountId,
  parseCreatorId,
  SessionInvalidError,
  SessionPendingError,
} from "../types.ts";
import {
  browserChannel,
  explainLaunchError,
  type BrowserFactory,
} from "./browser-factory.ts";
import { assertLoginDisplay } from "./display.ts";
import { profileHasClearanceName } from "../live/clearance-file.ts";
import { liveLaunchMode, liveVisibility } from "../live/headless.ts";
import { chooseLiveChrome, liveChromeOrigin, rememberLiveChrome, type LiveChromeChoice } from "../live/chrome.ts";
import { hideLiveProcess, liveContextOpen, setLiveProcessHide, tuckLiveWindow } from "../live/window.ts";
import { waitForProfileLock } from "./profile-lock.ts";
import { openWorkPage } from "./work-page.ts";
import { closeIfIdle } from "../live/pages.ts";
import { createAccountNet, diskProxyLookup, PROXY_FAILED_LABEL, type AccountNet, type NetKind, type ProxyLookup } from "../net/account-net.ts";
import { ProfileOwner, type ProfileLease } from "./profile-owner.ts";
import { syncBrowserCookies } from "./cookie-sync.ts";
import { armPageFingerprint, newArmedPage } from "./page-fingerprint.ts";
import { armLoginDiagnostics, logLoginEnvironment } from "./login-diag.ts";
import { proxyPort } from "../proxy.ts";
import { nativeIdentityEnabled } from "./native-identity.ts";
import { LIVE_CHROME_FAILED_LABEL, PROXY_REQUIRED_LABEL, SUPERVISOR_STOPPED_LABEL, supervisorEnabled } from "./browser-supervisor.ts";
import { isPausedAccount, isPausedCreator, pausedFetch, resolveCreatorFetch } from "../store/creator-pause.ts";
import { preparePrivateDir } from "./private-dir.ts";
import type { SiteAdapter } from "./site.ts";
import { hasLiveCookies } from "./site.ts";
import { collectCreatorRead, type CollectedRead } from "../sync/collect.ts";
import type { TxCursor } from "../sync/parse.ts";
import { accountPause, noteAccountBlock, pauseWaitReason } from "../sync/backoff.ts";
import { accountApiYieldWaiting, type AccountApiPriority, chatPaceOf, planChatPull, rememberChatPace, withAccountApi, withAccountApiChat, withAccountApiUi } from "../sync/api-list-pace.ts";
import { fetchSignedChats, fetchSignedUsersMe, type SignedChatOptions } from "../sync/of-chat-api.ts";
import { applySignedRead, identityPatchFromRead, sessionRejectionConfirmed, signedReadsBlocked, successfulLoginPatch, SESSION_EXPIRED_LABEL, type SessionConfirmProbe } from "../sync/session-link.ts";
import { collectChats, type CollectedChats } from "../sync/collect-chats.ts";
import { writeCreatorAvatar } from "../sync/creator-avatar-cache.ts";
import { dispatchNotificationMark, fetchSignedNotifications, type CollectedNotifications, type MarkNotificationsResult } from "../sync/of-notifications-api.ts";
import { notificationMarkReadGate } from "../send/gate.ts";
import { fetchSignedOnlineFans, readOnlineSubscribers, type OnlineFan, type OnlineRead } from "../sync/online-fans.ts";
import {
  judgeStorageState,
  parseStorageState,
  shouldPersistStorageState,
  type StorageCookie,
  type StorageStateFile,
} from "./storage-state.ts";

/** Tras guardar una sesión nueva, ninguna lectura la marca caída durante este tiempo. */
export const FRESH_SESSION_GRACE_MS = 90_000;

export interface SessionFetchResult {
  status: number;
  finalUrl: string;
  body: string;
}

export interface SessionManagerOptions {
  config: FanlinkConfig;
  store: AccountRepository;
  site: SiteAdapter;
  browsers: BrowserFactory;
  displayEnv: DisplayEnv;
  now?: () => Date;
  /** Pruebas. En producción es el fetch global. */
  fetch?: typeof fetch;
  /** Pruebas. En producción espera de verdad. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Gancho de pruebas. En la app real no se usa: la persona escribe
   * usuario y contraseña en la ventana de OnlyFans.
   */
  afterLoginPageOpen?: (page: Page, accountId: string) => Promise<void> | void;
  logger?: { info(message: string): void; warn(message: string): void };
  /** Tras guardar la sesión. No debe esperar el perfil: el login ya lo soltó. */
  onSessionStored?: (accountId: string) => void;
}

const silentLogger = { info() {}, warn() {} };
const CONFIRM_BACKOFF_MS = 30_000;

export class SessionManager {
  private readonly loginTasks = new Map<string, Promise<void>>();
  private readonly openContexts = new Set<BrowserContext>();
  private readonly closeReasons = new WeakMap<BrowserContext, string>();
  /** La vista nativa no reescribe la sesión cifrada si OnlyFans pide login. */
  private readonly liveContexts = new WeakSet<BrowserContext>();
  private readonly profiles: ProfileOwner;
  private readTail: Promise<void> = Promise.resolve();
  private readonly reading = new Set<string>();
  private readonly watches = new Set<string>();
  /** Sube al empezar Reconectar y al guardarlo. Un 401 anterior no pisa el login. */
  private readonly sessionEpoch = new Map<string, number>();
  /** Un 401 sin confirmar no vuelve a pedir users/me hasta esta marca. */
  private readonly confirmNotBefore = new Map<string, number>();
  private readonly loginPages = new Map<string, Page>();
  /** Cuándo se guardó la última sesión de cada cuenta (Reconectar). */
  private readonly sessionStoredAt = new Map<string, number>();
  private readonly loginCancelled = new Set<string>();
  private closed = false;
  private started = false;
  private readonly options: SessionManagerOptions;
  private readonly proxyLookup: (accountId: string) => Promise<ProxyLookup>;
  private readonly net: AccountNet;

  constructor(options: SessionManagerOptions) {
    this.options = options;
    this.proxyLookup = diskProxyLookup(options.config.dataDir, options.config.sessionKey);
    this.net = createAccountNet({ lookup: (accountId) => this.proxyLookup(accountId) });
    this.profiles = new ProfileOwner({
      openShared: (accountId) => this.newRestoredContext(accountId),
      openExclusive: (accountId) => this.launchLoginContext(accountId),
      openVisible: (accountId) => this.newLiveContext(accountId),
      persist: (accountId, context) => this.rememberProfile(accountId, context),
      closeContext: (context, reason) => this.forgetContext(context, reason),
      hurry: (context) => this.hurrySharedRead(context),
      isStopped: () => this.closed,
    });
  }

  private get log() {
    return this.options.logger ?? silentLogger;
  }

  private get now() {
    return this.options.now ?? (() => new Date());
  }

  /** Generación actual. La lectura la copia al empezar. */
  sessionGeneration(accountId: string): number {
    return this.sessionEpoch.get(accountId) ?? 0;
  }

  /**
   * Reconectar invalida las lecturas que ya estaban en vuelo.
   * La llama el login al empezar y otra vez al guardarse.
   */
  rotateSessionEpoch(accountId: string): number {
    this.confirmNotBefore.delete(accountId);
    const next = this.sessionGeneration(accountId) + 1;
    this.sessionEpoch.set(accountId, next);
    return next;
  }

  async addAccount(label: string, creatorId?: string | null): Promise<Account> {
    const account = await this.options.store.create(label, creatorId);
    console.info(`[fanlink:sync] creator=${account.creatorId ?? "-"} estado=sin-sesion`);
    this.startLogin(account.id);
    return this.options.store.get(account.id);
  }

  /**
   * Alta o reutilización de la sesión ligada a una creadora, sin abrir
   * la ventana. El acceso lo arranca beginInteractiveLogin.
   */
  async ensureAccount(label: string, creatorId: string): Promise<Account> {
    const linked = parseCreatorId(creatorId);
    const existing = await this.options.store.findByCreator(linked);
    if (!existing) {
      const created = await this.options.store.create(label, linked);
      console.info(`[fanlink:sync] creator=${created.creatorId ?? linked} estado=sin-sesion`);
      return created;
    }
    if (existing.label !== label)
      return this.options.store.update(existing.id, { label });
    return existing;
  }

  /** Quita la cuenta del almacén en memoria y de accounts.json. Idempotente. */
  async dropAccount(accountId: string): Promise<boolean> {
    return this.options.store.delete(accountId);
  }

  /**
   * Devuelve una cuenta que se había quitado con dropAccount (si el borrado SQL falló).
   * Usa adopt del almacén espejo; si no está, no se puede recuperar por aquí.
   */
  async restoreAccount(account: Account): Promise<Account> {
    const store = this.options.store as AccountRepository & { adopt?: (item: Account) => Promise<Account> };
    if (typeof store.adopt !== "function") {
      throw new Error("No se puede devolver la cuenta al almacén.");
    }
    return store.adopt(account);
  }

  /**
   * Al arrancar, cada cuenta con storage state se comprueba en un contexto
   * nuevo. Si OnlyFans ya no acepta la sesión, el indicador pasa a
   * pendiente y se reabre la ventana.
   */
  async startup(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.recoverInterruptedLogins();
    const fresh = await this.options.store.list();
    for (const account of fresh) {
      await this.reconcileOnStartup(account.id);
    }
  }

  async listAccounts(): Promise<Account[]> {
    const accounts = await this.options.store.list();
    for (const account of accounts) {
      if (account.loginInProgress || account.status !== "active") continue;
      const verdict = await this.localVerdict(account.id);
      if (verdict === "expired") {
        await this.applyInvalidation(account.id, messages.cookiesExpired);
      } else if (verdict === "missing") {
        await this.options.store.update(account.id, {
          status: "pending_login",
          hasStorageState: false,
          sessionRejected: false,
          lastError: messages.noSession,
        });
      }
    }
    return this.options.store.list();
  }

  async getAccount(accountId: string): Promise<Account> {
    assertAccountId(accountId);
    return this.options.store.get(accountId);
  }

  async probe(accountId: string): Promise<Account> {
    try {
      await this.sessionFetch(accountId, this.options.site.probeUrl);
    } catch (error) {
      if (
        !(error instanceof SessionPendingError) &&
        !(error instanceof SessionInvalidError)
      ) {
        await this.options.store.update(accountId, {
          lastError: publicErrorMessage(error, messages.internal),
          lastCheckedAt: this.now().toISOString(),
        });
      }
    }
    return this.options.store.get(accountId);
  }

  /**
   * Comprueba la sesión guardada contra el sitio sin convertir ese resultado
   * en el estado de cookies. La identidad sale de lo que la página ya pide
   * o ya muestra, y se compara con el handle de la ficha.
   */
  async inspectConnection(accountId: string, expectedHandle = ""): Promise<Account> {
    assertAccountId(accountId);
    await this.options.store.get(accountId);
    const now = this.now().toISOString();
    const emptyIdentity = {
      identityState: "unavailable" as const,
      identityLabel: null,
      identityHandle: null,
      identityName: null,
      identityUserId: null,
      identityCheckedAt: now,
      identityReason: null,
    };
    const verdict = await this.localVerdict(accountId);
    if (verdict !== "valid") {
      return this.options.store.update(accountId, {
        connection: "rejected",
        ...emptyIdentity,
        lastCheckedAt: now,
        lastError: verdict === "missing" ? messages.noSession : messages.cookiesExpired,
      });
    }
    try {
      const outcome = await this.readProbe(accountId, expectedHandle);
      const loginRequired = outcome.connection === "login_required";
      return this.options.store.update(accountId, {
        connection: outcome.connection,
        ...(loginRequired ? { status: "expired" as const, sessionRejected: true } : {}),
        identityState: outcome.identityState,
        identityLabel: outcome.identityLabel,
        identityHandle: outcome.identityHandle,
        identityName: outcome.identityName,
        identityUserId: outcome.identityUserId,
        identityCheckedAt: now,
        identityReason: outcome.identityReason,
        lastCheckedAt: now,
        lastError: outcome.error,
      });
    } catch (error) {
      const message = publicErrorMessage(error, messages.internal);
      const inconclusive = message === messages.inconclusive;
      return this.options.store.update(accountId, {
        connection: inconclusive ? "inconclusive" : "rejected",
        ...emptyIdentity,
        lastCheckedAt: now,
        lastError: message,
      });
    }
  }

  async beginInteractiveLogin(accountId: string): Promise<Account> {
    assertAccountId(accountId);
    await this.options.store.get(accountId);
    this.startLogin(accountId);
    return this.options.store.get(accountId);
  }

  /**
   * Si el proceso se reinició con un login a medias, la ventana ya no está.
   * El indicador deja de decir que el acceso sigue en curso.
   */
  async recoverInterruptedLogins(): Promise<void> {
    const accounts = await this.options.store.list();
    for (const account of accounts) {
      if (account.loginInProgress && !this.loginTasks.has(account.id)) {
        await this.options.store.update(account.id, { loginInProgress: false });
      }
    }
  }

  whenLoginSettled(accountId: string): Promise<void> {
    return this.loginTasks.get(accountId) ?? Promise.resolve();
  }

  async withSession<T>(
    accountId: string,
    run: (context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    const borrowed = await this.borrowProfile(accountId);
    try {
      return await run(borrowed.context);
    } finally {
      await borrowed.release();
    }
  }

  /** El mismo perfil persistente, sin abrir otro Chromium. Quien llama suelta el perfil. */
  async borrowProfile(accountId: string): Promise<{ context: BrowserContext; release: () => Promise<void> }> {
    await this.assertUsable(accountId);
    return this.profiles.lease(accountId);
  }

  /**
   * Vista nativa. Espera a que las lecturas suelten el perfil, lo cierra y
   * abre ese mismo directorio. Mientras la vista vive, las lecturas no lo piden.
   */
  async borrowLiveProfile(accountId: string): Promise<{ context: BrowserContext; release: () => Promise<void> }> {
    await this.assertUsable(accountId);
    return this.profiles.leaseVisible(accountId);
  }

  /**
   * Una cuenta cada vez. No sincroniza si la identidad no coincide.
   * `includeEarnings` lo decide el servidor: un chatter no abre la página de ingresos.
   */
  readingIds(): string[] {
    return [...this.reading];
  }

  /** La cookie sigue en disco, pero OnlyFans ha pedido login. */
  /**
   * Marcar caída solo con la sesión vigente y un 401 confirmado. Una lectura
   * que vio el login (web, sesión anterior, carrera con Reconectar) no basta:
   * - en los 90 s tras guardar una sesión nueva no se marca;
   * - si la API firmada con la sesión guardada ahora la acepta, no se marca.
   */
  async markLoginRequired(accountId: string, options: { readEpoch?: number } = {}): Promise<Account> {
    const current = this.sessionGeneration(accountId);
    if (options.readEpoch != null && options.readEpoch !== current) {
      console.info(`[fanlink:sesion] cuenta=${accountId} no-marco-caida motivo=lectura-de-otra-sesion`);
      return this.options.store.get(accountId);
    }
    const storedAt = this.sessionStoredAt.get(accountId) ?? 0;
    if (this.now().getTime() - storedAt < FRESH_SESSION_GRACE_MS) {
      console.info(`[fanlink:sesion] cuenta=${accountId} no-marco-caida motivo=sesion-recien-guardada`);
      return this.options.store.get(accountId);
    }
    const hasFile = await this.localVerdict(accountId).catch(() => "missing" as const);
    if (hasFile === "valid") {
      const dead = await this.confirmSessionRejected(accountId, current).catch(() => false);
      if (!dead) {
        console.info(`[fanlink:sesion] cuenta=${accountId} no-marco-caida motivo=api-no-confirma`);
        return this.options.store.get(accountId);
      }
    }
    return this.forceLoginRequired(accountId);
  }

  private async forceLoginRequired(accountId: string): Promise<Account> {
    const now = this.now().toISOString();
    return this.options.store.update(accountId, {
      status: "expired",
      connection: "login_required",
      sessionRejected: true,
      identityState: "unavailable",
      identityLabel: null,
      identityHandle: null,
      identityName: null,
      identityUserId: null,
      identityCheckedAt: now,
      identityReason: messages.loginRequired,
      lastCheckedAt: now,
      lastError: messages.loginRequired,
    });
  }

  readCreatorData(accountId: string, includeEarnings: boolean, sinceTx?: TxCursor | null): Promise<CollectedRead> {
    if (liveHoldsAccount(accountId) || this.reading.size > 0) {
      return Promise.resolve({
        earnings: [],
        fans: [],
        transactions: [],
        reason: "sincronización en curso",
        jsonPaths: [],
        earningsCaptured: false,
        fansCaptured: false,
        alreadyRunning: true,
      });
    }
    this.reading.add(accountId);
    const job = this.readTail
      .then(() => this.readCreatorDataNow(accountId, includeEarnings, sinceTx))
      .finally(() => {
        this.reading.delete(accountId);
      });
    this.readTail = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  /** Una lectura a la vez, el mismo perfil que la sincronización. */
  runQueued<T>(accountId: string, run: (context: BrowserContext) => Promise<T>, options?: { wait?: boolean }): Promise<{ ok: true; value: T } | { ok: false; busy: true }> {
    if (liveHoldsAccount(accountId)) return Promise.resolve({ ok: false, busy: true });
    if (!options?.wait && this.reading.size > 0) return Promise.resolve({ ok: false, busy: true });
    this.reading.add(accountId);
    const job = this.readTail.then(async () => {
      const value = await this.withSession(accountId, run);
      return { ok: true as const, value };
    }).finally(() => {
      this.reading.delete(accountId);
    });
    this.readTail = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  /** true si una lectura de chats o datos de esta cuenta daría «sincronización en curso» ahora mismo. */
  readsBusy(accountId: string): boolean {
    return liveHoldsAccount(accountId) || this.reading.has(accountId);
  }

  /** De fondo por defecto (bucles, primera lectura). Solo una persona esperando, como «Sincronizar» a mano, pide "ui". */
  readCreatorChats(accountId: string, priority: AccountApiPriority = "background"): Promise<CollectedChats> {
    const busy: CollectedChats = {
      threads: [],
      messages: [],
      reason: "sincronización en curso",
      jsonPaths: [],
      alreadyRunning: true,
    };
    if (liveHoldsAccount(accountId) || this.reading.size > 0) return Promise.resolve(busy);
    this.reading.add(accountId);
    const job = this.readTail.then(() => this.readChatsNow(accountId, priority)).finally(() => {
      this.reading.delete(accountId);
    });
    this.readTail = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  readNotifications(accountId: string): Promise<CollectedNotifications> {
    return this.readNotificationsDirect(accountId);
  }

  /** Lee el centro por api2 firmada. No abre Chromium. /users/me solo aporta newTagsCount. */
  async readNotificationsDirect(accountId: string): Promise<CollectedNotifications> {
    const empty: CollectedNotifications = {
      items: [],
      counts: null,
      reason: null,
      motivo: "no se pudo leer",
      countMotivo: "no se pudo leer",
      routes: [],
      jsonPaths: [],
      captured: false,
      sessionRejected: false,
      signatureRejected: false,
      status: null,
      retryAfterMs: 0,
    };
    const epoch = this.sessionGeneration(accountId);
    try {
      const account = await this.options.store.get(accountId);
      if (account.identityState === "mismatch") {
        return { ...empty, reason: "Lecturas bloqueadas: la sesión guardada es de otra cuenta.", motivo: "no se pudo leer" };
      }
      const state = await this.readStorageState(accountId);
      const read = await fetchSignedNotifications(state, {
        fetch: this.netFetch(accountId, "avisos"),
        now: () => this.now().getTime(),
        sleep: this.options.sleep ?? ((ms) => delay(ms)),
        minGapMs: 300,
        accountId,
      });
      if (read.sessionRejected) {
        await this.recordSignedRead(accountId, 401, read.reason ?? messages.loginRequired, epoch).catch(() => undefined);
      }
      if (read.signatureRejected) {
        await this.noteSignatureRejected(accountId).catch(() => undefined);
      }
      // El username de users/me, que esta lectura ya pidió. Rellena el @ de una sesión que aún no lo tenía.
      const identityPatch = this.sessionGeneration(accountId) === epoch ? identityPatchFromRead(account, read.identity, this.now().toISOString()) : null;
      if (identityPatch) await this.options.store.update(accountId, identityPatch).catch(() => undefined);
      if (read.avatarUrl) {
        await writeCreatorAvatar(this.options.config.dataDir, accountId, read.avatarUrl, this.now().getTime()).catch(() => undefined);
      }
      return read;
    } catch (error) {
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      const motivo = "no se pudo leer";
      const reason = missing ? "sin sesión guardada" : publicErrorMessage(error, "no se pudo leer la sesión");
      return { ...empty, reason, motivo };
    }
  }

  /** Marca en OnlyFans dentro del lector de la cuenta y relee el contador. */
  async markNotificationsOnOnlyfans(accountId: string, scope: { all: boolean; types: string[] }): Promise<MarkNotificationsResult> {
    const quiet: MarkNotificationsResult = {
      wrote: false,
      motivo: "marcado apagado",
      counts: null,
      routes: [{ route: "marcar", status: null, motivo: "marcado apagado", count: 0 }],
      retryAfterMs: 0,
      sessionRejected: false,
      signatureRejected: false,
    };
    const account = await this.options.store.get(accountId);
    if (account.identityState === "mismatch") {
      return { ...quiet, motivo: "no se pudo leer", routes: [{ route: "marcar", status: null, motivo: "no se pudo leer", count: 0 }] };
    }
    const gate = notificationMarkReadGate(process.env.FANLINK_NOTIF_MARK_READ, process.env.FANLINK_SEND_ALLOW_ACCOUNTS, {
      creatorId: account.creatorId,
      accountId: account.id,
      handle: account.identityHandle,
      userId: account.identityUserId,
      label: account.label,
    });
    if (!gate.allowed) return quiet;
    return withAccountApiUi(accountId, async () => {
      const state = await this.readStorageState(accountId);
      return dispatchNotificationMark({
        flag: process.env.FANLINK_NOTIF_MARK_READ,
        allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
        account: {
          creatorId: account.creatorId,
          accountId: account.id,
          handle: account.identityHandle,
          userId: account.identityUserId,
          label: account.label,
        },
        state,
        deps: {
          fetch: this.netFetch(accountId, "avisos"),
          now: () => this.now().getTime(),
          sleep: this.options.sleep ?? ((ms) => delay(ms)),
          minGapMs: 300,
          accountId,
        },
        scope,
      });
    });
  }

  /**
   * Mantiene el perfil abierto para escuchar. No entra en la cola de lecturas:
   * si lo hiciera, la bóveda esperaría mientras el chat sigue abierto.
   * Comparte el único contexto de la cuenta; no lanza otro Chromium.
   */
  holdWatch(accountId: string, run: (context: BrowserContext) => Promise<void>): Promise<boolean> {
    if (liveHoldsAccount(accountId)) return Promise.resolve(false);
    return this.readTail.then(async () => {
      if (this.reading.size > 0) return false;
      this.reading.add(accountId);
      this.watches.add(accountId);
      try {
        await this.withSession(accountId, run);
        return true;
      } finally {
        this.watches.delete(accountId);
        this.reading.delete(accountId);
      }
    });
  }

  /**
   * Fans en línea. No espera a Conectar ni abre la página de la escucha.
   * A los 25 s aborta la página nueva, suelta el perfil y devuelve un motivo.
   * `budgetMs`, `read` y `fetch` son para la prueba: en la app el tope es 25 s.
   */
  async readOnlineFans(
    accountId: string,
    options?: { budgetMs?: number; read?: (page: Page, signal: AbortSignal) => Promise<OnlineRead>; fetch?: typeof fetch },
  ): Promise<OnlineRead> {
    assertAccountId(accountId);
    const epoch = this.sessionGeneration(accountId);
    const stored = await this.options.store.get(accountId);
    if (signedReadsBlocked(stored)) {
      return { fans: [], reason: SESSION_EXPIRED_LABEL, status: 401, sessionRejected: true };
    }
    if (this.loginTasks.has(accountId)) {
      return { fans: [], reason: "Esperando a que termine Conectar.", status: null };
    }
    if (this.watches.has(accountId)) {
      return { fans: [], reason: "Ocupado.", status: null };
    }
    if (this.options.site.id === "onlyfans" && !options?.read) {
      try {
        const signed = await withAccountApiUi(accountId, async () => fetchSignedOnlineFans(await this.readStorageState(accountId), {
          fetch: options?.fetch ?? this.netFetch(accountId, "api2-lectura"),
          now: () => this.now().getTime(),
        }));
        if (signed.status === 429 || (signed.retryAfterMs ?? 0) > 0) {
          noteAccountBlock(accountId, "429");
          return { ...signed, fans: [], reason: signed.reason ?? "OnlyFans respondió 429", fallback: false };
        }
        if (signed.status === 401) {
          const marked = await this.noteRouteRejection(accountId, signed.reason, epoch);
          return { ...signed, fans: [], reason: SESSION_EXPIRED_LABEL, sessionRejected: marked, fallback: false };
        }
        if (signed.fallback === false || signed.reason !== "No se pudo leer.") return signed;
      } catch {
        // Sin JSON firmado se prueba la página.
      }
    }
    const budgetMs = options?.budgetMs ?? 25_000;
    const readPage = options?.read ?? ((page: Page, signal: AbortSignal) => readOnlineSubscribers(page, signal));
    const controller = new AbortController();
    const job = this.runQueued(accountId, async (context) => {
      if (controller.signal.aborted) return { fans: [] as OnlineFan[], reason: "No se pudo leer.", status: null };
      const page = await newArmedPage(context);
      const closePage = () => {
        void page.close().catch(() => undefined);
      };
      controller.signal.addEventListener("abort", closePage, { once: true });
      try {
        return await readPage(page, controller.signal);
      } finally {
        controller.signal.removeEventListener("abort", closePage);
        await page.close().catch(() => undefined);
      }
    });
    const settled = job.then(
      (ran) => {
        if (!ran.ok) return { fans: [] as OnlineFan[], reason: "Ocupado.", status: null };
        return ran.value;
      },
      (error: unknown) => {
        if (error instanceof SessionPendingError) {
          return { fans: [] as OnlineFan[], reason: "Esperando a que termine Conectar.", status: null };
        }
        return { fans: [] as OnlineFan[], reason: "No se pudo leer.", status: null };
      },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timed = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), budgetMs);
    });
    try {
      const outcome = await Promise.race([
        settled.then((value) => ({ kind: "done" as const, value })),
        timed.then(() => ({ kind: "timeout" as const })),
      ]);
      if (outcome.kind === "timeout") {
        controller.abort();
        await settled;
        return { fans: [], reason: "No se pudo leer.", status: null };
      }
      return outcome.value;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Lee la lista de chats por HTTP con la sesión guardada. No abre Chromium. */
  async readChatsDirect(accountId: string, openThreadKeys: readonly string[] = [], pull?: SignedChatOptions, creatorId?: string | null): Promise<CollectedChats> {
    const empty: CollectedChats = { threads: [], messages: [], reason: null, jsonPaths: ["api2/v2/chats"] };
    const epoch = this.sessionGeneration(accountId);
    try {
      const state = await this.readStorageState(accountId);
      const read = await fetchSignedChats(state, {
        fetch: this.netFetch(accountId, "api2-lectura"),
        now: () => this.now().getTime(),
        sleep: this.options.sleep ?? ((ms) => delay(ms)),
        minGapMs: 300,
        accountId,
        creatorId,
        shouldYield: () => accountApiYieldWaiting(accountId),
      }, { openThreadKeys, ...pull });
      if (read.sessionRejected) {
        await this.recordSignedRead(accountId, 401, read.reason, epoch).catch(() => undefined);
      } else if (read.accepted) {
        await this.recordSignedRead(accountId, 200, null, epoch).catch(() => undefined);
      }
      if (read.signatureRejected || read.retryAfterMs > 0) {
        noteAccountBlock(accountId, read.signatureRejected ? "400" : "429");
      }
      if (read.signatureRejected) {
        await this.noteSignatureRejected(accountId).catch(() => undefined);
      } else if (!read.sessionRejected && (read.threads.length > 0 || read.messages.length > 0)) {
        await this.clearSignatureError(accountId).catch(() => undefined);
      }
      return {
        ...empty,
        threads: read.threads,
        messages: read.messages,
        reason: read.reason,
        sessionRejected: read.sessionRejected,
        signatureRejected: read.signatureRejected,
        retryAfterMs: read.retryAfterMs,
        rotatedCookies: read.rotatedCookies,
        ...(read.yielded ? { yielded: true } : {}),
        list: pull?.list ?? "full",
      };
    } catch (error) {
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      const reason = missing ? "sin sesión guardada" : publicErrorMessage(error, "no se pudo leer la sesión");
      return { ...empty, reason };
    }
  }

  /**
   * Un 401 de la API firmada. Expirada, o Pendiente de login si la ventana
   * ya está abierta. No llama a Chromium.
   */
  private async clearSignatureError(accountId: string): Promise<void> {
    const account = await this.options.store.get(accountId);
    if (account.lastError !== "OnlyFans rechazó la firma") return;
    await this.options.store.update(accountId, { lastError: null });
  }

  private async noteSignatureRejected(accountId: string): Promise<void> {
    await this.options.store.update(accountId, {
      lastError: "OnlyFans rechazó la firma",
      lastCheckedAt: this.now().toISOString(),
    });
  }

  async noteApiSessionRejected(accountId: string, readEpoch?: number): Promise<void> {
    await this.markApiSessionRejected(accountId, "OnlyFans ha rechazado la sesión (401). Pulsa Reconectar.", readEpoch);
  }

  /** 401 de mark-as-read o de la lista de avisos. Usa la generación copiada al empezar. */
  private async markApiSessionRejected(accountId: string, reason: string, readEpoch?: number): Promise<void> {
    await this.recordSignedRead(accountId, 401, reason, readEpoch ?? this.sessionGeneration(accountId));
  }

  /**
   * Un 200 deja la conexión en Aceptada. No borra `sessionRejected`.
   * Un 401 lo marca si aún no lo estaba. No abre Chromium.
   */
  async recordSignedRead(accountId: string, httpStatus: number, reason?: string | null, readEpoch?: number): Promise<Account> {
    const account = await this.options.store.get(accountId);
    if (httpStatus === 401 && this.now().getTime() - (this.sessionStoredAt.get(accountId) ?? 0) < FRESH_SESSION_GRACE_MS) {
      console.info(`[fanlink:sesion] cuenta=${accountId} no-marco-caida motivo=sesion-recien-guardada ruta=firmada`);
      return account;
    }
    const patch = applySignedRead(account, httpStatus, {
      loginAlreadyOpen: this.loginTasks.has(accountId),
      reason,
      readEpoch,
      currentEpoch: this.sessionGeneration(accountId),
    });
    if (!patch) return account;
    return this.options.store.update(accountId, {
      ...patch,
      lastCheckedAt: this.now().toISOString(),
    });
  }

  /**
   * Un 401 de otra ruta no marca la sesión. La confirma la lista (401) o
   * users/me de invitado. Si Reconectar cambió la generación, no se aplica.
   */
  async noteRouteRejection(accountId: string, reason: string | null, readEpoch?: number): Promise<boolean> {
    const epoch = readEpoch ?? this.sessionGeneration(accountId);
    if (this.sessionGeneration(accountId) !== epoch) return false;
    const now = this.now().getTime();
    if ((this.confirmNotBefore.get(accountId) ?? 0) > now) return false;
    const dead = await this.confirmSessionRejected(accountId, epoch);
    if (!dead) {
      this.confirmNotBefore.set(accountId, now + CONFIRM_BACKOFF_MS);
      return false;
    }
    this.confirmNotBefore.delete(accountId);
    const updated = await this.recordSignedRead(accountId, 401, reason, epoch);
    return updated.sessionRejected === true;
  }

  /**
   * Supervisor: una señal de la web (401 en la pestaña, página de login) no
   * basta para dar la cuenta por caída. Se confirma con la API firmada y la
   * sesión cifrada, la misma ruta que las lecturas que daban 200.
   */
  async confirmLoginRequired(accountId: string): Promise<boolean> {
    return this.confirmSessionRejected(accountId, this.sessionGeneration(accountId));
  }

  /**
   * Una cuenta marcada caída por una señal de la web vuelve a activa si la API
   * firmada acepta la sesión guardada. Con 401 o invitado sigue caída.
   */
  async reviveIfApiAccepts(accountId: string): Promise<"revivida" | "caida" | "sin-dato"> {
    let state;
    try {
      state = await this.readStorageState(accountId);
    } catch {
      return "sin-dato";
    }
    const me = await fetchSignedUsersMe(state, { fetch: this.netFetch(accountId, "api2-lectura"), now: () => this.now().getTime() }).catch(() => ({ status: null, guest: false }));
    if (me.status === 200 && !me.guest) {
      await this.options.store.update(accountId, { ...successfulLoginPatch(), lastCheckedAt: this.now().toISOString() });
      return "revivida";
    }
    if (me.status === 401 || me.guest) return "caida";
    return "sin-dato";
  }

  private async confirmSessionRejected(accountId: string, epoch: number): Promise<boolean> {
    if (this.sessionGeneration(accountId) !== epoch) return false;
    let state;
    try {
      state = await this.readStorageState(accountId);
    } catch {
      return false;
    }
    const deps = { fetch: this.netFetch(accountId, "api2-lectura"), now: () => this.now().getTime() };
    const probes: SessionConfirmProbe[] = [];
    const usersMe = await fetchSignedUsersMe(state, deps);
    probes.push({ route: "users-me", status: usersMe.status ?? 0, guest: usersMe.guest });
    if (sessionRejectionConfirmed(probes)) return this.sessionGeneration(accountId) === epoch;
    if (usersMe.status === 200 && !usersMe.guest) return false;
    const chats = await fetchSignedChats(state, {
      ...deps,
      sleep: async () => undefined,
      minGapMs: 0,
      accountId,
    }, { list: "head", messages: "none", listCap: 1 });
    probes.push({ route: "chats", status: chats.sessionRejected ? 401 : chats.accepted ? 200 : chats.retryAfterMs ? 429 : 0 });
    if (this.sessionGeneration(accountId) !== epoch) return false;
    return sessionRejectionConfirmed(probes);
  }

  /**
   * La misma cola que la bandeja y el bucle de lista: un lector, el ritmo
   * y la pausa del 400. No abre Chromium.
   */
  readPacedChats(accountId: string, part: "all" | "list", openThreadKeys: string[] = [], priority: AccountApiPriority = "background"): Promise<CollectedChats> {
    return this.readThroughPace(accountId, part, openThreadKeys, false, priority);
  }

  private readChatsNow(accountId: string, priority: AccountApiPriority): Promise<CollectedChats> {
    return this.readThroughPace(accountId, "all", [], true, priority);
  }

  private readThroughPace(accountId: string, part: "all" | "list", openThreadKeys: string[], openBrowser: boolean, priority: AccountApiPriority): Promise<CollectedChats> {
    const empty: CollectedChats = { threads: [], messages: [], reason: null, jsonPaths: [] };
    const queue = priority === "chat" ? withAccountApiChat : priority === "ui" ? withAccountApiUi : withAccountApi;
    return queue(accountId, async () => {
      const account = await this.options.store.get(accountId);
      if (account.identityState === "mismatch") {
        return { ...empty, reason: "Lecturas bloqueadas: la sesión guardada es de otra cuenta." };
      }
      const pause = accountPause(accountId);
      if (pause) {
        const waited = pauseWaitReason(pause, this.now().getTime());
        return { ...empty, reason: waited.reason, signatureRejected: waited.signatureRejected };
      }
      const now = this.now().getTime();
      const planned = planChatPull(chatPaceOf(accountId), now, part);
      // La bandeja y el bucle esperan el ritmo. Una sincronización pedida a mano
      // lee al menos la primera página, para no tragarse un mensaje recién llegado.
      const plan = openBrowser && !planned.open && planned.list === "none"
        ? { open: false, list: "head" as const, next: { ...planned.next, headAt: now } }
        : planned;
      const keys = plan.open ? openThreadKeys : [];
      if (plan.list === "none" && keys.length === 0) {
        return { ...empty, reason: "la lista firmada espera el ritmo" };
      }
      const paceBefore = chatPaceOf(accountId) ?? { openAt: 0, headAt: 0, fullAt: 0 };
      rememberChatPace(accountId, plan.next);
      const startedAt = new Date(now).toISOString();
      try {
        const direct = await this.readChatsDirect(accountId, keys, {
          list: plan.list,
          messages: keys.length > 0 ? "open" : "none",
          messagePageCap: 1,
        }, account.creatorId);
        // Soltó el turno a un envío: lo que no leyó no cuenta como hecho, el ritmo vuelve al anterior para repetirlo en el siguiente ciclo.
        if (direct.yielded) rememberChatPace(accountId, paceBefore);
        const answered = direct.reason == null || direct.threads.length > 0 || direct.messages.length > 0;
        if (!openBrowser || direct.sessionRejected || answered || keepsBrowserClosed(direct.reason)) return { ...direct, startedAt };
        const fallback = await this.withSession(accountId, (context) =>
          collectChats(context, this.options.site, {
            paceMs: this.options.config.syncPaceMs,
            waitMs: this.options.config.identityWaitMs,
          }),
        );
        return { ...fallback, startedAt };
      } catch (error) {
        return { ...empty, reason: publicErrorMessage(error, "no se pudo abrir la sesión") };
      }
    });
  }

  private async readCreatorDataNow(accountId: string, includeEarnings: boolean, sinceTx?: TxCursor | null): Promise<CollectedRead> {
    const empty: CollectedRead = {
      earnings: [],
      fans: [],
      transactions: [],
      reason: null,
      jsonPaths: [],
      earningsCaptured: false,
      fansCaptured: false,
    };
    const account = await this.options.store.get(accountId);
    if (account.identityState === "mismatch") {
      return { ...empty, reason: "Lecturas bloqueadas: la sesión guardada es de otra cuenta." };
    }
    try {
      return await this.withSession(accountId, (context) =>
        collectCreatorRead(context, this.options.site, {
          paceMs: this.options.config.syncPaceMs,
          waitMs: this.options.config.identityWaitMs,
          includeEarnings,
          now: this.now(),
          sinceTx,
          statsPages: statsPagesFromEnv(process.env.FANLINK_OF_STATS_PAGES),
        }),
      );
    } catch (error) {
      return { ...empty, reason: publicErrorMessage(error, "no se pudo abrir la sesión") };
    }
  }

  async sessionFetch(
    accountId: string,
    url: string,
  ): Promise<SessionFetchResult> {
    this.options.site.assertRequestUrl(url);
    try {
      const result = await this.withSession(accountId, async (context) => {
        const page = await openWorkPage(context);
        try {
        const response = await page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: this.options.config.probeTimeoutMs,
        });
        const finalUrl = page.url();
        if (this.options.site.isInconclusiveUrl?.(finalUrl)) {
          throw new Error(messages.inconclusive);
        }
        const cookies = mapCookies(await context.cookies());
        const status = response?.status() ?? 0;
        const loginFormVisible = await this.loginFormVisible(page);
        if (
          !this.sessionLooksAlive(
            url,
            status,
            finalUrl,
            cookies,
            loginFormVisible,
          )
        ) {
          throw new SessionInvalidError(messages.sessionInvalid);
        }
        const body = (await page.content()).slice(0, 200_000);
        return { status, finalUrl, body };
        } finally {
          await closeIfIdle(page);
        }
      });
      await this.options.store.update(accountId, {
        status: "active",
        sessionRejected: false,
        hasStorageState: true,
        lastError: null,
        lastCheckedAt: this.now().toISOString(),
      });
      return result;
    } catch (error) {
      if (error instanceof SessionInvalidError) {
        await this.applyInvalidation(accountId, error.message);
      }
      throw error;
    }
  }

  /**
   * fetch de la cuenta para hablar con OnlyFans (api2, CDN, bóveda, avisos): sale por el
   * mismo proxy que su Chrome. Si el proxy falla devuelve error; nunca usa la IP del servidor.
   */
  netFetch(accountId: string, kind: NetKind): typeof fetch {
    if (isPausedAccount(accountId)) return pausedFetch();
    if (this.options.fetch) return this.options.fetch;
    return this.net.fetchFor(accountId, kind);
  }

  /** Igual que `netFetch`, buscando la cuenta por creadora. Con el supervisor, sin cuenta no sale directa. */
  async netFetchForCreator(creatorId: string, kind: NetKind): Promise<typeof fetch> {
    const account = (await this.listAccounts()).find((item) => item.creatorId === creatorId);
    const paused = isPausedCreator(creatorId) || Boolean(account && isPausedAccount(account.id));
    if (paused) return pausedFetch();
    return resolveCreatorFetch({
      account,
      supervisor: supervisorEnabled(),
      paused: false,
      fetchFor: (accountId) => (this.options.fetch ? this.options.fetch : this.net.fetchFor(accountId, kind)),
      directFor: () => (this.options.fetch ? this.options.fetch : this.net.directFor("sin-cuenta", kind)),
    });
  }

  /** El supervisor pide dentro de Chrome: sale por el proxy del navegador. Solo se registra. */
  async noteBrowserRoute(accountId: string, kind: NetKind): Promise<void> {
    const found = await this.proxyLookup(accountId).catch(() => ({ kind: "broken" }) as const);
    this.net.noteRoute(accountId, kind, found.kind === "none" ? "directa" : "proxy");
  }

  /** Un fichero de proxy ilegible cuenta como proxy: así nunca se trata la cuenta como directa. */
  async hasAccountProxy(accountId: string): Promise<boolean> {
    return (await this.proxyLookup(accountId)).kind !== "none";
  }

  async markProxyMissing(accountId: string): Promise<void> {
    await this.options.store.update(accountId, { lastError: PROXY_REQUIRED_LABEL });
  }

  async clearProxyMissing(accountId: string): Promise<void> {
    const account = await this.options.store.get(accountId);
    if (!account || account.lastError !== PROXY_REQUIRED_LABEL) return;
    await this.options.store.update(accountId, { lastError: null });
  }

  /** El supervisor agotó los reintentos: queda en el estado de la cuenta (panel) hasta reconectar. */
  async markSupervisorStopped(accountId: string): Promise<void> {
    await this.options.store.update(accountId, { lastError: SUPERVISOR_STOPPED_LABEL });
  }

  async clearSupervisorStopped(accountId: string): Promise<void> {
    const account = await this.options.store.get(accountId);
    if (!account || account.lastError !== SUPERVISOR_STOPPED_LABEL) return;
    await this.options.store.update(accountId, { lastError: null });
  }

  async leaseAlwaysOn(accountId: string): Promise<ProfileLease> {
    return this.profiles.leaseAlwaysOn(accountId);
  }

  setYieldHandler(handler: ((accountId: string) => void | Promise<void>) | null): void {
    this.profiles.setYieldHandler(handler);
  }

  /** Cierra los Chromium abiertos. No borra perfiles, sesiones cifradas ni proxies. */
  async close(): Promise<void> {
    this.closed = true;
    this.profiles.stop();
    await this.profiles.closeAll();
    const contexts = [...this.openContexts];
    this.openContexts.clear();
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await Promise.allSettled([...this.loginTasks.values()]);
    await this.net.close().catch(() => undefined);
  }

  private async reconcileOnStartup(accountId: string): Promise<void> {
    const verdict = await this.localVerdict(accountId);
    if (verdict === "missing") {
      await this.options.store.update(accountId, {
        status: "pending_login",
        hasStorageState: false,
        loginInProgress: false,
      });
      return;
    }
    if (verdict === "expired") {
      await this.applyInvalidation(accountId, messages.cookiesExpired);
      return;
    }
    try {
      await this.sessionFetch(accountId, this.options.site.probeUrl);
    } catch (error) {
      if (
        error instanceof SessionPendingError ||
        error instanceof SessionInvalidError
      )
        return;
      await this.options.store.update(accountId, {
        lastError: publicErrorMessage(error, messages.internal),
        lastCheckedAt: this.now().toISOString(),
      });
    }
  }

  private async assertUsable(accountId: string): Promise<void> {
    assertAccountId(accountId);
    const account = await this.options.store.get(accountId);
    if (account.loginInProgress || this.loginTasks.has(accountId)) {
      throw new SessionPendingError(messages.loginInProgress);
    }
    const verdict = await this.localVerdict(accountId);
    if (verdict === "missing") {
      await this.options.store.update(accountId, {
        status: "pending_login",
        hasStorageState: false,
        lastError: messages.noSession,
      });
      if (this.options.config.openLoginOnInvalidate) this.startLogin(accountId);
      throw new SessionPendingError(messages.noSession);
    }
    if (verdict === "expired") {
      await this.applyInvalidation(accountId, messages.cookiesExpired);
      throw new SessionPendingError(messages.cookiesExpired);
    }
  }

  private async applyInvalidation(
    accountId: string,
    reason: string,
  ): Promise<void> {
    const loginAlreadyOpen = this.loginTasks.has(accountId);
    const reopen =
      this.options.config.openLoginOnInvalidate || loginAlreadyOpen;
    await this.options.store.update(accountId, {
      status: reopen ? "pending_login" : "expired",
      sessionRejected: true,
      loginInProgress: loginAlreadyOpen,
      lastError: reason,
      lastCheckedAt: this.now().toISOString(),
    });
    this.log.warn(`session invalidated account=${accountId}`);
    if (this.options.config.openLoginOnInvalidate) {
      this.startLogin(accountId);
    }
  }

  /** Pestaña de login de Reconectar, para la vista embebida en la ficha Conectar del CRM. */
  loginPageFor(accountId: string): Page | null {
    const page = this.loginPages.get(accountId) ?? null;
    return page && !page.isClosed() ? page : null;
  }

  loginRunning(accountId: string): boolean {
    return this.loginTasks.has(accountId);
  }

  /** Cancelar en la ficha: cierra solo el Chrome del login; no toca sesiones guardadas. */
  async cancelLogin(accountId: string): Promise<boolean> {
    const page = this.loginPages.get(accountId);
    if (!page) return false;
    this.loginCancelled.add(accountId);
    await page.context().close().catch(() => undefined);
    return true;
  }

  private startLogin(accountId: string): Promise<void> {
    const existing = this.loginTasks.get(accountId);
    if (existing) return existing;
    const task = this.runLogin(accountId).finally(() => {
      this.loginTasks.delete(accountId);
    });
    this.loginTasks.set(accountId, task);
    return task;
  }

  private async runLogin(accountId: string): Promise<void> {
    let leased: { context: BrowserContext; release: () => Promise<void> } | null = null;
    let stored = false;
    this.rotateSessionEpoch(accountId);
    try {
      if (this.closed) return;
      // room.ts registra el cierre de la sala. Así Conectar no importa el ciclo al cargar.
      await import("../live/room.ts");
      await stopLiveForAccount(accountId);
      if (this.closed) return;
      await this.options.store.update(accountId, {
        status: "pending_login",
        loginInProgress: true,
      });
      const sessionKey = this.options.config.sessionKey;
      if (!sessionKey) throw new Error(messages.missingKey);
      assertLoginDisplay(
        this.options.config.headlessLogin,
        this.options.displayEnv,
      );
      leased = await this.profiles.login(accountId);
      const context = leased.context;
      if (this.closed) {
        await this.options.store.update(accountId, { loginInProgress: false });
        return;
      }
      const page = context.pages()[0] ?? (await newArmedPage(context));
      this.loginPages.set(accountId, page);
      armLoginDiagnostics(context, accountId, console.info, () => this.loginPageFor(accountId));
      let sawLoggedInUser = false;
      let loginIdentity: ReadIdentity | null = null;
      const loginPending: Promise<void>[] = [];
      context.on("response", (response) => {
        loginPending.push(
          (async () => {
            if (!isCurrentUserResponseUrl(response.url())) return;
            try {
              const verdict = usersMeVerdict(JSON.parse(await response.text()) as unknown);
              sawLoggedInUser = usersMeKeepsSession(verdict);
              if (verdict.kind === "logged_in") loginIdentity = verdict.identity;
            } catch {
              // Una respuesta que no es el usuario actual no decide el login.
            }
          })(),
        );
      });
      await page.goto(this.options.site.loginUrl, {
        waitUntil: "domcontentloaded",
        timeout: this.options.config.probeTimeoutMs,
      });
      this.log.info(`login window opened account=${accountId}`);
      const assigned = await this.accountProxy(accountId).catch(() => null);
      await logLoginEnvironment(page, accountId, proxyPort(assigned));
      if (this.options.afterLoginPageOpen) {
        await this.options.afterLoginPageOpen(page, accountId);
      }
      const dashboard = await this.waitForDashboard(context, () => sawLoggedInUser, loginPending);
      await dashboard
        .waitForLoadState("load", { timeout: 15_000 })
        .catch(() => undefined);
      await drain(loginPending);
      const storagePath = this.storagePath(accountId);
      await preparePrivateDir(path.dirname(storagePath));
      const exportedState = parseStorageState(await context.storageState());
      await writeEncryptedSession(storagePath, exportedState, sessionKey);
      this.rotateSessionEpoch(accountId);
      await this.options.store.update(accountId, {
        ...successfulLoginPatch(),
        // El @ real de OnlyFans (users/me de este login). Sin él, el CRM no pone ninguno.
        ...(identityPatchFromRead({ identityHandle: null, identityUserId: null }, loginIdentity, this.now().toISOString(), true) ?? {}),
        lastCheckedAt: this.now().toISOString(),
      });
      stored = true;
      this.sessionStoredAt.set(accountId, this.now().getTime());
      this.confirmNotBefore.delete(accountId);
      const saved = await this.options.store.get(accountId);
      console.info(`[fanlink:sync] creator=${saved.creatorId ?? "-"} estado=sesion-guardada`);
      this.log.info(`session stored account=${accountId}`);
    } catch (error) {
      const explained = explainLaunchError(error);
      const account = await this.options.store.get(accountId).catch(() => null);
      const verdict = await this.localVerdict(accountId).catch(
        () => "missing" as const,
      );
      const rejected =
        Boolean(account?.sessionRejected) || verdict === "expired";
      const cancelled = this.loginCancelled.has(accountId);
      await this.options.store.update(accountId, {
        status: rejected ? "expired" : "pending_login",
        loginInProgress: false,
        lastError: cancelled ? null : publicErrorMessage(explained, messages.loginClosed),
      });
      this.log.warn(`login ${cancelled ? "cancelled" : "failed"} account=${accountId}`);
    } finally {
      this.loginPages.delete(accountId);
      this.loginCancelled.delete(accountId);
      await leased?.release().catch(() => undefined);
      if (stored) this.options.onSessionStored?.(accountId);
    }
  }

  private async waitForDashboard(
    context: BrowserContext,
    loggedIn: () => boolean,
    pending: Promise<void>[],
  ): Promise<Page> {
    const deadline = Date.now() + this.options.config.loginTimeoutMs;
    while (Date.now() < deadline) {
      if (this.closed) throw new Error(messages.loginCancelled);
      let pages: Page[];
      try {
        pages = context.pages();
      } catch {
        throw new Error(messages.loginClosed);
      }
      const openPages = pages.filter((page) => !page.isClosed());
      if (openPages.length === 0) throw new Error(messages.loginClosed);
      for (const page of openPages) {
        try {
          if (await this.pageHasSession(page, loggedIn, pending)) return page;
        } catch {
          // La página puede estar navegando. Se reintenta.
        }
      }
      await delay(250);
    }
    throw new Error(messages.loginTimeout);
  }

  private async pageHasSession(
    page: Page,
    loggedIn: () => boolean,
    pending: Promise<void>[],
  ): Promise<boolean> {
    await drain(pending);
    const cookies = mapCookies(await page.context().cookies());
    if (
      !this.options.site.isAuthenticated(
        page.url(),
        cookies,
        this.now().getTime(),
      )
    )
      return false;
    if (await this.loginFormVisible(page)) return false;
    if (this.options.site.id === "onlyfans" && !loggedIn()) return false;
    return true;
  }

  private async loginFormVisible(page: Page): Promise<boolean> {
    const selector = this.options.site.loggedOutSelector;
    if (!selector) return false;
    return (await page.locator(`${selector}:visible`).count()) > 0;
  }

  private sessionLooksAlive(
    requestedUrl: string,
    status: number,
    finalUrl: string,
    cookies: StorageCookie[],
    loginFormVisible: boolean,
  ): boolean {
    if (status === 401) return false;
    if (
      !this.options.site.isLoginUrl(requestedUrl) &&
      this.options.site.isLoginUrl(finalUrl)
    )
      return false;
    if (requestedUrl === this.options.site.probeUrl && loginFormVisible)
      return false;
    if (requestedUrl === this.options.site.probeUrl) {
      return this.options.site.isAuthenticated(
        finalUrl,
        cookies,
        this.now().getTime(),
      );
    }
    return hasLiveCookies(this.options.site, cookies, this.now().getTime());
  }

  private async readProbe(
    accountId: string,
    expectedHandle: string,
  ): Promise<{
    connection: "live" | "rejected" | "inconclusive" | "login_required";
    identityState: "unavailable" | "verified" | "mismatch";
    identityLabel: string | null;
    identityHandle: string | null;
    identityName: string | null;
    identityUserId: string | null;
    identityReason: string | null;
    error: string | null;
  }> {
    const leased = await this.profiles.lease(accountId);
    const context = leased.context;
    const notes: IdentityNotes & { identities: ReadIdentity[] } = {
      identities: [],
      jsonPaths: [],
      sawUsersMe: false,
      usersMeUnreadable: false,
      usersMeMissingUsername: false,
      redirectedToLogin: false,
      guest: false,
      sawLoginChallenge: false,
    };
    const pending: Promise<void>[] = [];
    const onResponse = (response: { url(): string; headers(): Record<string, string>; text(): Promise<string> }) => {
      pending.push(this.observeResponse(response, notes));
    };
    context.on("response", onResponse);
    const blank = {
      identityState: "unavailable" as const,
      identityLabel: null,
      identityHandle: null,
      identityName: null,
      identityUserId: null,
      identityReason: null as string | null,
    };
    let page: Page | undefined;
    try {
      page = await openWorkPage(context);
      const first = await this.watchNavigation(page, this.options.site.probeUrl, notes, pending);
      if (this.options.site.isInconclusiveUrl?.(first.finalUrl)) {
        return { connection: "inconclusive", ...blank, identityReason: "no concluyente", error: messages.inconclusive };
      }
      const cookies = mapCookies(await context.cookies());
      const loginFormVisible = await this.loginFormVisible(page);
      if (loginFormVisible || this.options.site.isLoginUrl(first.finalUrl)) notes.redirectedToLogin = true;
      if (this.sessionNeedsLogin(notes, loginFormVisible)) {
        this.logLoginRequired(notes);
        return {
          connection: "login_required",
          ...blank,
          identityReason: messages.loginRequired,
          error: messages.loginRequired,
        };
      }
      const alive = this.sessionLooksAlive(
        this.options.site.probeUrl,
        first.status,
        first.finalUrl,
        cookies,
        loginFormVisible,
      );
      if (!alive) {
        const identityReason = identityFailureReason(notes);
        console.info(`[fanlink:identidad] ${identityReason}`);
        return { connection: "rejected", ...blank, identityReason, error: messages.sessionInvalid };
      }
      let read: ReadIdentity | null = notes.identities[0] ?? null;
      if (!read?.username) read = await this.identitySignals(page);
      const profileUrl = this.options.site.profileUrl;
      if (!read?.username && profileUrl && profileUrl !== this.options.site.probeUrl) {
        try {
          await this.watchNavigation(page, profileUrl, notes, pending);
          if (this.options.site.isLoginUrl(page.url())) notes.redirectedToLogin = true;
          read = notes.identities[0] ?? (await this.identitySignals(page));
        } catch {
          // La home ya demostró la conexión. El perfil es solo un intento más.
        }
      }
      const identityState = judgeIdentityMatch(expectedHandle, read?.username ?? null);
      const identityReason = identityState === "unavailable" ? identityFailureReason(notes) : null;
      if (identityReason) console.info(`[fanlink:identidad] ${identityReason}`);
      return {
        connection: "live",
        identityState,
        identityHandle: read?.username ?? null,
        identityName: read?.name ?? null,
        identityUserId: read?.userId ?? null,
        identityLabel: read?.username ?? read?.name ?? null,
        identityReason,
        error: null,
      };
    } finally {
      context.off("response", onResponse);
      if (page) await closeIfIdle(page);
      await leased.release();
    }
  }

  private async watchNavigation(
    page: Page,
    url: string,
    notes: IdentityNotes & { identities: ReadIdentity[] },
    pending: Promise<void>[],
  ): Promise<{ status: number; finalUrl: string }> {
    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: this.options.config.probeTimeoutMs,
    });
    const budget = this.options.config.identityWaitMs;
    await Promise.race([
      page.waitForLoadState("networkidle", { timeout: budget }).catch(() => undefined),
      delay(budget),
    ]);
    const deadline = Date.now() + budget;
    while (Date.now() < deadline && notes.identities.length === 0 && !notes.guest && !notes.sawLoginChallenge) {
      await delay(200);
      await drain(pending);
    }
    await drain(pending);
    return { status: response?.status() ?? 0, finalUrl: page.url() };
  }

  private async identitySignals(page: Page): Promise<ReadIdentity | null> {
    const signals = await page.evaluate(readPageSignals).catch(() => null);
    const fromState = signals ? identityFromStateCandidates(signals.candidates) : null;
    if (fromState?.username) return fromState;
    const selector = this.options.site.identitySelector;
    const node = selector ? page.locator(selector).first() : null;
    const present = node ? await node.count().catch(() => 0) : 0;
    const dom = node && present > 0
      ? {
          text: await node.innerText({ timeout: 1_000 }).catch(() => ""),
          username: await node.getAttribute("data-username", { timeout: 1_000 }).catch(() => null),
          userId: await node.getAttribute("data-user-id", { timeout: 1_000 }).catch(() => null),
        }
      : null;
    const fromDom = identityFromDom(selector, dom);
    if (fromDom?.username) return fromDom;
    if (signals) {
      const fromMenu = identityFromMenu(signals.menuHrefs, signals.menuHandles);
      if (fromMenu?.username) return fromMenu;
    }
    return fromDom;
  }

  private async observeResponse(
    response: { url(): string; headers(): Record<string, string>; text(): Promise<string> },
    notes: IdentityNotes & { identities: ReadIdentity[] },
  ): Promise<void> {
    let url = "";
    try {
      url = response.url();
      const type = (response.headers()["content-type"] ?? "").toLowerCase();
      const usersMe = isCurrentUserResponseUrl(url);
      const jsonPath = jsonUrlWithoutSecrets(url);
      if (jsonPath && (type.includes("json") || usersMe) && !notes.jsonPaths.includes(jsonPath) && notes.jsonPaths.length < 20) {
        notes.jsonPaths.push(jsonPath);
      }
      if (isLoginChallengeUrl(url)) notes.sawLoginChallenge = true;
      if (!usersMe) return;
      notes.sawUsersMe = true;
      if (type && !type.includes("json") && !type.includes("text") && !type.includes("javascript")) {
        notes.usersMeUnreadable = true;
        return;
      }
      const raw = await response.text();
      if (raw.length > 1_500_000) {
        notes.usersMeUnreadable = true;
        return;
      }
      const verdict = usersMeVerdict(JSON.parse(raw) as unknown);
      if (verdict.kind !== "logged_in" || !usersMeKeepsSession(verdict)) {
        notes.usersMeMissingUsername = true;
        notes.identities.splice(0, notes.identities.length);
        if (verdict.kind === "guest" && verdict.authRejected) notes.guest = true;
        return;
      }
      notes.guest = false;
      notes.identities.push(verdict.identity);
    } catch {
      if (url && isCurrentUserResponseUrl(url)) notes.usersMeUnreadable = true;
    }
  }

  private sessionNeedsLogin(
    notes: IdentityNotes & { identities: ReadIdentity[] },
    loginFormVisible: boolean,
  ): boolean {
    if (this.options.site.id !== "onlyfans") return false;
    return notes.redirectedToLogin || notes.guest || notes.sawLoginChallenge || loginFormVisible || notes.identities.length === 0;
  }

  private logLoginRequired(notes: IdentityNotes): void {
    const paths = notes.jsonPaths.join(", ");
    console.info(`[fanlink:identidad] ${messages.loginRequired}${paths ? ` | json: ${paths}` : ""}`);
  }

  /**
   * Comprobar, sincronizar y chats reabren el perfil de Conectar
   * (`data/profiles/<cuenta>`), con la misma huella y el mismo modo
   * headless. Si ese perfil no existe, se restaura el storage state
   * cifrado en un contexto con esa misma huella.
   */
  private async newRestoredContext(accountId: string): Promise<BrowserContext> {
    const profile = this.profileDir(accountId);
    const headless = this.options.config.headlessWork;
    const proxy = await this.launchProxy(accountId);
    const recreated = await this.ensureProfileFromSession(accountId, profile, "lectura");
    console.info(`[fanlink:navegador] perfil=${accountId} headless=${String(headless)} proxy=${proxy ? "si" : "no"}`);
    let context: BrowserContext;
    try {
      context = await this.options.browsers.launchPersistentContext(profile, {
        headless,
        proxy,
      });
    } catch (error) {
      if (recreated) await this.dropRecreatedProfile(accountId, profile);
      throw error;
    }
    this.openContexts.add(context);
    await armPageFingerprint(context);
    try {
      await this.seedPersistentProfile(context, accountId);
    } catch (error) {
      await this.forgetContext(context);
      if (recreated) await this.dropRecreatedProfile(accountId, profile);
      throw error;
    }
    return context;
  }

  /**
   * Sin `data/profiles/<cuenta>` pero con sesión cifrada: se crea el perfil
   * persistente (misma fábrica, misma huella) y luego se siembra. Nunca un
   * contexto efímero. La sesión se descifra antes de crear el directorio: si no
   * se puede, el error queda en la cuenta y no se abre un perfil en blanco.
   * IndexedDB no se restaura (no está en la sesión cifrada) y Chrome genera
   * semillas nuevas en `Local State` (client_id, low_entropy_source3).
   */
  private async ensureProfileFromSession(accountId: string, profile: string, use: "lectura" | "vista"): Promise<boolean> {
    try {
      if ((await stat(profile)).isDirectory()) return false;
    } catch {
      // No existe: se recrea desde la sesión.
    }
    try {
      const encrypted = await readFile(this.storagePath(accountId));
      parseStorageState(JSON.parse(decryptBytes(encrypted, this.requireSessionKey()).toString("utf8")) as unknown);
    } catch (error) {
      const message = error instanceof SessionCryptoError ? error.message : messages.profileRecreateFailed;
      console.info(`[fanlink:navegador] cuenta=${accountId} perfil=ausente sesion=ilegible uso=${use} accion=no-abre`);
      await this.options.store.update(accountId, { lastError: message }).catch(() => undefined);
      throw error instanceof SessionCryptoError ? error : new Error(messages.profileRecreateFailed);
    }
    await preparePrivateDir(profile);
    console.info(`[fanlink:navegador] cuenta=${accountId} perfil=recreado-desde-sesion uso=${use} indexeddb=no-restaurado`);
    return true;
  }

  /** Solo el directorio que acaba de crear `ensureProfileFromSession` en esta llamada. */
  private async dropRecreatedProfile(accountId: string, profile: string): Promise<void> {
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
    console.info(`[fanlink:navegador] cuenta=${accountId} perfil=recreado-descartado motivo=no-abre`);
  }

  /**
   * Vista nativa: el mismo perfil, proxy, UA, locale y timezone que Conectar.
   * En un Mac la ventana queda fuera de la pantalla. No usa headlessWork.
   */
  private async newLiveContext(accountId: string): Promise<BrowserContext> {
    const profile = this.profileDir(accountId);
    const asked = liveLaunchMode(process.env, this.options.displayEnv);
    const fromSession = await this.hasClearanceCookie(accountId);
    const fromProfile = await profileHasClearanceName(profile).catch(() => false);
    const seen = await this.liveAlreadySeen(accountId);
    const choice = liveVisibility(asked);
    const mode = choice.visibility === "headless" ? "headless" : "window";
    const clearanceFrom = fromSession ? "sesion" : fromProfile ? "perfil" : "no";
    if (mode !== "headless") assertLoginDisplay(false, this.options.displayEnv);
    let profileExists = false;
    try {
      profileExists = (await stat(profile)).isDirectory();
    } catch {
      profileExists = false;
    }
    const headlessNote = choice.visibility === "headless" ? "si" : "no";
    const because = choice.visibility === "minimized" ? " porque=headless-new-dispara-el-reto" : "";
    console.info(`[fanlink:navegador] vista=live pide perfil=${accountId} modo=${choice.visibility} motivo=${choice.reason} cf_clearance=${clearanceFrom} ya-vista=${seen ? "si" : "no"} directorio=${profileExists ? "si" : "no"} headless=${headlessNote}${because}`);
    const lock = await waitForProfileLock(profile);
    if (lock === "ajeno") {
      console.info(`[fanlink:navegador] vista=live perfil=${accountId} lock=ajeno`);
      throw new Error(messages.profileInUse);
    }
    const proxy = await this.launchProxy(accountId);
    const chrome = chooseLiveChrome(process.env);
    rememberLiveChrome(chrome);
    setLiveProcessHide(chrome.source === "testing");
    const missing = chrome.missingPath ? " motivo=ruta-ausente" : "";
    console.info(`[fanlink:navegador] vista=live lanza perfil=${accountId} modo=${choice.visibility} origen=${chrome.source} proxy=${proxy ? "si" : "no"}${missing}`);
    const recreated = await this.ensureProfileFromSession(accountId, profile, "vista");
    let context: BrowserContext;
    try {
      context = await this.launchLiveBrowser(accountId, profile, mode, choice.visibility === "minimized", proxy, chrome);
    } catch (error) {
      if (recreated) await this.dropRecreatedProfile(accountId, profile);
      throw error;
    }
    this.openContexts.add(context);
    await armPageFingerprint(context);
    this.liveContexts.add(context);
    const origen = liveChromeOrigin();
    console.info(`[fanlink:navegador] vista=live binario=${context.browser()?.version() ?? "desconocida"} origen=${origen} ua-forzado=${nativeIdentityEnabled() ? "no" : "si"} oculto=${origen === "testing" ? "cdp+testing" : "cdp"}`);
    if (choice.visibility === "minimized") {
      const hidden = await this.minimizeLive(context);
      const dock = origen === "testing" && hidden ? await hideLiveProcess(this.options.displayEnv.platform) : false;
      const oculto = origen === "testing" ? (dock ? "osascript" : "no") : "cdp";
      console.info(`[fanlink:navegador] vista=live minimizo perfil=${accountId} motivo=${choice.reason} ok=${hidden ? "si" : "no"} oculto=${oculto}`);
    } else {
      console.info(`[fanlink:navegador] vista=live ventana=si motivo=${choice.reason}`);
    }
    context.once("close", () => {
      const reason = this.closeReasons.get(context) ?? "ajeno";
      console.info(`[fanlink:navegador] vista=live perfil=${accountId} cerrado motivo=${reason}`);
    });
    try {
      await this.seedPersistentProfile(context, accountId, false);
    } catch (error) {
      await this.forgetContext(context, "siembra");
      if (recreated) await this.dropRecreatedProfile(accountId, profile);
      throw error;
    }
    return context;
  }

  /**
   * El perfil guarda IndexedDB y las cookies con caducidad. Las de sesión
   * se pierden al cerrar Chromium, así que se reponen desde el JSON cifrado
   * (reescrito al soltar el perfil). Si el perfil ya tiene esa cookie, no se
   * pisa con una copia más vieja.
   */
  private liveSeenPath(accountId: string): string {
    return path.join(this.options.config.dataDir, "live-ready", accountId);
  }

  private async liveAlreadySeen(accountId: string): Promise<boolean> {
    try {
      return (await stat(this.liveSeenPath(accountId))).isFile();
    } catch {
      return false;
    }
  }

  private async markLiveSeen(accountId: string): Promise<void> {
    const file = this.liveSeenPath(accountId);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, "", { flag: "a", mode: 0o600 });
    console.info(`[fanlink:navegador] vista=live lista=si`);
  }

  /**
   * Con identidad nativa (Chrome estable del contenedor) no hay segundo intento
   * con otras opciones: sería el mismo binario con otro log, o otro binario con
   * otra huella. El error queda en el estado de la cuenta (panel) y sube.
   * Sin identidad nativa (Mac) se mantiene el reintento sin ruta ni canal propios.
   */
  private async launchLiveBrowser(
    accountId: string,
    profile: string,
    mode: "headless" | "window",
    minimized: boolean,
    proxy: Awaited<ReturnType<SessionManager["accountProxy"]>>,
    chrome: LiveChromeChoice,
  ): Promise<BrowserContext> {
    const options = {
      headless: false as const,
      live: mode,
      minimized,
      proxy,
      ...(chrome.executablePath ? { executablePath: chrome.executablePath } : {}),
      ...(chrome.channel ? { channel: chrome.channel } : {}),
    };
    try {
      const context = await this.options.browsers.launchPersistentContext(profile, options);
      await this.clearLiveChromeFailed(accountId).catch(() => undefined);
      return context;
    } catch (error) {
      if (nativeIdentityEnabled()) {
        console.info(`[fanlink:navegador] vista=live perfil=${accountId} origen=${chrome.source} reintento=no motivo=identidad-nativa`);
        await this.options.store.update(accountId, { lastError: LIVE_CHROME_FAILED_LABEL }).catch(() => undefined);
        throw error;
      }
      if (chrome.source === "testing") throw error;
      // La fábrica vuelve a poner FANLINK_BROWSER_CHANNEL si está definida: entonces es el mismo Chrome estable.
      const retry: LiveChromeChoice = browserChannel() === "chrome"
        ? { source: "estable", channel: "chrome", missingPath: false }
        : { source: "testing", missingPath: false };
      const dropped = chrome.executablePath ? " descarta=FANLINK_LIVE_VIEW_CHROME_PATH" : "";
      console.info(`[fanlink:navegador] vista=live perfil=${accountId} reintento=si origen=${retry.source} antes=${chrome.source} motivo=no-arranca${dropped}`);
      rememberLiveChrome(retry);
      setLiveProcessHide(retry.source === "testing");
      return this.options.browsers.launchPersistentContext(profile, {
        headless: false,
        live: mode,
        minimized,
        proxy,
      });
    }
  }

  private async clearLiveChromeFailed(accountId: string): Promise<void> {
    const account = await this.options.store.get(accountId);
    if (!account || account.lastError !== LIVE_CHROME_FAILED_LABEL) return;
    await this.options.store.update(accountId, { lastError: null });
  }

  /** La vista pide el perfil: las pestañas de la lectura se cierran y sueltan el cerrojo. */
  private async hurrySharedRead(context: BrowserContext): Promise<void> {
    let pages: ReturnType<BrowserContext["pages"]> = [];
    try {
      pages = context.pages();
    } catch {
      return;
    }
    for (const page of pages) {
      await page.close().catch(() => undefined);
    }
  }

  private async minimizeLive(context: BrowserContext): Promise<boolean> {
    const pages = context.pages().length > 0 ? context.pages() : [await newArmedPage(context)];
    let ok = false;
    for (const page of pages) {
      const cdp = await context.newCDPSession(page);
      try {
        const state = await tuckLiveWindow((method, params) => cdp.send(method as "Browser.getWindowForTarget", params as never));
        if (state !== "fail") ok = true;
      } finally {
        await cdp.detach().catch(() => undefined);
      }
    }
    return ok;
  }

  private async hasClearanceCookie(accountId: string): Promise<boolean> {
    try {
      const state = await this.readStorageState(accountId);
      return state.cookies.some((cookie) => cookie.name === "cf_clearance");
    } catch {
      return false;
    }
  }

  private async seedPersistentProfile(context: BrowserContext, accountId: string, scripts = true): Promise<void> {
    const encrypted = await readFile(this.storagePath(accountId));
    const state = parseStorageState(
      JSON.parse(decryptBytes(encrypted, this.requireSessionKey()).toString("utf8")) as unknown,
    );
    const present = await context.cookies();
    const missing = state.cookies.filter((cookie) => {
      const current = present.find((item) => sameCookieSlot(item, cookie));
      if (!current) return true;
      return savedCookieIsFresher(cookie, current);
    });
    if (missing.length > 0) {
      await context.addCookies(missing);
      console.info(`[fanlink:perfil] cuenta=${accountId} siembra cookies=${missing.length}`);
    }
    if (state.origins.length === 0) return;
    // La huella x-bc (bcTokenSha) va con la sesión: la web de OnlyFans la lee de
    // localStorage. Si el perfil tiene otra (perfil copiado de otro equipo), la
    // web pide /users/me con una x-bc ajena y recibe 401. Se impone la guardada,
    // también en la ventana del supervisor.
    const identity = state.origins
      .map((item) => ({ origin: item.origin, entries: item.localStorage.filter((entry) => entry.name === "bcTokenSha") }))
      .filter((item) => item.entries.length > 0);
    if (identity.length > 0) {
      await context.addInitScript((origins) => {
        const match = origins.find((item) => item.origin === location.origin);
        if (!match) return;
        for (const entry of match.entries) {
          if (localStorage.getItem(entry.name) !== entry.value) localStorage.setItem(entry.name, entry.value);
        }
      }, identity);
    }
    if (!scripts) return;
    await context.addInitScript((origins) => {
      const match = origins.find((item) => item.origin === location.origin);
      if (!match) return;
      for (const entry of match.localStorage) {
        if (localStorage.getItem(entry.name) == null) localStorage.setItem(entry.name, entry.value);
      }
    }, state.origins);
  }

  private requireSessionKey(): Buffer {
    const sessionKey = this.options.config.sessionKey;
    if (!sessionKey) throw new SessionCryptoError(messages.missingKey);
    return sessionKey;
  }

  async readStorageState(accountId: string): Promise<StorageStateFile> {
    const raw = await readFile(this.storagePath(accountId));
    const stored = parseStorageState(JSON.parse(decryptBytes(raw, this.requireSessionKey()).toString("utf8")) as unknown);
    return this.syncFromBrowser(accountId, stored);
  }

  private readonly cookieSyncs = new Map<string, Promise<StorageStateFile>>();

  /**
   * Una sola fuente de sesión: si el Chrome de la cuenta está abierto, sus cookies
   * (OnlyFans puede rotar `sess` con Set-Cookie en la pestaña) pasan al JSON cifrado
   * antes de cada lectura api2. Solo nombres en el log, nunca valores.
   */
  private async syncFromBrowser(accountId: string, stored: StorageStateFile): Promise<StorageStateFile> {
    const context = this.profiles.openContext(accountId);
    if (!context) return stored;
    const running = this.cookieSyncs.get(accountId);
    if (running) return running.catch(() => stored);
    const job = (async () => {
      let live;
      try {
        live = await context.cookies("https://onlyfans.com");
      } catch {
        return stored;
      }
      const result = syncBrowserCookies(stored, live.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite,
      })), this.now().getTime());
      if (result.kind === "igual") return stored;
      if (result.kind !== "cambiadas") {
        console.info(`[fanlink:sesion] cuenta=${accountId} cookies=no-sincronizo motivo=${result.kind}`);
        return stored;
      }
      const key = this.options.config.sessionKey;
      if (key) {
        const storagePath = this.storagePath(accountId);
        await preparePrivateDir(path.dirname(storagePath));
        await writeEncryptedSession(storagePath, result.state, key);
      }
      console.info(`[fanlink:sesion] cuenta=${accountId} cookies=sincronizadas origen=navegador cambiadas=${result.names.join(",")}`);
      return result.state;
    })();
    this.cookieSyncs.set(accountId, job);
    try {
      return await job;
    } finally {
      this.cookieSyncs.delete(accountId);
    }
  }

  private async localVerdict(
    accountId: string,
  ): Promise<"missing" | "valid" | "expired"> {
    const file = this.storagePath(accountId);
    let raw: Buffer;
    try {
      raw = await readFile(file);
    } catch (error) {
      if (isNotFound(error)) return "missing";
      throw error;
    }
    try {
      const state = parseStorageState(
        JSON.parse(
          decryptBytes(raw, this.requireSessionKey()).toString("utf8"),
        ) as unknown,
      );
      return judgeStorageState(
        state,
        this.options.site.requiredCookies,
        this.options.site.hostname,
        this.now().getTime(),
      );
    } catch (error) {
      if (error instanceof SessionCryptoError) throw error;
      return "expired";
    }
  }

  /** Ventana de Conectar. Visible si el login no es headless. No siembra el JSON: la persona entra de nuevo. */
  private async launchLoginContext(accountId: string): Promise<BrowserContext> {
    const profileDir = this.profileDir(accountId);
    await preparePrivateDir(profileDir);
    const context = await this.options.browsers.launchPersistentContext(profileDir, {
      headless: this.options.config.headlessLogin,
      proxy: await this.launchProxy(accountId),
    });
    this.openContexts.add(context);
      await armPageFingerprint(context);
    try {
      await chmod(profileDir, 0o700);
    } catch (error) {
      await this.forgetContext(context);
      throw error;
    }
    return context;
  }

  /** Reescribe el JSON cifrado (0600) con las cookies que el perfil tiene ahora, incluida `sess`. */
  private async rememberProfile(accountId: string, context: BrowserContext): Promise<void> {
    const sessionKey = this.options.config.sessionKey;
    if (!sessionKey) return;
    const showsLogin = await this.contextShowsLogin(context);
    if (this.liveContexts.has(context) && !showsLogin) await this.markLiveSeen(accountId).catch(() => undefined);
    let state: StorageStateFile;
    try {
      state = parseStorageState(await context.storageState());
    } catch (error) {
      if (!liveContextOpen(context)) {
        console.info(`[fanlink:perfil] cuenta=${accountId} motivo=navegador-cerrado`);
        return;
      }
      throw error;
    }
    if (state.cookies.length === 0 && state.origins.length === 0) return;
    const verdict = judgeStorageState(
      state,
      this.options.site.requiredCookies,
      this.options.site.hostname,
      this.now().getTime(),
    );
    if (!shouldPersistStorageState({ showsLogin, verdict })) {
      console.info(`[fanlink:navegador] sesion=no-guardo motivo=${showsLogin ? "login-visible" : `estado-${verdict}`} cuenta=${accountId}`);
      return;
    }
    const storagePath = this.storagePath(accountId);
    await preparePrivateDir(path.dirname(storagePath));
    await writeEncryptedSession(storagePath, state, sessionKey);
  }

  private async contextShowsLogin(context: BrowserContext): Promise<boolean> {
    const selector = this.options.site.loggedOutSelector;
    for (const page of context.pages()) {
      try {
        if (this.options.site.isLoginUrl(page.url())) return true;
        if (!selector) continue;
        if ((await page.locator(`${selector}:visible`).count()) > 0) return true;
      } catch {
        continue;
      }
    }
    return false;
  }

  private async forgetContext(context: BrowserContext, reason = "soltar"): Promise<void> {
    this.closeReasons.set(context, reason);
    console.info(`[fanlink:navegador] cierro motivo=${reason}`);
    this.openContexts.delete(context);
    for (const page of context.pages()) {
      await page.close().catch(() => undefined);
    }
    await context.close().catch(() => undefined);
  }

  /** Mismo lector que `netFetch`. Un fichero de proxy ilegible no abre Chrome sin proxy. */
  private async accountProxy(accountId: string) {
    const found = await this.proxyLookup(accountId);
    if (found.kind === "none") return null;
    if (found.kind === "broken") {
      console.info(`[fanlink:red] proxy=fallo cuenta=${accountId} tipo=navegador motivo=proxy-ilegible salida=ninguna`);
      throw new Error(PROXY_FAILED_LABEL);
    }
    const stored = found.proxy;
    return {
      server: stored.server,
      ...(stored.username ? { username: stored.username } : {}),
      ...(stored.password ? { password: stored.password } : {}),
    };
  }

  /** Con el supervisor encendido el proxy es obligatorio: sin fichero no se lanza Chrome. */
  private async launchProxy(accountId: string) {
    const stored = await this.accountProxy(accountId);
    if (stored) return stored;
    if (supervisorEnabled()) {
      await this.markProxyMissing(accountId);
      throw new Error(PROXY_REQUIRED_LABEL);
    }
    return null;
  }

  private profileDir(accountId: string): string {
    assertAccountId(accountId);
    return path.join(this.options.config.dataDir, "profiles", accountId);
  }

  private storagePath(accountId: string): string {
    assertAccountId(accountId);
    return path.join(
      this.options.config.dataDir,
      "sessions",
      `${accountId}.json`,
    );
  }
}

function sameCookieSlot(
  left: { name: string; domain: string; path: string },
  right: { name: string; domain: string; path: string },
): boolean {
  return (
    left.name === right.name &&
    left.path === right.path &&
    left.domain.replace(/^\./, "").toLowerCase() === right.domain.replace(/^\./, "").toLowerCase()
  );
}

/** Una cookie de sesión del perfil, o una que caduca igual o más tarde, no se sustituye. */
function savedCookieIsFresher(
  saved: { value: string; expires: number },
  current: { value: string; expires: number },
): boolean {
  if (saved.value === current.value) return false;
  if (current.expires === -1 || saved.expires === -1) return false;
  return saved.expires > current.expires;
}

function mapCookies(
  cookies: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: "Strict" | "Lax" | "None";
  }>,
): StorageCookie[] {
  return cookies.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite,
  }));
}

/** Un 401 no abre el navegador. Sin cookies o sin x-bc, el simulador sigue por la página. */
function keepsBrowserClosed(reason: string | null): boolean {
  if (!reason) return false;
  if (reason.includes("auth_id") || reason.includes("huella") || reason.includes("sin sesión guardada")) return false;
  return true;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function drain(pending: Promise<void>[]): Promise<void> {
  for (let turn = 0; turn < 5 && pending.length > 0; turn += 1) {
    const batch = pending.splice(0, pending.length);
    await Promise.all(batch);
  }
}

function isNotFound(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ENOENT",
  );
}
