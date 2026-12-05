import { foldText } from "./chat-find.ts";

/** Datos del fan en un hilo, para buscarlo en la lista de la creadora elegida. */
export type ChatFanSearchRow = {
  creatorId: string;
  fanName: string | null;
  fanHandle: string | null;
  nickname?: string | null;
};

function handleText(handle: string | null | undefined): string {
  return foldText((handle ?? "").replace(/^@+/, ""));
}

/** Quita un @ inicial para que «@juan» y «juan» encuentren lo mismo. */
export function foldFanQuery(query: string): string {
  return foldText(query.trim()).replace(/^@+/, "");
}

/** Nombre, apodo o @usuario, sin mayúsculas ni acentos. */
export function chatFanMatches(row: ChatFanSearchRow, query: string): boolean {
  const needle = foldFanQuery(query);
  if (!needle) return false;
  if (foldText(row.fanName ?? "").includes(needle)) return true;
  if (foldText(row.nickname ?? "").includes(needle)) return true;
  if (handleText(row.fanHandle).includes(needle)) return true;
  return false;
}

/**
 * Filtra los chats ya cargados de una sola creadora.
 * Si se pasa `creatorId`, nunca devuelve hilos de otra cuenta.
 */
export function filterChatFans<T extends ChatFanSearchRow>(
  threads: readonly T[],
  query: string,
  creatorId?: string | null,
): T[] {
  const scoped = creatorId ? threads.filter((thread) => thread.creatorId === creatorId) : [...threads];
  if (!foldFanQuery(query)) return scoped;
  return scoped.filter((thread) => chatFanMatches(thread, query));
}


/** Confirmado en el bundle OF 202611271546-053fafb120 (chats-list-b80f15b3 y módulo 204607). */
export const CHAT_SEARCH_MIN_CHARS = 3;
export const CHAT_SEARCH_LIMIT = 10;
export const CHAT_SEARCH_MAX_CHARS = 30;

/** El serializador de OnlyFans (Ye): encodeURIComponent más ! ' ( ) *. */
export function encodeChatSearchQuery(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16)}`);
}

/**
 * GET /api2/v2/chats de la lupa de la lista: limit, offset, skip_users=all, order=recent y query.
 * Null si el texto no llega al mínimo de 3 caracteres de OnlyFans.
 */
export function chatSearchPath(query: string, offset = 0): string | null {
  const text = query.trim().slice(0, CHAT_SEARCH_MAX_CHARS);
  if (text.length < CHAT_SEARCH_MIN_CHARS) return null;
  const off = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  return `/api2/v2/chats?limit=${CHAT_SEARCH_LIMIT}&offset=${off}&skip_users=all&order=recent&query=${encodeChatSearchQuery(text)}`;
}

export function canSearchChatsOnOnlyFans(query: string): boolean {
  return chatSearchPath(query) != null;
}

const HIT_FILL_KEYS = ["fanName", "fanHandle", "avatarUrl"] as const;

/**
 * Una fila guardada sin nombre ni @ (hilo viejo, sin ficha) no tapa los datos que OnlyFans acaba de devolver:
 * solo se rellenan los campos que la fila guardada tiene vacíos.
 */
function fillFromHit<T extends object>(stored: T, fromHit: T | null): T {
  if (!fromHit) return stored;
  const base = stored as Record<string, unknown>;
  const hit = fromHit as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of HIT_FILL_KEYS) {
    if (key in hit && !base[key] && hit[key]) patch[key] = hit[key];
  }
  return Object.keys(patch).length > 0 ? ({ ...stored, ...patch } as T) : stored;
}

/**
 * Junta los resultados locales con los de OnlyFans, sin mezclar creadoras ni repetir hilos.
 * Un hit de OnlyFans que no está en la bandeja cargada (fan antiguo) se añade con `build`;
 * sin `build`, se descarta como antes.
 */
export function mergeChatSearchHits<T extends { creatorId: string; threadKey: string }, R extends { creatorId: string; threadKey: string } = { creatorId: string; threadKey: string }>(
  local: readonly T[],
  remote: readonly R[],
  allThreads: readonly T[],
  creatorId: string | null,
  keep: (thread: T) => boolean = () => true,
  build?: (hit: R) => T | null,
): T[] {
  const listed = [...local];
  const keys = new Set(local.map((thread) => `${thread.creatorId}:${thread.threadKey}`));
  for (const hit of remote) {
    if (creatorId && hit.creatorId !== creatorId) continue;
    const key = `${hit.creatorId}:${hit.threadKey}`;
    if (keys.has(key)) continue;
    const stored = allThreads.find((thread) => thread.creatorId === hit.creatorId && thread.threadKey === hit.threadKey) ?? null;
    const full = stored ? fillFromHit(stored, build?.(hit) ?? null) : build?.(hit) ?? null;
    if (!full || !keep(full)) continue;
    keys.add(key);
    listed.push(full);
  }
  return listed;
}

/**
 * La respuesta de la búsqueda en OnlyFans solo vale si la creadora y la consulta escrita siguen siendo las
 * que se enviaron. Si el chatter siguió escribiendo o cambió de creadora, se descarta.
 */
export function searchResponseCurrent(sent: { creator: string; query: string }, now: { creator: string | null; query: string }): boolean {
  return sent.creator === now.creator && sent.query.trim() === now.query.trim();
}
