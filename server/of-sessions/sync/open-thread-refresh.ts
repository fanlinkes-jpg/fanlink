import type { ChatMessage } from "./chats.ts";

/**
 * Al abrir un hilo, el CRM pide a OnlyFans la página MÁS RECIENTE de esa
 * conversación (cursor nulo) y la guarda junto a lo que ya había. Así entran
 * los mensajes vengan de donde vengan: CRM, OnlyFans, Infloww o automáticos.
 *
 * No toca el cursor ni la marca `done` del histórico antiguo, no borra nada
 * (el guardado es un upsert por message_key) y no envía nada.
 */

/** Un mismo hilo no se vuelve a pedir antes de este tiempo. */
export const OPEN_THREAD_REFRESH_MIN_MS = 15_000;

export type OpenThreadPage = {
  messages: ChatMessage[];
  retryAfterMs: number;
  status: number | null;
  reason: string | null;
};

export type OpenThreadRefreshDeps = {
  now: () => number;
  /** Última petición por `creatorId:threadKey`. Compartido entre llamadas. */
  lastAt: Map<string, number>;
  minGapMs?: number;
  /** GET firmado de `/chats/{hilo}/messages` SIN `id=`: la página reciente. */
  fetchRecent: () => Promise<OpenThreadPage>;
  save: (messages: ChatMessage[]) => Promise<void>;
  onSessionRejected?: () => Promise<void>;
};

export type OpenThreadRefresh = {
  status: "saved" | "empty" | "recent" | "wait" | "failed";
  saved: number;
  retryAfterMs: number;
};

export async function refreshOpenThread(
  input: { creatorId: string; threadKey: string },
  deps: OpenThreadRefreshDeps,
): Promise<OpenThreadRefresh> {
  const key = `${input.creatorId}:${input.threadKey}`;
  const gap = deps.minGapMs ?? OPEN_THREAD_REFRESH_MIN_MS;
  const now = deps.now();
  const last = deps.lastAt.get(key);
  if (last != null && now - last < gap) return { status: "recent", saved: 0, retryAfterMs: 0 };
  // Se marca antes de pedir: dos aperturas seguidas no lanzan dos peticiones.
  deps.lastAt.set(key, now);
  let page: OpenThreadPage;
  try {
    page = await deps.fetchRecent();
  } catch {
    deps.lastAt.delete(key);
    return { status: "failed", saved: 0, retryAfterMs: 0 };
  }
  if (page.retryAfterMs > 0) return { status: "wait", saved: 0, retryAfterMs: page.retryAfterMs };
  if (page.status === 401 && deps.onSessionRejected) await deps.onSessionRejected();
  if (page.status !== 200) {
    if (page.status == null) deps.lastAt.delete(key);
    return { status: "failed", saved: 0, retryAfterMs: 0 };
  }
  const own = page.messages.filter((message) => message.threadKey === input.threadKey);
  if (own.length === 0) return { status: "empty", saved: 0, retryAfterMs: 0 };
  await deps.save(own);
  return { status: "saved", saved: own.length, retryAfterMs: 0 };
}
