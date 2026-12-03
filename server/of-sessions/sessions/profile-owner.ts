import type { BrowserContext } from "playwright";
import { liveContextOpen } from "../live/window.ts";
import { messages } from "../messages.ts";
import { SessionPendingError } from "../types.ts";

/**
 * Un solo Chromium por cuenta. Login, sala, escucha, sincronización, bóveda,
 * fans en línea, menú del fan y envío piden el perfil aquí. El cerrojo cubre
 * el lanzamiento: no hay dos contextos vivos sobre el mismo directorio.
 */
type Slot = {
  context: BrowserContext;
  users: number;
  token: symbol;
  /** La ventana de Conectar no se comparte con una lectura. */
  exclusive: boolean;
  /** Hay un login esperando a que las lecturas suelten el perfil. No se cierra todavía. */
  yielding: boolean;
  /** Chromium de la vista nativa: no se reutiliza el contexto headless de las lecturas. */
  visible: boolean;
  /** Cierre aplazado cuando ya no hay visores. */
  park?: ReturnType<typeof setTimeout>;
  /** El supervisor 24/7 mantiene el perfil; no se aparca a los 10 min. */
  alwaysOn?: boolean;
};

export type ProfileLease = {
  context: BrowserContext;
  release: () => Promise<void>;
};

export type ProfileHooks = {
  openShared: (accountId: string) => Promise<BrowserContext>;
  openExclusive: (accountId: string) => Promise<BrowserContext>;
  openVisible: (accountId: string) => Promise<BrowserContext>;
  persist: (accountId: string, context: BrowserContext) => Promise<void>;
  closeContext: (context: BrowserContext, reason: string) => Promise<void>;
  /** Cierra las pestañas de una lectura para que suelte el perfil. */
  hurry?: (context: BrowserContext) => Promise<void>;
  isStopped: () => boolean;
};

export class ProfileOwner {
  private readonly slots = new Map<string, Slot>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly loginGates = new Map<string, Promise<void>>();
  private readonly loginRelease = new Map<string, () => void>();
  private readonly idle = new Map<string, () => void>();
  private readonly hooks: ProfileHooks;
  private yieldHandler: ((accountId: string) => void | Promise<void>) | null = null;

  constructor(hooks: ProfileHooks) {
    this.hooks = hooks;
  }

  setYieldHandler(handler: ((accountId: string) => void | Promise<void>) | null): void {
    this.yieldHandler = handler;
  }

  /** El Chrome abierto de la cuenta, si lo hay (vista, siempre-abierto o lectura). */
  openContext(accountId: string): BrowserContext | null {
    return this.slots.get(accountId)?.context ?? null;
  }

  isAlwaysOn(accountId: string): boolean {
    return this.slots.get(accountId)?.alwaysOn === true;
  }

  /** Vista nativa que no se aparca. El login sigue pudiendo hacer ceder el perfil. */
  async leaseAlwaysOn(accountId: string): Promise<ProfileLease> {
    const lease = await this.leaseVisible(accountId);
    await this.withLock(accountId, async () => {
      const slot = this.slots.get(accountId);
      if (slot && slot.context === lease.context) {
        this.clearPark(slot);
        slot.alwaysOn = true;
      }
    });
    return lease;
  }

  /**
   * El mismo contexto si la cuenta ya lo tiene abierto. Si Conectar lo tiene,
   * o está esperando a las lecturas, no se queda esperando: la lectura recibe
   * un error y puede decirlo.
   */
  async lease(accountId: string): Promise<ProfileLease> {
    if (this.hooks.isStopped()) throw new Error(messages.loginCancelled);
    const slot = await this.withLock(accountId, async () => {
      const current = this.slots.get(accountId);
      if (current?.exclusive || current?.yielding) {
        throw new SessionPendingError(messages.loginInProgress);
      }
      if (current?.visible && liveContextOpen(current.context)) {
        this.clearPark(current);
        current.users += 1;
        current.yielding = false;
        console.info(`[fanlink:navegador] vista=live comparte perfil=${accountId}`);
        return current;
      }
      if (current?.visible) {
        console.info(`[fanlink:navegador] vista=live suelto perfil=${accountId} motivo=lectura`);
        await this.dropSlot(accountId);
      }
      const held = this.slots.get(accountId);
      if (held) {
        held.users += 1;
        return held;
      }
      const context = await this.hooks.openShared(accountId);
      if (this.hooks.isStopped()) {
        await this.hooks.closeContext(context, "arranque-cancelado");
        throw new Error(messages.loginCancelled);
      }
      const created: Slot = {
        context,
        users: 1,
        token: Symbol(accountId),
        exclusive: false,
        yielding: false,
        visible: false,
      };
      this.slots.set(accountId, created);
      return created;
    });
    return this.hand(accountId, slot);
  }

  /**
   * Conectar / Reconectar. No cierra el navegador mientras haya lecturas:
   * espera a que suelten el perfil y, hasta entonces, las nuevas reciben
   * un error. El cierre y el lanzamiento van dentro del cerrojo.
   */
  /**
   * Vista nativa. Espera a que las lecturas suelten el perfil headless,
   * lo cierra y abre el mismo directorio para el screencast, sin ventana.
   * Si la vista ya tiene ese Chromium, lo reutiliza. No comparte el de Conectar.
   */
  async leaseVisible(accountId: string): Promise<ProfileLease> {
    try {
      for (;;) {
        if (this.hooks.isStopped()) throw new Error(messages.loginCancelled);
        const waited = await this.withLock(accountId, async () => {
          const current = this.slots.get(accountId);
          if (current?.exclusive) {
            throw new SessionPendingError(messages.loginInProgress);
          }
          if (current?.visible) {
            if (!liveContextOpen(current.context)) {
              if (current.users > 0) throw new SessionPendingError(messages.liveViewInProgress);
              console.info(`[fanlink:navegador] vista=live relanzo perfil=${accountId} motivo=cerrado`);
              await this.dropSlot(accountId);
            } else {
              this.clearPark(current);
              current.users += 1;
              current.yielding = false;
              console.info(`[fanlink:navegador] vista=live reutilizo perfil=${accountId}`);
              return { slot: current, hurry: null as BrowserContext | null };
            }
          }
          if (current) {
            current.yielding = true;
            console.info(`[fanlink:navegador] vista=live espera lectura perfil=${accountId}`);
            return { slot: null, hurry: current.context };
          }
          return { slot: null, hurry: null as BrowserContext | null };
        });
        if (waited.slot) return this.hand(accountId, waited.slot);
        if (waited.hurry) await this.hooks.hurry?.(waited.hurry).catch(() => undefined);
        await this.waitUntilIdle(accountId, liveProfileWaitMs(), "El perfil sigue ocupado. No se ha abierto la vista nativa.");
        const opened = await this.withLock(accountId, async () => {
          const current = this.slots.get(accountId);
          if (current?.exclusive) {
            throw new SessionPendingError(messages.loginInProgress);
          }
          if (current?.visible) {
            if (!liveContextOpen(current.context)) {
              if (current.users > 0) return null;
              console.info(`[fanlink:navegador] vista=live relanzo perfil=${accountId} motivo=cerrado`);
              await this.dropSlot(accountId);
            } else {
              this.clearPark(current);
              current.users += 1;
              current.yielding = false;
              console.info(`[fanlink:navegador] vista=live reutilizo perfil=${accountId}`);
              return current;
            }
          }
          if (current && current.users > 0) return null;
          await this.dropSlot(accountId);
          const context = await this.hooks.openVisible(accountId);
          if (this.hooks.isStopped()) {
            await this.hooks.closeContext(context, "arranque-cancelado");
            throw new Error(messages.loginCancelled);
          }
          const created: Slot = {
            context,
            users: 1,
            token: Symbol(accountId),
            exclusive: false,
            yielding: false,
            visible: true,
          };
          this.slots.set(accountId, created);
          return created;
        });
        if (opened) return this.hand(accountId, opened);
      }
    } catch (error) {
      await this.clearYield(accountId);
      throw error;
    }
  }

  async login(accountId: string): Promise<ProfileLease> {
    this.armLoginGate(accountId);
    try {
      for (;;) {
        if (this.hooks.isStopped()) throw new Error(messages.loginCancelled);
        await this.withLock(accountId, async () => {
          const current = this.slots.get(accountId);
          if (current && !current.exclusive) current.yielding = true;
        });
        await this.yieldHandler?.(accountId);
        await this.waitUntilIdle(accountId, profileIdleMs());
        const opened = await this.withLock(accountId, async () => {
          const current = this.slots.get(accountId);
          if (current && current.users > 0) return null;
          await this.dropSlot(accountId);
          const context = await this.hooks.openExclusive(accountId);
          if (this.hooks.isStopped()) {
            await this.hooks.closeContext(context, "arranque-cancelado");
            throw new Error(messages.loginCancelled);
          }
          const created: Slot = {
            context,
            users: 1,
            token: Symbol(accountId),
            exclusive: true,
            yielding: false,
            visible: false,
          };
          this.slots.set(accountId, created);
          return created;
        });
        if (opened) return this.hand(accountId, opened);
      }
    } catch (error) {
      await this.clearYield(accountId);
      this.finishLoginGate(accountId);
      throw error;
    }
  }

  stop(): void {
    for (const accountId of this.loginRelease.keys()) this.finishLoginGate(accountId);
  }

  /**
   * Cierra todas las cuentas a la vez (el stop_grace_period de Docker es de
   * 60 s para todas). Cada una guarda su sesión (`persist`) antes de cerrar.
   */
  async closeAll(): Promise<void> {
    const started = Date.now();
    const accounts = [...this.slots.keys()];
    const results = await Promise.allSettled(
      accounts.map(async (accountId) => {
        try {
          await this.withLock(accountId, async () => {
            const current = this.slots.get(accountId);
            if (current) current.users = 0;
            await this.dropSlot(accountId);
          });
        } finally {
          this.finishLoginGate(accountId);
        }
      }),
    );
    const failed = results.filter((result) => result.status === "rejected").length;
    if (accounts.length > 0) {
      console.info(`[fanlink:navegador] cierre-total cuentas=${accounts.length} fallos=${failed} duracion=${Date.now() - started}ms`);
    }
  }

  private hand(accountId: string, slot: Slot): ProfileLease {
    const token = slot.token;
    let released = false;
    return {
      context: slot.context,
      release: async () => {
        if (released) return;
        released = true;
        await this.release(accountId, token);
      },
    };
  }

  private async release(accountId: string, token: symbol): Promise<void> {
    let exclusive = false;
    await this.withLock(accountId, async () => {
      const current = this.slots.get(accountId);
      if (!current || current.token !== token) return;
      await this.saveProfile(accountId, current.context);
      const again = this.slots.get(accountId);
      if (!again || again.token !== token) return;
      again.users -= 1;
      if (again.users > 0) return;
      if (again.yielding && !again.exclusive) {
        this.notifyIdle(accountId);
        return;
      }
      if (again.alwaysOn && liveContextOpen(again.context)) {
        this.clearPark(again);
        this.notifyIdle(accountId);
        return;
      }
      if (again.visible && liveContextOpen(again.context) && liveKeepMs() > 0) {
        this.armPark(accountId, token);
        console.info(`[fanlink:navegador] vista=live guardo perfil=${accountId} espera=${keepLabel(liveKeepMs())}`);
        return;
      }
      exclusive = again.exclusive;
      this.clearPark(again);
      this.slots.delete(accountId);
      this.notifyIdle(accountId);
      await this.hooks.closeContext(again.context, again.visible ? "vista-suelta" : "lectura-suelta");
    });
    if (exclusive) this.finishLoginGate(accountId);
  }

  /**
   * Cierra el contexto solo cuando ya no hay lecturas. Quien llama
   * (el login) espera antes a `users === 0`.
   */
  private async dropSlot(accountId: string): Promise<void> {
    const current = this.slots.get(accountId);
    if (!current) return;
    if (current.users > 0) {
      throw new SessionPendingError(messages.loginInProgress);
    }
    this.clearPark(current);
    this.slots.delete(accountId);
    this.notifyIdle(accountId);
    await this.saveProfile(accountId, current.context);
    await this.hooks.closeContext(current.context, current.visible ? "vista-cede" : "lectura-cede");
  }

  private async saveProfile(accountId: string, context: BrowserContext): Promise<void> {
    try {
      await this.hooks.persist(accountId, context);
    } catch (error) {
      console.warn(`[fanlink:perfil] no se pudo guardar la sesión cuenta=${accountId} motivo=${profileSaveReason(error)}`);
    }
  }

  private async waitUntilIdle(
    accountId: string,
    timeoutMs: number,
    timeoutMessage = "El perfil sigue ocupado. No se ha abierto Conectar.",
  ): Promise<void> {
    const boxed = await this.withLock(accountId, async () => {
      const slot = this.slots.get(accountId);
      if (!slot || slot.users === 0) return null;
      let resolve: () => void = () => undefined;
      const gate = new Promise<void>((done) => {
        resolve = done;
      });
      this.idle.set(accountId, resolve);
      return { gate };
    });
    if (!boxed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timed = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const outcome = await Promise.race([boxed.gate.then(() => "idle" as const), timed]);
    if (timer) clearTimeout(timer);
    if (outcome === "idle") return;
    this.notifyIdle(accountId);
    throw new SessionPendingError(timeoutMessage);
  }

  private notifyIdle(accountId: string): void {
    const notify = this.idle.get(accountId);
    this.idle.delete(accountId);
    notify?.();
  }

  private async clearYield(accountId: string): Promise<void> {
    await this.withLock(accountId, async () => {
      const current = this.slots.get(accountId);
      if (!current?.yielding || current.exclusive) return;
      current.yielding = false;
      if (current.users === 0) await this.dropSlot(accountId);
    }).catch(() => undefined);
  }

  private armLoginGate(accountId: string): void {
    if (this.loginRelease.has(accountId)) return;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.loginGates.set(accountId, gate);
    this.loginRelease.set(accountId, release);
  }

  private finishLoginGate(accountId: string): void {
    const release = this.loginRelease.get(accountId);
    this.loginRelease.delete(accountId);
    this.loginGates.delete(accountId);
    release?.();
  }

  private clearPark(slot: Slot): void {
    if (!slot.park) return;
    clearTimeout(slot.park);
    slot.park = undefined;
  }

  private armPark(accountId: string, token: symbol): void {
    const current = this.slots.get(accountId);
    if (!current || current.alwaysOn) return;
    this.clearPark(current);
    current.park = setTimeout(() => {
      void this.withLock(accountId, async () => {
        const slot = this.slots.get(accountId);
        if (!slot || slot.token !== token || slot.users > 0 || slot.alwaysOn) return;
        console.info(`[fanlink:navegador] vista=live suelto perfil=${accountId} motivo=espera`);
        await this.dropSlot(accountId);
      }).catch(() => undefined);
    }, liveKeepMs());
    current.park.unref?.();
  }

  private async withLock<T>(accountId: string, run: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(accountId) ?? Promise.resolve();
    let unlock: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    this.chains.set(
      accountId,
      previous.then(() => gate),
    );
    await previous;
    try {
      return await run();
    } finally {
      unlock();
    }
  }
}

/** Cuánto sigue vivo el navegador de la vista después de salir. Por defecto 10 min. */
export function liveKeepMs(): number {
  const value = Number(process.env.FANLINK_LIVE_KEEP_MS);
  if (Number.isInteger(value) && value >= 0 && value <= 30 * 60_000) return value;
  return 10 * 60_000;
}

function keepLabel(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000}min`;
  return `${ms}ms`;
}

/** La vista espera más que Conectar: la lectura suelta el perfil o se cancela. */
export function liveProfileWaitMs(): number {
  const value = Number(process.env.FANLINK_LIVE_PROFILE_WAIT_MS);
  if (Number.isInteger(value) && value >= 200 && value <= 180_000) return value;
  return 90_000;
}

/** Motivo corto, sin URL, ruta ni cookie. */
export function profileSaveReason(error: unknown): string {
  const raw = error instanceof Error ? (error.message.split("\n")[0] ?? "") : "";
  if (/closed|target page|browser has been closed/i.test(raw)) return "navegador-cerrado";
  if (/timeout|timed out/i.test(raw)) return "tiempo";
  const clean = raw
    .replace(/https?:\/\/\S+/gi, "…")
    .replace(/[A-Za-z0-9+/=]{16,}/g, "…")
    .replace(/\/[\w./@+-]{8,}/g, "…")
    .replace(/cookie|sess|token|authorization|password/gi, "…")
    .trim()
    .slice(0, 80);
  return clean || "error";
}

/** Cuánto espera Reconectar a que las lecturas suelten el perfil. Por defecto 25 s. */
function profileIdleMs(): number {
  const value = Number(process.env.FANLINK_PROFILE_IDLE_MS);
  if (Number.isInteger(value) && value >= 100 && value <= 60_000) return value;
  return 25_000;
}
