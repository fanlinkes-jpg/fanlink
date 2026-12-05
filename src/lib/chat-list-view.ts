/**
 * Orden y filtros de la lista de chats (menú estilo Infloww). Todo se aplica sobre los chats que ya están cargados,
 * así que sigue valiendo cuando el scroll trae más. No toca la paginación.
 *
 * Qué viene de OnlyFans y qué no (cliente web, build 202611271546-053fafb120; sin probar en una cuenta real):
 * - Orden: la lista pide `order=recent` u `order=old`. El CRM de momento solo pide `recent` y ordena aquí lo cargado.
 * - «Ocultar silenciados» y «Ocultar creadoras» NO son parámetros de OnlyFans. Se deciden aquí con
 *   `isMutedNotifications` (del chat) y `withUser.isPerformer`, más el silencio propio del CRM.
 */

export type ChatListOrder = "newest" | "oldest";

export type ChatListView = {
  order: ChatListOrder;
  /** Oculta los chats con avisos silenciados (en OnlyFans o en el CRM). */
  hideMuted: boolean;
  /** Oculta los chats con otras creadoras. */
  hideCreators: boolean;
};

export const DEFAULT_CHAT_LIST_VIEW: ChatListView = { order: "newest", hideMuted: false, hideCreators: false };

export const CHAT_LIST_VIEW_KEY = "fanlink:chat-list-view";

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** Acepta cualquier cosa guardada: lo que no cuadra vuelve al valor de siempre. */
export function parseChatListView(raw: unknown): ChatListView {
  const source = typeof raw === "string" ? safeJson(raw) : raw;
  if (!source || typeof source !== "object" || Array.isArray(source)) return { ...DEFAULT_CHAT_LIST_VIEW };
  const record = source as Record<string, unknown>;
  return {
    order: record.order === "oldest" ? "oldest" : "newest",
    hideMuted: record.hideMuted === true,
    hideCreators: record.hideCreators === true,
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function readChatListView(storage: StorageLike | null): ChatListView {
  try {
    return parseChatListView(storage?.getItem(CHAT_LIST_VIEW_KEY) ?? null);
  } catch {
    return { ...DEFAULT_CHAT_LIST_VIEW };
  }
}

export function writeChatListView(storage: StorageLike | null, view: ChatListView): void {
  try {
    storage?.setItem(CHAT_LIST_VIEW_KEY, JSON.stringify(parseChatListView(view)));
  } catch {
    // Sin almacenamiento, la vista dura hasta cerrar la pestaña.
  }
}

/** Cuántos ajustes distintos del de siempre hay puestos. Sirve para el punto del botón. */
export function chatListViewChanges(view: ChatListView): number {
  return Number(view.order !== DEFAULT_CHAT_LIST_VIEW.order) + Number(view.hideMuted) + Number(view.hideCreators);
}

export type ChatListFilterFields = {
  /** `isMutedNotifications` de OnlyFans. Null o ausente: no se sabe, no cuenta como silenciado. */
  notificationsMuted?: boolean | null;
  /** `withUser.isPerformer`. Null o ausente: no se sabe, no cuenta como creadora. */
  withCreator?: boolean | null;
};

/** True si el chat se queda en la lista con este filtro. `mutedByCrm` es el silencio propio del CRM. */
export function chatListKeeps(thread: ChatListFilterFields, view: ChatListView, mutedByCrm = false): boolean {
  if (view.hideMuted && (thread.notificationsMuted === true || mutedByCrm)) return false;
  if (view.hideCreators && thread.withCreator === true) return false;
  return true;
}

/**
 * Chats que cuentan en las pastillas (Todos, Sin leer, Con propinas): los mismos que deja pasar el filtro del menú,
 * para que la cifra de cada pastilla sea la de la lista que se ve.
 */
export function threadsForCounts<T extends ChatListFilterFields>(threads: readonly T[], view: ChatListView, mutedByCrm: (thread: T) => boolean): T[] {
  return threads.filter((thread) => chatListKeeps(thread, view, mutedByCrm(thread)));
}

/**
 * `chatMessagesCount` de OnlyFans cuenta toda la cuenta y no sabe de nuestros filtros: con un filtro puesto no vale
 * para «Sin leer», y la pastilla cuenta los chats cargados que se ven.
 */
export function ofUnreadForView(view: ChatListView, ofUnread: number | null): number | null {
  return view.hideMuted || view.hideCreators ? null : ofUnread;
}
