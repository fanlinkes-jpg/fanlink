/**
 * Qué se guarda en el navegador, recortado cómo y cuánto. Puro: sin IndexedDB ni React, para poder probarlo.
 *
 * Reglas fijas:
 * - El servidor es la fuente de verdad. Lo guardado solo sirve para pintar al instante y siempre se revalida.
 * - Nunca: sesiones ni cookies de OnlyFans, tokens, contraseñas, proxys, buscador, cola de salida (pending),
 *   puertas de envío, binarios ni la lista completa de fans.
 */
import type { ChatFanCard } from "./chat-fan-cards.ts";
import { domainOf, isChatDomain, type CacheDomain, type CacheKey } from "./cache-keys.ts";
import type { CreatorChatList, CreatorSessionView } from "./of-sessions.ts";

/** Sube este número al cambiar la forma de algo persistido: lo viejo se descarta solo. */
export const CACHE_SCHEMA = 1;

export const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type CacheLimits = {
  /** Hilos guardados por creadora en la bandeja. */
  inboxThreadsPerCreator: number;
  /** Mensajes guardados por hilo. */
  threadMessages: number;
  /** Máximo de entradas por dominio (LRU dentro del dominio). */
  perDomain: Record<CacheDomain, number>;
  /** Pagos y propinas guardados por ficha de fan. */
  fanCardEvents: number;
  /** Ítems y carpetas por vista de bóveda. */
  vaultItems: number;
  vaultLists: number;
  /** Una entrada más grande que esto no se guarda. */
  entryMaxBytes: number;
  /** Total en disco; al pasarlo se expulsan las entradas más viejas (LRU) hasta el 80 %. */
  totalMaxBytes: number;
  /** Snapshot del espacio compartido. */
  workspaceMaxBytes: number;
};

const MB = 1024 * 1024;

export const MOBILE_LIMITS: CacheLimits = {
  inboxThreadsPerCreator: 40,
  threadMessages: 30,
  perDomain: { sessions: 1, inbox: 1, thread: 20, fanCard: 200, vaultMirror: 8 },
  fanCardEvents: 20,
  vaultItems: 200,
  vaultLists: 150,
  entryMaxBytes: 512 * 1024,
  totalMaxBytes: 4 * MB,
  workspaceMaxBytes: 1.5 * MB,
};

export const DESKTOP_LIMITS: CacheLimits = {
  inboxThreadsPerCreator: 80,
  threadMessages: 50,
  perDomain: { sessions: 1, inbox: 1, thread: 60, fanCard: 600, vaultMirror: 24 },
  fanCardEvents: 40,
  vaultItems: 400,
  vaultLists: 300,
  entryMaxBytes: 1 * MB,
  totalMaxBytes: 16 * MB,
  workspaceMaxBytes: 3 * MB,
};

/** Móvil por defecto: si no se sabe, se elige el tope pequeño. Con poca cuota libre, la mitad. */
export function cacheLimitsFor(input: { mobile: boolean; quotaBytes?: number | null; usageBytes?: number | null }): CacheLimits {
  const base = input.mobile ? MOBILE_LIMITS : DESKTOP_LIMITS;
  const quota = input.quotaBytes ?? null;
  const usage = input.usageBytes ?? 0;
  if (quota != null && quota > 0) {
    const free = quota - usage;
    if (usage / quota > 0.8 || free < base.totalMaxBytes * 4) {
      return { ...base, totalMaxBytes: Math.floor(base.totalMaxBytes / 2), workspaceMaxBytes: Math.floor(base.workspaceMaxBytes / 2) };
    }
  }
  return base;
}

export type SlimOptions = { saveChats: boolean; limits: CacheLimits };

type ThreadPage = { done: boolean; messages: CreatorChatList["messages"] };

/**
 * Copia recortada para disco, o `undefined` si esa clave no se guarda.
 * Las entradas restauradas llevan `cacheRestored: true` para que la UI no las trate como dato fresco.
 */
export function slimForPersist(key: CacheKey, data: unknown, options: SlimOptions): unknown {
  const domain = domainOf(key);
  if (!domain || data == null || typeof data !== "object") return undefined;
  if (isChatDomain(domain) && !options.saveChats) return undefined;
  const limits = options.limits;
  switch (domain) {
    case "sessions":
      return Array.isArray(data) ? (data as CreatorSessionView[]).map(slimSession) : undefined;
    case "inbox":
      return slimInbox(data as CreatorChatList, limits);
    case "thread":
      return slimThread(data as ThreadPage, limits);
    case "fanCard":
      return slimFanCard(data as ChatFanCard, limits);
    case "vaultMirror":
      return slimVault(data as VaultMirrorLike, limits);
  }
}

/** Estado de la sesión sin nada que señale al proxy, a la cuenta de OnlyFans por dentro ni a URLs del CDN. */
export function slimSession(view: CreatorSessionView): CreatorSessionView {
  return {
    creatorId: view.creatorId,
    accountId: view.accountId,
    label: view.label,
    status: view.status,
    loginInProgress: view.loginInProgress,
    sessionRejected: view.sessionRejected,
    hasStorageState: view.hasStorageState,
    connection: view.connection,
    identityState: view.identityState,
    identityLabel: view.identityLabel,
    identityHandle: view.identityHandle,
    identityName: view.identityName,
    identityUserId: null,
    avatarUrl: null,
    identityCheckedAt: view.identityCheckedAt,
    identityReason: null,
    readsBlocked: view.readsBlocked,
    lastCheckedAt: view.lastCheckedAt,
    lastError: null,
    proxyLabel: null,
  };
}

/**
 * Bandeja: últimos N hilos por creadora, sin mensajes (los hilos se revalidan aparte y así nunca se
 * mezcla un mensaje viejo con uno nuevo), sin cola de salida, sin URLs del CDN y sin datos de perfil
 * que no hacen falta para pintar la lista.
 */
export function slimInbox(list: CreatorChatList, limits: CacheLimits): CreatorChatList & { cacheRestored: true } {
  const byCreator = new Map<string, CreatorChatList["threads"]>();
  for (const thread of list.threads ?? []) {
    const rows = byCreator.get(thread.creatorId) ?? [];
    rows.push(thread);
    byCreator.set(thread.creatorId, rows);
  }
  const threads: CreatorChatList["threads"] = [];
  for (const rows of byCreator.values()) {
    rows.sort((a, b) => (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""));
    for (const thread of rows.slice(0, limits.inboxThreadsPerCreator)) threads.push({ ...thread, avatarUrl: null });
  }
  const kept = new Set(threads.map((thread) => `${thread.creatorId}\u0000${thread.fanKey ?? ""}`));
  const keep = (creatorId: string, fanKey: string) => kept.has(`${creatorId}\u0000${fanKey}`);
  return {
    runningCreatorIds: [],
    ofChatUnread: list.ofChatUnread,
    threads,
    messages: [],
    meta: list.meta ?? [],
    pending: [],
    notes: [],
    flags: (list.flags ?? []).filter((flag) => keep(flag.creatorId, flag.fanKey)),
    profiles: (list.profiles ?? []).filter((profile) => keep(profile.creatorId, profile.fanKey)).map((profile) => ({
      creatorId: profile.creatorId,
      fanKey: profile.fanKey,
      nickname: profile.nickname,
      birthday: null,
      timezone: null,
      source: null,
      salaryCents: null,
      lastPayDate: null,
    })),
    accounts: list.accounts ?? [],
    sessionNotices: list.sessionNotices ?? [],
    cacheRestored: true,
  };
}

/** Hilo: los últimos M mensajes, sin URLs de medios (se piden por el proxy al revalidar). */
export function slimThread(page: ThreadPage, limits: CacheLimits): ThreadPage & { cacheRestored: true } {
  const all = [...(page.messages ?? [])].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
  const last = all.slice(-limits.threadMessages);
  return {
    done: page.done === true && last.length === all.length,
    messages: last.map((message) => ({
      ...message,
      mediaPreview: null,
      media: message.media
        ? message.media.map((item) => ({ ...item, preview: null, full: null }))
        : null,
    })),
    cacheRestored: true,
  };
}

export function slimFanCard(card: ChatFanCard, limits: CacheLimits): ChatFanCard {
  const recent = <T extends { occurredAt: string }>(rows: readonly T[] | null | undefined) =>
    [...(rows ?? [])].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, limits.fanCardEvents);
  return {
    creatorId: card.creatorId,
    fanKey: card.fanKey,
    status: card.status,
    subscribedAt: card.subscribedAt,
    expiresAt: card.expiresAt,
    renewAuto: card.renewAuto,
    spentCents: card.spentCents,
    tips: recent(card.tips),
    purchases: recent(card.purchases),
  };
}

type VaultMirrorLike = {
  chatterId?: string;
  restored?: boolean;
  notice?: string | null;
  lists?: Array<Record<string, unknown> & { covers?: unknown[] }>;
  items?: Array<Record<string, unknown>>;
  query?: unknown;
  error?: string;
};

/** Bóveda: solo metadatos (títulos, carpetas, contadores). Sin historial por fan ni binarios. */
export function slimVault(view: VaultMirrorLike, limits: CacheLimits): VaultMirrorLike & { cacheRestored: true } {
  return {
    chatterId: "",
    restored: view.restored === true,
    notice: view.notice ?? null,
    lists: (view.lists ?? []).slice(0, limits.vaultLists).map((list) => ({ ...list, covers: (list.covers ?? []).slice(0, 4) })),
    items: (view.items ?? []).slice(0, limits.vaultItems).map((item) => ({ ...item, history: [] })),
    query: view.query,
    cacheRestored: true,
  };
}

const SENSITIVE_KEY = /cookie|token|passw|secret|authorization|storagestate|bctokensha|proxy|sess(ion)?key|x-bc|signature/i;
const SENSITIVE_VALUE = /(Key-Pair-Id=|Signature=|Policy=|X-Amz-Signature|set-cookie|bearer\s+[a-z0-9._-]{12,}|sess=)/i;
/**
 * Rutas de lo que parece sensible en un valor que va a disco. Vacío = limpio.
 * Una entrada con algo aquí no se guarda (segunda barrera además de los recortes).
 */
export function findSensitive(value: unknown, path = "$", out: string[] = [], depth = 0): string[] {
  if (depth > 12 || out.length > 20) return out;
  if (typeof value === "string") {
    if (SENSITIVE_VALUE.test(value)) out.push(path);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    value.forEach((item, index) => findSensitive(item, `${path}[${index}]`, out, depth + 1));
    return out;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) {
      // Un nombre sensible vacío o un sí/no (p. ej. `proxyLabel: null`, `hasStorageState: true`) no guarda nada.
      const empty = item == null || item === "" || typeof item === "boolean";
      if (!empty) out.push(`${path}.${key}`);
      continue;
    }
    findSensitive(item, `${path}.${key}`, out, depth + 1);
  }
  return out;
}

export type IndexRow = { id: string; domain: CacheDomain | "workspace"; bytes: number; usedAt: number };

/**
 * Qué borrar para respetar los topes: primero el máximo por dominio (se quedan las más recientes),
 * luego el total (LRU por `usedAt`) hasta bajar al 80 %. El snapshot del espacio no cuenta en el LRU.
 */
export function planEviction(rows: readonly IndexRow[], limits: CacheLimits): string[] {
  const drop = new Set<string>();
  const byDomain = new Map<string, IndexRow[]>();
  for (const row of rows) {
    if (row.domain === "workspace") continue;
    const list = byDomain.get(row.domain) ?? [];
    list.push(row);
    byDomain.set(row.domain, list);
  }
  for (const [domain, list] of byDomain) {
    const cap = limits.perDomain[domain as CacheDomain] ?? 0;
    list.sort((a, b) => b.usedAt - a.usedAt);
    for (const row of list.slice(cap)) drop.add(row.id);
  }
  // La copia del espacio tiene su propio tope (workspaceMaxBytes) y no entra en la cuenta del total.
  const alive = rows.filter((row) => row.domain !== "workspace" && !drop.has(row.id));
  let total = alive.reduce((sum, row) => sum + row.bytes, 0);
  if (total > limits.totalMaxBytes) {
    const target = limits.totalMaxBytes * 0.8;
    const lru = [...alive].sort((a, b) => a.usedAt - b.usedAt);
    for (const row of lru) {
      if (total <= target) break;
      drop.add(row.id);
      total -= row.bytes;
    }
  }
  return [...drop];
}

/** Tamaño aproximado en bytes (UTF-16 → se cuenta 1 por carácter; basta para topes). */
/**
 * Copia sin nada sensible: lo que cuelga de una clave sensible pasa a "" (texto) o null, y un texto con
 * pinta de URL firmada o cabecera pasa a "". Solo para copias de pintado que el servidor sustituye al llegar.
 */
export function scrubSensitive<T>(value: T, depth = 0): T {
  if (depth > 14) return null as T;
  if (typeof value === "string") return (SENSITIVE_VALUE.test(value) ? "" : value) as T;
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => scrubSensitive(item, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) out[key] = typeof item === "string" ? "" : typeof item === "boolean" ? item : null;
    else out[key] = scrubSensitive(item, depth + 1);
  }
  return out as T;
}

/** Campos del espacio compartido que se sueltan, en este orden, si la copia no cabe en el tope. */
const WORKSPACE_DROP_ORDER = ["history", "messages", "fans"] as const;

/**
 * Copia del espacio compartido para pintar al abrir (sin Splash). Sin proxies ni URLs firmadas; sin fans ni
 * mensajes si el dispositivo no guarda chats; y si no cabe, sin historial, mensajes y fans. `null` = no guardar.
 */
export function slimWorkspace(
  state: Record<string, unknown>,
  options: { saveChats: boolean; maxBytes: number },
): Record<string, unknown> | null {
  let out = scrubSensitive(state);
  if (!options.saveChats) out = { ...out, fans: [], messages: [] };
  for (const field of WORKSPACE_DROP_ORDER) {
    if (approxBytes(out) <= options.maxBytes) break;
    out = { ...out, [field]: [] };
  }
  return approxBytes(out) <= options.maxBytes && findSensitive(out).length === 0 ? out : null;
}

export function approxBytes(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
