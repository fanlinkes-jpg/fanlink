/**
 * Pegamento de la caché con el navegador: IndexedDB (idb-keyval), el QueryClient, las otras pestañas
 * (BroadcastChannel) y el interruptor del dispositivo. La lógica está en cache-store.ts y cache-policy.ts.
 */
import type { QueryClient } from "@tanstack/react-query";
import { clear, del, entries, get, promisifyRequest, set, type UseStore } from "idb-keyval";
import { cacheKeys, creatorOfKey, domainOf, isChatDomain } from "@/lib/cache-keys";
import { cacheLimitsFor, scrubSensitive, slimWorkspace, type CacheLimits } from "@/lib/cache-policy";
import { CACHE_DB_PREFIX, cacheDbName, createCachePersistence, wipeClientCache, type CacheKV, type CachePersistence, type WorkspaceSnapshot } from "@/lib/cache-store";

const SAVE_CHATS_KEY = "fanlink.cache.save-chats";
const DB_REGISTRY_KEY = "fanlink.cache.dbs";
const CHANNEL = "fanlink-cache";
const FLUSH_MS = 3_000;

type Active = {
  userId: string;
  dbName: string;
  persistence: CachePersistence;
  close: () => Promise<void>;
  stop: () => void;
};

let active: Active | null = null;
let starting: Promise<void> | null = null;
let limits: CacheLimits = cacheLimitsFor({ mobile: true });
const userWaiters = new Map<string, Array<() => void>>();
const saveChatsListeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

// ── Interruptor del dispositivo ─────────────────────────────────────────────

/** «Guardar chats en este dispositivo». Activado por defecto; vale para este navegador, no para la cuenta. */
export function saveChatsOnDevice(): boolean {
  return storage()?.getItem(SAVE_CHATS_KEY) !== "0";
}

export function subscribeSaveChats(listener: () => void): () => void {
  saveChatsListeners.add(listener);
  return () => saveChatsListeners.delete(listener);
}

export async function setSaveChatsOnDevice(on: boolean): Promise<void> {
  try {
    storage()?.setItem(SAVE_CHATS_KEY, on ? "1" : "0");
  } catch {
    // Sin almacenamiento: no hay nada guardado que borrar.
  }
  for (const listener of saveChatsListeners) listener();
  if (!on) await active?.persistence.removeChatData();
  post({ type: "save-chats" });
}

// ── IndexedDB ───────────────────────────────────────────────────────────────

/** Como createStore de idb-keyval, pero con close(): sin cerrar, borrar la base se queda bloqueado. */
function openStore(dbName: string): { store: UseStore; close: () => Promise<void> } {
  const request = indexedDB.open(dbName);
  request.onupgradeneeded = () => request.result.createObjectStore("kv");
  const ready = promisifyRequest(request).then((db) => {
    db.onversionchange = () => db.close();
    return db;
  });
  const store: UseStore = (mode, callback) => ready.then((db) => callback(db.transaction("kv", mode).objectStore("kv")));
  return {
    store,
    close: async () => {
      try {
        (await ready).close();
      } catch {
        // No llegó a abrirse.
      }
    },
  };
}

function kvFor(store: UseStore): CacheKV {
  return {
    get: (id) => get(id, store),
    set: (id, value) => set(id, value, store),
    del: (id) => del(id, store),
    entries: () => entries<string, unknown>(store),
    clear: () => clear(store),
  };
}

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    const timer = setTimeout(() => resolve(), 3_000);
    request.onsuccess = () => {
      clearTimeout(timer);
      resolve();
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
  });
}

function readRegistry(): string[] {
  try {
    const parsed = JSON.parse(storage()?.getItem(DB_REGISTRY_KEY) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === "string") : [];
  } catch {
    return [];
  }
}

function writeRegistry(names: string[]): void {
  try {
    if (names.length === 0) storage()?.removeItem(DB_REGISTRY_KEY);
    else storage()?.setItem(DB_REGISTRY_KEY, JSON.stringify([...new Set(names)]));
  } catch {
    // Solo es una ayuda para encontrar bases en navegadores sin indexedDB.databases().
  }
}

async function listDbNames(): Promise<string[]> {
  const names = new Set(readRegistry());
  try {
    const listed = await indexedDB.databases?.();
    for (const db of listed ?? []) if (db.name?.startsWith(CACHE_DB_PREFIX)) names.add(db.name);
  } catch {
    // Firefox antiguo: basta el registro.
  }
  return [...names];
}

function isMobile(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.matchMedia("(max-width: 767px)").matches || window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return true;
  }
}

async function computeLimits(): Promise<CacheLimits> {
  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;
  try {
    const estimate = await navigator.storage?.estimate?.();
    quotaBytes = estimate?.quota ?? null;
    usageBytes = estimate?.usage ?? null;
  } catch {
    // Sin estimación: se usa el tope de móvil o escritorio tal cual.
  }
  return cacheLimitsFor({ mobile: isMobile(), quotaBytes, usageBytes });
}

// ── Otras pestañas ──────────────────────────────────────────────────────────

type TabMessage = { type: "wipe" } | { type: "save-chats" } | { type: "user"; dbName: string };

function post(message: TabMessage): void {
  try {
    channel?.postMessage(message);
  } catch {
    // Canal cerrado.
  }
}

function listenTabs(client: QueryClient): void {
  if (channel || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<TabMessage>) => {
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "wipe" || (message.type === "user" && active && message.dbName !== active.dbName)) {
      // Otra pestaña cerró sesión o entró otra persona: aquí no puede quedar nada de la anterior.
      client.clear();
      void stopActive();
      return;
    }
    if (message.type === "save-chats") {
      for (const listener of saveChatsListeners) listener();
      if (!saveChatsOnDevice()) void active?.persistence.removeChatData();
    }
  };
}

// ── Arranque por usuario ────────────────────────────────────────────────────

async function stopActive(): Promise<void> {
  const current = active;
  active = null;
  if (!current) return;
  current.stop();
  await current.close();
}

function notifyUser(userId: string): void {
  const waiters = userWaiters.get(userId) ?? [];
  userWaiters.delete(userId);
  for (const resolve of waiters) resolve();
}

/** Espera a que la caché de ese usuario esté abierta y restaurada (o se rinde a los `timeoutMs`). */
export function whenCacheReady(userId: string, timeoutMs = 1_500): Promise<boolean> {
  if (active?.userId === userId) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    const list = userWaiters.get(userId) ?? [];
    list.push(() => {
      clearTimeout(timer);
      resolve(true);
    });
    userWaiters.set(userId, list);
  });
}

export function startClientCache(client: QueryClient, userId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  if (active?.userId === userId) return Promise.resolve();
  const run = async () => {
    if (starting) await starting.catch(() => undefined);
    if (active?.userId === userId) return;
    listenTabs(client);
    if (active) {
      // Cambio de usuario en este navegador: fuera la memoria y la base del anterior.
      client.clear();
      await stopActive();
    }
    const dbName = cacheDbName(userId);
    await wipeClientCache({
      listDbNames,
      deleteDb,
      clearMemory: () => undefined,
      closeOpen: async () => undefined,
      notifyTabs: () => post({ type: "user", dbName }),
      removeLocal: () => writeRegistry([]),
      keep: dbName,
    });
    writeRegistry([dbName]);
    limits = await computeLimits();
    const opened = openStore(dbName);
    const persistence = createCachePersistence({
      kv: kvFor(opened.store),
      now: () => Date.now(),
      limits: () => limits,
      saveChats: saveChatsOnDevice,
      onDisabled: (reason) => console.info(`[fanlink:cache] persistencia desactivada en esta sesión (${reason})`),
    });

    let restoring = true;
    const restored = await persistence.restore();
    for (const entry of restored) {
      const current = client.getQueryState(entry.key);
      // Nunca se pisa algo que ya llegó del servidor en esta sesión.
      if (current?.dataUpdatedAt && current.dataUpdatedAt >= entry.updatedAt) continue;
      client.setQueryData(entry.key, entry.data, { updatedAt: entry.updatedAt });
    }
    restoring = false;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const flushNow = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      void persistence.flush();
    };
    const scheduleFlush = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
        if (idle) idle(() => void persistence.flush(), { timeout: 2_000 });
        else void persistence.flush();
      }, FLUSH_MS);
    };
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (restoring || event.type !== "updated" || event.action.type !== "success") return;
      const key = event.query.queryKey;
      const domain = domainOf(key);
      if (!domain) return;
      if (isChatDomain(domain) && !saveChatsOnDevice()) return;
      if (persistence.schedule(key, event.query.state.data, event.query.state.dataUpdatedAt)) scheduleFlush();
    });
    // En el móvil la pestaña puede morir al pasar a segundo plano: se guarda antes.
    const onHide = () => {
      if (document.visibilityState === "hidden") flushNow();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flushNow);

    active = {
      userId,
      dbName,
      persistence,
      close: opened.close,
      stop: () => {
        if (timer) clearTimeout(timer);
        unsubscribe();
        document.removeEventListener("visibilitychange", onHide);
        window.removeEventListener("pagehide", flushNow);
      },
    };
    notifyUser(userId);
  };
  starting = run().catch((error: unknown) => {
    // La caché nunca rompe la app: sin ella, todo va al servidor como antes.
    console.info(`[fanlink:cache] sin caché local: ${error instanceof Error ? error.name : "error"}`);
  });
  return starting;
}

/** Sesión cerrada sin pasar por «Cerrar sesión» (caducó): fuera la memoria; el disco se queda para su dueño. */
export async function suspendClientCache(client: QueryClient): Promise<void> {
  client.clear();
  await stopActive();
}

/** Cerrar sesión: memoria, todas las bases `fanlink-cache-*` de este navegador y las otras pestañas. */
export async function clearClientCache(client?: QueryClient | null): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await wipeClientCache({
      listDbNames: async () => (typeof indexedDB === "undefined" ? [] : listDbNames()),
      deleteDb,
      clearMemory: () => client?.clear(),
      closeOpen: stopActive,
      notifyTabs: () => post({ type: "wipe" }),
      removeLocal: () => writeRegistry([]),
    });
  } catch {
    // Mejor esfuerzo: el cierre de sesión sigue aunque el navegador no deje borrar.
  }
}

// ── Snapshot del espacio compartido ─────────────────────────────────────────

let snapshotTimer: ReturnType<typeof setTimeout> | undefined;

export async function readWorkspaceSnapshot<TState, TAccess>(userId: string): Promise<WorkspaceSnapshot<TState, TAccess> | null> {
  if (!(await whenCacheReady(userId))) return null;
  if (active?.userId !== userId) return null;
  return active.persistence.readWorkspace<TState, TAccess>(userId);
}

export type WorkspaceSnapshotInput = { userId: string; version: number; state: Record<string, unknown>; access: unknown };

/**
 * Guarda la última copia del servidor (no la pantalla), 2 s después del último aviso. `read` se llama al
 * disparar, así siempre va la versión más nueva. Sin proxies, sin URLs firmadas y sin chats si están apagados.
 */
export function saveWorkspaceSnapshot(read: () => WorkspaceSnapshotInput | null): void {
  clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(() => {
    const input = read();
    if (!input || !input.userId || input.version <= 0 || active?.userId !== input.userId) return;
    const state = slimWorkspace(input.state, { saveChats: saveChatsOnDevice(), maxBytes: limits.workspaceMaxBytes });
    const persistence = active.persistence;
    if (!state) {
      void persistence.dropWorkspace();
      return;
    }
    void persistence.writeWorkspace({ userId: input.userId, version: input.version, state, access: scrubSensitive(input.access) });
  }, 2_000);
}

/** El acceso cambió (se quitó una creadora): fuera de memoria y de disco lo de esas creadoras. */
export async function dropCreatorsFromCache(client: QueryClient, creatorIds: readonly string[]): Promise<void> {
  if (creatorIds.length === 0) return;
  const gone = new Set(creatorIds);
  client.removeQueries({
    predicate: (query) => {
      const creator = creatorOfKey(query.queryKey);
      return creator != null && gone.has(creator);
    },
  });
  // La bandeja y las sesiones mezclan creadoras: se piden de nuevo ya con el acceso nuevo.
  client.removeQueries({ queryKey: ["chats", "inbox"], exact: true });
  client.removeQueries({ queryKey: ["creators"] });
  await active?.persistence.removeCreators(creatorIds);
  await active?.persistence.removeKeys([cacheKeys.chatsInbox(), cacheKeys.creatorSessions()]);
}
