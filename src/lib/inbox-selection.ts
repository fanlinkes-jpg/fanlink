import { useCallback, useEffect, useRef, useState } from "react";

/** La conversación tiene que seguir a la vista este tiempo antes de marcarla. */
export const MARK_SEEN_MS = 800;

export type InboxThread = {
  id: string;
  unread: number | null;
  lastMessageAt: string | null;
};

/**
 * Si el hilo elegido ya no está (cambió la creadora), pasa al primero de la lista nueva.
 * Sin hilos, no queda ninguno seleccionado.
 */
export function nextInboxSelection(input: {
  selectedId: string | null;
  threadIds: readonly string[];
  firstId: string | null;
}): string | null {
  if (input.selectedId && input.threadIds.includes(input.selectedId)) return input.selectedId;
  return input.firstId;
}

/**
 * Orden de la bandeja: los chats fijados arriba (el último fijado primero) y el resto por mensaje.
 * `newest` (por defecto) pone el más reciente arriba; `oldest`, el más antiguo. Sin fecha va siempre al final.
 */
export function inboxByRecent<T extends { lastMessageAt: string | null }>(
  threads: readonly T[],
  pinnedAt?: (thread: T) => string | null,
  order: "newest" | "oldest" = "newest",
): T[] {
  const recent = (left: T, right: T) => {
    const a = left.lastMessageAt ?? "";
    const b = right.lastMessageAt ?? "";
    if (order === "oldest") {
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b);
    }
    return b.localeCompare(a);
  };
  if (!pinnedAt) return [...threads].sort(recent);
  return [...threads].sort((left, right) => {
    const a = pinnedAt(left);
    const b = pinnedAt(right);
    if (a && b) return b.localeCompare(a) || recent(left, right);
    if (a) return -1;
    if (b) return 1;
    return recent(left, right);
  });
}

export function arrowIgnored(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown };
  const tag = node.tagName ?? "";
  if (tag === "INPUT" || tag === "TEXTAREA" || node.isContentEditable) return true;
  return typeof node.closest === "function" && node.closest("input, textarea, [contenteditable], [role='textbox']") != null;
}

function pageIsVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function unreadGrew(previous: number | null, next: number | null): boolean {
  if (next == null || next === 0) return false;
  if (previous == null) return true;
  return next > previous;
}

/**
 * La primera conversación se elige una vez. Un mensaje nuevo arriba no la cambia.
 * El hilo elegido sigue en la lista aunque la pastilla ya no lo incluya.
 * Marcar leído espera MARK_SEEN_MS con la pestaña visible, fuera del lector de la cuenta.
 */
export function useInboxSelection<T extends InboxThread>(input: {
  threads: readonly T[];
  matches: (thread: T) => boolean;
  hidden: (thread: T) => boolean;
  showHidden: boolean;
  onMark: (thread: T) => void;
  seenMs?: number;
  /** Hora en que se fijó el chat. Los fijados van arriba. */
  pinnedAt?: (thread: T) => string | null;
  /** Orden de la lista. Por defecto, el más reciente primero. */
  order?: "newest" | "oldest";
}): {
  selected: T | null;
  visible: T[];
  choose: (thread: { id: string }) => void;
  onArrow: (event: { key: string; target: EventTarget | null; preventDefault: () => void }) => void;
} {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pinned = useRef(false);
  const explicitId = useRef<string | null>(null);
  const marked = useRef<{ id: string; unread: number | null } | null>(null);
  const onMark = useRef(input.onMark);
  onMark.current = input.onMark;
  const seenMs = input.seenMs ?? MARK_SEEN_MS;
  const sorted = inboxByRecent(input.threads, input.pinnedAt, input.order);
  const visible = sorted.filter((thread) => {
    const selected = thread.id === selectedId;
    if (!input.matches(thread) && !selected) return false;
    if (input.hidden(thread) && !input.showHidden && !selected) return false;
    return true;
  });
  const selected = input.threads.find((thread) => thread.id === selectedId) ?? null;
  // Con «más antiguos primero» no se abre solo el chat más viejo: la primera apertura sigue el orden de siempre.
  const opening = input.order === "oldest" ? inboxByRecent(input.threads, input.pinnedAt) : sorted;
  const firstId = opening.find((thread) => input.matches(thread) && (input.showHidden || !input.hidden(thread)))?.id ?? null;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    if (pinned.current || !firstId) return;
    pinned.current = true;
    setSelectedId(firstId);
  }, [firstId]);

  const threadIds = input.threads.map((thread) => thread.id).join("\0");
  useEffect(() => {
    const next = nextInboxSelection({
      selectedId,
      threadIds: threadIds ? threadIds.split("\0") : [],
      firstId,
    });
    if (next === selectedId) return;
    pinned.current = true;
    setSelectedId(next);
  }, [selectedId, threadIds, firstId]);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    const current = selectedRef.current;
    if (!current || current.unread === 0) return;
    if (explicitId.current !== current.id) return;
    const seen = marked.current;
    if (seen && seen.id === current.id && !unreadGrew(seen.unread, current.unread)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (!pageIsVisible()) return;
      timer = setTimeout(() => {
        timer = undefined;
        const latest = selectedRef.current;
        if (!latest || latest.id !== current.id || !pageIsVisible()) return;
        marked.current = { id: latest.id, unread: latest.unread };
        onMark.current(latest);
      }, seenMs);
    };
    arm();
    const onVisibility = () => arm();
    document.addEventListener?.("visibilitychange", onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener?.("visibilitychange", onVisibility);
    };
  }, [selected?.id, selected?.unread, seenMs]);

  const choose = useCallback((thread: { id: string }) => {
    pinned.current = true;
    explicitId.current = thread.id;
    setSelectedId(thread.id);
  }, []);

  const onArrow = useCallback((event: { key: string; target: EventTarget | null; preventDefault: () => void }) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (arrowIgnored(event.target)) return;
    const rows = visibleRef.current;
    const index = rows.findIndex((thread) => thread.id === selectedId);
    const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    pinned.current = true;
    explicitId.current = next.id;
    setSelectedId(next.id);
  }, [selectedId]);

  return { selected, visible, choose, onArrow };
}
