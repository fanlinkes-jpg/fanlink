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
