/**
 * Claves de la caché del navegador (TanStack Query + IndexedDB).
 * La base es por usuario: el id de usuario no va en las claves. El id de creadora sí,
 * para poder borrar por creadora y para que un cambio en una no reescriba las demás.
 */
export type CacheKey = readonly unknown[];

export const cacheKeys = {
  creatorSessions: () => ["creators", "sessions"] as const,
  creatorReads: (scope: "dashboard" | "chat") => ["creators", "reads", scope] as const,
  chatsInbox: () => ["chats", "inbox"] as const,
  chatThread: (creatorId: string, threadKey: string) => ["chats", "thread", creatorId, threadKey] as const,
  fanCard: (creatorId: string, fanKey: string) => ["fans", "card", creatorId, fanKey] as const,
  /** Lote visible de fichas (solo memoria). Cada ficha se guarda además en su propia clave `fanCard`. */
  fanCardsBatch: (signature: string) => ["fans", "batch", signature] as const,
  noticeBadges: (creatorIds: readonly string[]) => ["notices", "badges", ...creatorIds] as const,
  vaultMirror: (creatorId: string, fanKey: string | null, folderId: string | null, layout: string) =>
    ["vault", "mirror", creatorId, fanKey ?? "", folderId ?? "", layout] as const,
};

/** Lo único que puede ir a disco. Todo lo demás vive solo en memoria. */
export type CacheDomain = "sessions" | "inbox" | "thread" | "fanCard" | "vaultMirror";

export function domainOf(key: CacheKey): CacheDomain | null {
  const [a, b] = key;
  if (a === "creators" && b === "sessions" && key.length === 2) return "sessions";
  if (a === "chats" && b === "inbox" && key.length === 2) return "inbox";
  if (a === "chats" && b === "thread" && key.length === 4) return "thread";
  if (a === "fans" && b === "card" && key.length === 4) return "fanCard";
  if (a === "vault" && b === "mirror" && key.length === 6) return "vaultMirror";
  return null;
}

/** Dominios con texto de conversaciones o datos de fans: dependen del interruptor del dispositivo. */
export function isChatDomain(domain: CacheDomain): boolean {
  return domain === "inbox" || domain === "thread" || domain === "fanCard";
}

/** Creadora de una clave, si la lleva. */
export function creatorOfKey(key: CacheKey): string | null {
  const domain = domainOf(key);
  if (domain === "thread" || domain === "fanCard" || domain === "vaultMirror") {
    return typeof key[2] === "string" ? key[2] : null;
  }
  return null;
}

/** Id estable en disco. Las claves solo llevan textos, así que JSON es determinista. */
export function persistId(key: CacheKey): string {
  return `q:${JSON.stringify(key)}`;
}
