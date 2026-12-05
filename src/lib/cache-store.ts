/**
 * Motor de persistencia de la caché del navegador. No sabe de IndexedDB ni de React:
 * recibe un almacén clave-valor (`CacheKV`) para poder probarlo con un Map.
 *
 * - Una entrada por consulta (`q:<clave>`): un cambio en una creadora no reescribe las demás.
 * - Escrituras agrupadas: `schedule()` marca, `flush()` escribe (el runtime lo llama con throttle).
 * - Topes por dominio y total (LRU). Un fallo de cuota borra lo guardado y desactiva la persistencia
 *   en esta sesión: la app sigue igual, solo en memoria.
 */
import { creatorOfKey, domainOf, isChatDomain, persistId, type CacheDomain, type CacheKey } from "./cache-keys.ts";
import {
  CACHE_MAX_AGE_MS,
  CACHE_SCHEMA,
  approxBytes,
  findSensitive,
  planEviction,
  slimForPersist,
  type CacheLimits,
  type IndexRow,
} from "./cache-policy.ts";

export type CacheKV = {
  get(id: string): Promise<unknown>;
  set(id: string, value: unknown): Promise<void>;
  del(id: string): Promise<void>;
  entries(): Promise<Array<[string, unknown]>>;
  clear(): Promise<void>;
};

export type PersistedEntry = {
  schema: number;
  key: CacheKey;
  domain: CacheDomain;
  data: unknown;
  /** `dataUpdatedAt` de la consulta cuando llegó del servidor. */
  updatedAt: number;
  savedAt: number;
  bytes: number;
};

export type WorkspaceSnapshot<TState = unknown, TAccess = unknown> = {
  schema: number;
  userId: string;
  version: number;
  state: TState;
  access: TAccess;
  savedAt: number;
};

export const WORKSPACE_ID = "ws";

export type CachePersistence = ReturnType<typeof createCachePersistence>;

export function createCachePersistence(deps: {
  kv: CacheKV;
  now: () => number;
  limits: () => CacheLimits;
  saveChats: () => boolean;
  onDisabled?: (reason: string) => void;
}) {
  const index = new Map<string, IndexRow>();
  const dirty = new Map<string, { key: CacheKey; data: unknown; updatedAt: number }>();
  let disabled = false;

  function isQuota(error: unknown): boolean {
    const name = (error as { name?: string } | null)?.name ?? "";
    const message = error instanceof Error ? error.message : String(error ?? "");
    return name === "QuotaExceededError" || /quota/i.test(message);
  }

  async function disable(reason: string): Promise<void> {
    if (disabled) return;
    disabled = true;
    dirty.clear();
    index.clear();
    try {
      await deps.kv.clear();
    } catch {
      // Sin poder ni borrar: se queda en memoria igualmente.
    }
    deps.onDisabled?.(reason);
  }

  async function safe<T>(run: () => Promise<T>): Promise<T | undefined> {
    if (disabled) return undefined;
    try {
      return await run();
    } catch (error) {
      if (isQuota(error)) await disable("quota");
      return undefined;
    }
  }

  function valid(value: unknown, now: number): value is PersistedEntry {
    if (!value || typeof value !== "object") return false;
    const entry = value as Partial<PersistedEntry>;
    if (entry.schema !== CACHE_SCHEMA || !Array.isArray(entry.key) || typeof entry.updatedAt !== "number") return false;
    if (typeof entry.savedAt !== "number" || now - entry.savedAt > CACHE_MAX_AGE_MS) return false;
    const domain = domainOf(entry.key);
    if (!domain || domain !== entry.domain) return false;
    if (isChatDomain(domain) && !deps.saveChats()) return false;
    return true;
  }

  async function evict(): Promise<void> {
    const drop = planEviction([...index.values()], deps.limits());
    for (const id of drop) {
      index.delete(id);
      await safe(() => deps.kv.del(id));
    }
  }

  return {
    disabled: () => disabled,

    /** Lee todo lo guardado válido; borra lo caducado, de otra versión o que ya no se permite. */
    async restore(): Promise<PersistedEntry[]> {
      const rows = (await safe(() => deps.kv.entries())) ?? [];
      const now = deps.now();
      const out: PersistedEntry[] = [];
      for (const [id, value] of rows) {
        if (id === WORKSPACE_ID) {
          const bytes = approxBytes(value);
          index.set(id, { id, domain: "workspace", bytes, usedAt: now });
          continue;
        }
        if (!valid(value, now) || persistId(value.key) !== id || findSensitive(value.data).length > 0) {
          await safe(() => deps.kv.del(id));
          continue;
        }
        index.set(id, { id, domain: value.domain, bytes: value.bytes, usedAt: value.updatedAt });
        out.push(value);
      }
      await evict();
      return out.filter((entry) => index.has(persistId(entry.key)));
    },

    /** Marca una consulta para guardarla en el próximo `flush()`. */
    schedule(key: CacheKey, data: unknown, updatedAt: number): boolean {
      if (disabled || !domainOf(key)) return false;
      dirty.set(persistId(key), { key, data, updatedAt });
      return true;
    },

    pending: () => dirty.size,

    async flush(): Promise<void> {
      if (disabled || dirty.size === 0) return;
      const batch = [...dirty.values()];
      dirty.clear();
      const limits = deps.limits();
      for (const item of batch) {
        const id = persistId(item.key);
        const domain = domainOf(item.key);
        const slim = domain ? slimForPersist(item.key, item.data, { saveChats: deps.saveChats(), limits }) : undefined;
        const bytes = slim === undefined ? Number.POSITIVE_INFINITY : approxBytes(slim);
        if (!domain || slim === undefined || bytes > limits.entryMaxBytes || findSensitive(slim).length > 0) {
          if (index.has(id)) {
            index.delete(id);
            await safe(() => deps.kv.del(id));
          }
          continue;
        }
        const entry: PersistedEntry = { schema: CACHE_SCHEMA, key: item.key, domain, data: slim, updatedAt: item.updatedAt, savedAt: deps.now(), bytes };
        const ok = await safe(async () => {
          await deps.kv.set(id, entry);
          return true;
        });
        if (!ok) return;
        index.set(id, { id, domain, bytes, usedAt: item.updatedAt });
      }
      await evict();
    },

    /** Borra lo de unas creadoras (p. ej. al perder el acceso). */
    async removeCreators(creatorIds: readonly string[]): Promise<void> {
      const gone = new Set(creatorIds);
      for (const [id, row] of [...index]) {
        if (row.domain === "workspace") continue;
        const key = JSON.parse(id.slice(2)) as CacheKey;
        const creator = creatorOfKey(key);
        if (creator && gone.has(creator)) {
          index.delete(id);
          await safe(() => deps.kv.del(id));
        }
      }
      for (const [id, item] of [...dirty]) {
        const creator = creatorOfKey(item.key);
        if (creator && gone.has(creator)) dirty.delete(id);
      }
    },

    /** Borra entradas concretas (por clave), de disco y de la cola de escritura. */
    async removeKeys(keys: readonly CacheKey[]): Promise<void> {
      for (const key of keys) {
        const id = persistId(key);
        dirty.delete(id);
        index.delete(id);
        await safe(() => deps.kv.del(id));
      }
    },

    /** Al apagar «Guardar chats en este dispositivo»: fuera bandeja, hilos y fichas. */
    async removeChatData(): Promise<void> {
      // La copia del espacio lleva fans y mensajes: fuera; se vuelve a guardar sin ellos tras la próxima lectura.
      index.delete(WORKSPACE_ID);
      await safe(() => deps.kv.del(WORKSPACE_ID));
      for (const [id, row] of [...index]) {
        if (row.domain !== "workspace" && isChatDomain(row.domain)) {
          index.delete(id);
          await safe(() => deps.kv.del(id));
        }
      }
      for (const [id, item] of [...dirty]) {
        const domain = domainOf(item.key);
        if (domain && isChatDomain(domain)) dirty.delete(id);
      }
    },

    async readWorkspace<TState, TAccess>(userId: string): Promise<WorkspaceSnapshot<TState, TAccess> | null> {
      const value = (await safe(() => deps.kv.get(WORKSPACE_ID))) as WorkspaceSnapshot<TState, TAccess> | undefined;
      if (!value || value.schema !== CACHE_SCHEMA || value.userId !== userId) return null;
      if (deps.now() - value.savedAt > CACHE_MAX_AGE_MS) return null;
      if (typeof value.version !== "number" || value.version <= 0 || !value.state) return null;
      return value;
    },

    async writeWorkspace(snapshot: Omit<WorkspaceSnapshot, "schema" | "savedAt">): Promise<boolean> {
      if (disabled) return false;
      const limits = deps.limits();
      const value: WorkspaceSnapshot = { ...snapshot, schema: CACHE_SCHEMA, savedAt: deps.now() };
      const bytes = approxBytes(value);
      if (bytes > limits.workspaceMaxBytes || findSensitive(value.state).length > 0) {
        index.delete(WORKSPACE_ID);
        await safe(() => deps.kv.del(WORKSPACE_ID));
        return false;
      }
      const ok = await safe(async () => {
        await deps.kv.set(WORKSPACE_ID, value);
        return true;
      });
      if (ok) index.set(WORKSPACE_ID, { id: WORKSPACE_ID, domain: "workspace", bytes, usedAt: value.savedAt });
      return ok === true;
    },

    async dropWorkspace(): Promise<void> {
      index.delete(WORKSPACE_ID);
      await safe(() => deps.kv.del(WORKSPACE_ID));
    },

    async clearAll(): Promise<void> {
      dirty.clear();
      index.clear();
      try {
        await deps.kv.clear();
      } catch {
        // Ya no queda nada que podamos borrar.
      }
    },

    /** Para pruebas y diagnóstico. */
    stats(): { entries: number; bytes: number } {
      let bytes = 0;
      for (const row of index.values()) bytes += row.bytes;
      return { entries: index.size, bytes };
    },
  };
}

/** Nombre de la base IndexedDB de un usuario. El id se resume: no se ve en claro en las herramientas. */
export const CACHE_DB_PREFIX = "fanlink-cache-v1-";

export function cacheDbName(userId: string, agency = "default"): string {
  return `${CACHE_DB_PREFIX}${fnv1a(`${agency}\u0000${userId}`)}`;
}

export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Dos vueltas con semillas distintas para bajar colisiones entre usuarios.
  let second = 0x01000193;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    second ^= text.charCodeAt(i);
    second = Math.imul(second, 0x811c9dc5);
  }
  return `${(hash >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Borrado total (cerrar sesión o cambio de usuario): todas las bases `fanlink-cache-*`, la memoria
 * de la caché y las otras pestañas. Las dependencias se inyectan para poder probarlo.
 */
export async function wipeClientCache(deps: {
  listDbNames: () => Promise<string[]>;
  deleteDb: (name: string) => Promise<void>;
  clearMemory: () => void;
  closeOpen: () => Promise<void>;
  notifyTabs: () => void;
  removeLocal: () => void;
  keep?: string | null;
}): Promise<string[]> {
  deps.clearMemory();
  // Primero el aviso: las otras pestañas sueltan su conexión y el borrado no se queda bloqueado.
  deps.notifyTabs();
  await deps.closeOpen();
  const names = (await deps.listDbNames()).filter((name) => name.startsWith(CACHE_DB_PREFIX) && name !== deps.keep);
  const deleted: string[] = [];
  for (const name of names) {
    try {
      await deps.deleteDb(name);
      deleted.push(name);
    } catch {
      // Otra pestaña la tiene abierta: la cierra al recibir el aviso y la siguiente entrada la borra.
    }
  }
  deps.removeLocal();
  return deleted;
}
