/**
 * Chats ocultos y silenciados de este navegador, por persona. Antes la clave no llevaba usuario
 * y dos personas en el mismo equipo compartían la lista.
 */
export type ChatMarks = { hidden: string[]; muted: string[] };

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

/** Clave antigua, sin usuario. Se lee una vez para no perder lo marcado y se borra. */
export const LEGACY_CHAT_MARKS_KEY = "fanlink.chat.marks";

export function chatMarksKey(userId: string): string {
  return `${LEGACY_CHAT_MARKS_KEY}:${userId}`;
}

function parse(raw: string | null): ChatMarks | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { hidden?: unknown; muted?: unknown };
    const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
    return { hidden: list(parsed.hidden), muted: list(parsed.muted) };
  } catch {
    return null;
  }
}

/**
 * Lo marcado por esta persona. Sin usuario (sesión aún resolviendo) no se lee nada.
 * La lista antigua sin usuario pasa a la primera persona que abre los chats y desaparece.
 */
export function readChatMarks(storage: StorageLike | null, userId: string | null | undefined): ChatMarks {
  const empty = { hidden: [], muted: [] };
  if (!storage || !userId) return empty;
  try {
    const own = parse(storage.getItem(chatMarksKey(userId)));
    if (own) return own;
    const legacy = parse(storage.getItem(LEGACY_CHAT_MARKS_KEY));
    if (!legacy) return empty;
    storage.setItem(chatMarksKey(userId), JSON.stringify(legacy));
    storage.removeItem(LEGACY_CHAT_MARKS_KEY);
    return legacy;
  } catch {
    return empty;
  }
}

export function writeChatMarks(storage: StorageLike | null, userId: string | null | undefined, marks: ChatMarks): void {
  if (!storage || !userId) return;
  try {
    storage.setItem(chatMarksKey(userId), JSON.stringify(marks));
  } catch {
    // Almacenamiento lleno o bloqueado: la marca vale para esta sesión.
  }
}
