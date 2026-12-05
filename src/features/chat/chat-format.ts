import { type CreatorChatList } from "@/lib/of-sessions";
import { chatSyncLabel, type ChatSyncInput } from "@/lib/chat-sync-label";
import { type MessageMenuAction } from "@/lib/message-actions";
import { rememberThreadMessages } from "@/lib/chat-history";

export function madridClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(11, 16);
  return new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/Madrid" }).format(date);
}

export type SearchHitRow = CreatorChatList["threads"][number];

/** Fila de bandeja para un hit de OnlyFans que no estaba cargado. Lo que la búsqueda no trae queda en null. */
export function threadFromSearchHit(hit: {
  creatorId: string;
  threadKey: string;
  fanKey: string | null;
  fanHandle: string | null;
  fanName: string | null;
  lastMessageAt: string | null;
  excerpt: string | null;
  unread: number | null;
  avatarUrl: string | null;
  online: boolean | null;
  lastSeenAt: string | null;
  spentCents: number | null;
}): SearchHitRow {
  return {
    creatorId: hit.creatorId,
    threadKey: hit.threadKey,
    fanKey: hit.fanKey,
    fanHandle: hit.fanHandle,
    fanName: hit.fanName,
    lastMessageAt: hit.lastMessageAt,
    excerpt: hit.excerpt,
    unread: hit.unread,
    lastFromFan: null,
    spentCents: hit.spentCents,
    subscribesCents: null,
    tipsCents: null,
    postsCents: null,
    messagesCents: null,
    avatarUrl: hit.avatarUrl,
    online: hit.online,
    lastSeenAt: hit.lastSeenAt,
    subPriceCents: null,
    subExpiresAt: null,
    renewAuto: null,
    lists: null,
  };
}

export function keepThread<T extends { messageKey: string; sentAt: string }>(
  current: Record<string, { done: boolean; messages: T[] }>,
  key: string,
  incoming: readonly T[],
  done: boolean | null,
): Record<string, { done: boolean; messages: T[] }> {
  const prev = current[key];
  const remembered = rememberThreadMessages(prev?.messages ?? [], incoming);
  const nextDone = done == null ? prev?.done === true : done;
  if (prev && !remembered.changed && prev.done === nextDone) return current;
  return { ...current, [key]: { done: nextDone, messages: remembered.messages } };
}

export function threadMark(creatorId: string, threadKey: string): string {
  return `${creatorId}:${threadKey}`;
}

export function messageActionToast(action: MessageMenuAction): string {
  if (action === "like") return "Me gusta enviado a OnlyFans.";
  if (action === "unlike") return "Me gusta quitado en OnlyFans.";
  if (action === "unsend") return "Mensaje anulado en OnlyFans.";
  if (action === "pin") return "Mensaje anclado en OnlyFans.";
  if (action === "unpin") return "Mensaje desanclado en OnlyFans.";
  if (action === "bookmark") return "Marcador guardado en OnlyFans.";
  if (action === "unbookmark") return "Marcador eliminado en OnlyFans.";
  if (action === "hide") return "Mensaje ocultado en OnlyFans.";
  if (action === "report") return "Reporte enviado a OnlyFans.";
  return "Hecho.";
}

export function languageLabelOf(code: string): string {
  return COMPOSER_LABELS[code] ?? code.toUpperCase();
}

export const COMPOSER_LABELS: Record<string, string> = { es: "español", en: "inglés", pt: "portugués", de: "alemán" };

export function draftPlain(node: HTMLElement): string {
  return node.innerText.replace(/\u00a0/g, " ").replace(/\n$/, "");
}

export function selectionOffsets(root: HTMLElement): { start: number; end: number } {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) {
    const length = draftPlain(root).length;
    return { start: length, end: length };
  }
  const range = selection.getRangeAt(0);
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { start, end: start + range.toString().length };
}

export function pendingCaption(item: { scheduledAt: string | null; authorName: string | null; status: "pending" | "error" | "sending"; stale?: boolean; errorReason: string | null }): string {
  if (item.status === "sending" && item.stale) return "Hay que resolver";
  if (item.status === "sending") return "Enviando…";
  if (item.status === "error" && item.errorReason === "no enviado") return "no enviado";
  if (item.status === "error") return `No se envió: ${item.errorReason ?? "No se envió"}`;
  if (item.scheduledAt) return `Pendiente · programado ${item.scheduledAt.slice(0, 16).replace("T", " ")} · ${item.authorName ?? "Sin datos"} · no enviado`;
  if (item.errorReason === "Pendiente de confirmar") return "Pendiente de confirmar";
  return "Pendiente · no enviado";
}

export function chatPhase(data: CreatorChatList | null, creatorId: string | null, running: boolean): ChatSyncInput {
  if (!data) return { hasSession: true, loginInProgress: false, status: null, reason: null, running: false };
  const accounts = data.accounts.filter((row) => creatorId == null || row.creatorId === creatorId);
  const metas = data.meta.filter((row) => creatorId == null || row.creatorId === creatorId);
  const account = accounts[0];
  const meta = metas.find((row) => row.status === "error") ?? metas.find((row) => row.status === "ok") ?? metas[0];
  const hasSession = accounts.some((row) => row.hasStorageState && row.status === "active");
  const loginInProgress = accounts.some((row) => row.loginInProgress);
  if (accounts.length > 1 && metas.some((row) => row.status === "ok")) {
    return { hasSession: true, loginInProgress: false, status: "ok", reason: null, running };
  }
  return {
    hasSession: accounts.length === 1 || creatorId != null
      ? Boolean(account?.hasStorageState && account?.status === "active")
      : hasSession,
    loginInProgress,
    status: meta?.status ?? null,
    reason: meta?.reason ?? null,
    running,
  };
}

export function syncPhaseLabel(phase: ChatSyncInput): string {
  return chatSyncLabel(phase);
}

export function syncAge(iso: string): string {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 1) return "Última sincronización: hace menos de 1 min";
  return `Última sincronización: hace ${mins} min`;
}
