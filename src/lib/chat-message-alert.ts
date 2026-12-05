/**
 * Mensajes nuevos de un fan en la bandeja: qué ids deben sonar.
 * La primera lista es la línea base (no avisa del historial). Al abrir un hilo
 * o cargar más chats, los mensajes ya conocidos o más antiguos que esa línea no suenan.
 * El id coincide con el de la campana (`m:` + creadora + messageKey) para no pitar dos veces.
 */
import { fanMessageAlertId, claimAlertIds } from "./alert-sound.ts";

export type ChatAlertThread = {
  creatorId: string;
  threadKey: string;
  fanKey?: string | null;
  lastMessageAt: string | null;
  lastFromFan: boolean | null;
};

export type ChatAlertMessage = {
  creatorId: string;
  threadKey: string;
  messageKey: string;
  fanKey: string | null;
  fromFan: boolean;
  sentAt: string;
};

export type ChatAlertSnapshot = {
  primed: boolean;
  primedAt: string;
  lastAt: Map<string, string>;
  seenKeys: Set<string>;
};

const SEEN_MAX = 500;

export function emptyChatAlertSnapshot(): ChatAlertSnapshot {
  return { primed: false, primedAt: "", lastAt: new Map(), seenKeys: new Set() };
}

function threadKey(creatorId: string, threadKeyValue: string): string {
  return `${creatorId}:${threadKeyValue}`;
}

function trimSeen(seen: Set<string>): void {
  if (seen.size <= SEEN_MAX) return;
  const extra = seen.size - SEEN_MAX;
  let dropped = 0;
  for (const key of seen) {
    seen.delete(key);
    if (++dropped >= extra) break;
  }
}

/** Ids nuevos de mensajes entrantes de un fan. Mutates `snap`. */
export function incomingFanMessageAlertIds(
  snap: ChatAlertSnapshot,
  list: { threads: readonly ChatAlertThread[]; messages: readonly ChatAlertMessage[] },
  muted: (row: { creatorId: string; threadKey: string; fanKey: string | null }) => boolean,
): string[] {
  const ids: string[] = [];
  const nextLast = new Map<string, string>();
  for (const thread of list.threads) {
    if (thread.lastMessageAt) nextLast.set(threadKey(thread.creatorId, thread.threadKey), thread.lastMessageAt);
  }

  for (const message of list.messages) {
    const id = fanMessageAlertId(message.creatorId, message.messageKey);
    if (snap.seenKeys.has(id)) continue;
    snap.seenKeys.add(id);
    if (!message.fromFan) continue;
    if (!snap.primed) continue;
    const prevAt = snap.lastAt.get(threadKey(message.creatorId, message.threadKey));
    const cutoff = prevAt || snap.primedAt;
    if (cutoff && message.sentAt <= cutoff) continue;
    const claimed = claimAlertIds([id]);
    if (muted(message) || claimed.length === 0) continue;
    ids.push(id);
  }

  trimSeen(snap.seenKeys);
  if (!snap.primed) {
    let max = "";
    for (const at of nextLast.values()) if (at > max) max = at;
    snap.primed = true;
    snap.primedAt = max;
  }
  snap.lastAt = nextLast;
  return ids;
}
