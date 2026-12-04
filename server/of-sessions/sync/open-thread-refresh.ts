import type { ChatMessage } from "./chats.ts";
import { messageSignature } from "./chat-store.ts";

/**
 * Al abrir un hilo, el CRM pide a OnlyFans la página MÁS RECIENTE de esa
 * conversación (cursor nulo) y la guarda junto a lo que ya había. Así entran
 * los mensajes vengan de donde vengan: CRM, OnlyFans, Infloww o automáticos.
 *
 * Si desde lo último guardado llegaron más mensajes que una página, sigue
 * pidiendo páginas hacia atrás hasta enlazar con lo ya guardado. Con tope por
 * refresco: si se llega al tope (o una página falla) sin enlazar, se guarda lo
 * recogido y el cursor del hueco por hilo (`gap`), y los refrescos siguientes
 * siguen hacia atrás desde ese cursor hasta enlazar. Mientras haya hueco el
 * resultado lo dice (`gap: true`) y la pantalla avisa al chatter.
 *
 * No toca el cursor ni la marca `done` del histórico antiguo, no borra nada
 * (el guardado es un upsert por message_key) y no envía nada.
 */

/** Un mismo hilo no se vuelve a pedir antes de este tiempo, venga de la pestaña que venga. */
export const OPEN_THREAD_REFRESH_MIN_MS = 15_000;
/** Páginas hacia atrás por refresco (10 mensajes cada una). */
export const OPEN_THREAD_MAX_PAGES = 5;
/** Mensajes por página de OnlyFans. Una página llena sin `hasMore` no es el final del hilo. */
export const OPEN_THREAD_PAGE = 10;
/** Entradas del mapa de tiempos en memoria. */
export const OPEN_THREAD_MAP_LIMIT = 500;
/** Una entrada más vieja que esto se olvida. */
export const OPEN_THREAD_MAP_TTL_MS = 60 * 60_000;

/** Interruptor: FANLINK_OPEN_THREAD_REFRESH=0 (o off/false/no) apaga el refresco. Encendido por defecto. */
export function openThreadRefreshEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env.FANLINK_OPEN_THREAD_REFRESH ?? "").trim().toLowerCase();
  return !["0", "off", "false", "no"].includes(raw);
}

/** Solo la apertura del hilo la espera una persona. El refresco de 45 s y el cierre del hueco van de fondo y ceden. */
export function openThreadPriority(first: boolean | undefined): "ui" | "background" {
  return first === true ? "ui" : "background";
}

/** El hilo de OnlyFans es el id numérico del fan. Cualquier otra cosa cambiaría la ruta de la API. */
export function validOpenThreadKey(threadKey: string): boolean {
  return /^[0-9]{1,20}$/.test(threadKey);
}

export type OpenThreadPage = {
  messages: ChatMessage[];
  retryAfterMs: number;
  status: number | null;
  reason: string | null;
  /** Hay mensajes más antiguos que esta página. */
  hasMore?: boolean;
  /** Id del mensaje más antiguo de la página, para pedir la siguiente. */
  cursor?: string | null;
};

/** Cursor del hueco por hilo: el id desde el que seguir pidiendo hacia atrás. `null` = sin hueco. */
export type OpenThreadGapStore = {
  get: () => Promise<string | null>;
  set: (cursor: string | null) => Promise<void>;
};

export type OpenThreadRefreshDeps = {
  now: () => number;
  /** Última petición por `creatorId:threadKey`. Compartido entre llamadas y pestañas. */
  lastAt: Map<string, number>;
  /** Último momento en que entró algo nuevo por hilo. Compartido; lo lee la pantalla para recargar. */
  changedAt?: Map<string, number>;
  minGapMs?: number;
  maxPages?: number;
  /** GET firmado de `/chats/{hilo}/messages`. Sin cursor: la página reciente. */
  fetchPage: (cursor: string | null) => Promise<OpenThreadPage>;
  /** Firma de lo guardado para esas claves. Una clave ausente no está guardada. */
  stored: (keys: string[]) => Promise<Map<string, string>>;
  /** Si el hilo no tiene nada guardado no hay hueco que cerrar: basta la página reciente. */
  hasStored: () => Promise<boolean>;
  save: (messages: ChatMessage[]) => Promise<void>;
  /** Persistente: un reinicio del servidor no debe olvidar un hueco abierto. */
  gap: OpenThreadGapStore;
  onSessionRejected?: () => Promise<void>;
};

export type OpenThreadRefresh = {
  status: "saved" | "empty" | "recent" | "wait" | "failed";
  /** Mensajes NUEVOS o CAMBIADOS respecto a lo guardado. */
  saved: number;
  retryAfterMs: number;
  /** Último momento (ms) en que este servidor guardó algo nuevo de este hilo. */
  changedAt: number | null;
  /** Quedan mensajes por traer entre lo guardado y lo reciente: se sigue en el próximo refresco. */
  gap: boolean;
};

/** El id más antiguo de una página, para seguir hacia atrás si OnlyFans no da cursor. */
function oldestKey(messages: ChatMessage[]): string | null {
  let best: string | null = null;
  for (const message of messages) {
    if (!/^[0-9]+$/.test(message.messageKey)) continue;
    if (best == null || BigInt(message.messageKey) < BigInt(best)) best = message.messageKey;
  }
  return best;
}

/** Olvida entradas caducadas y, si aún sobran, las más antiguas. */
export function pruneTimes(map: Map<string, number>, now: number, limit = OPEN_THREAD_MAP_LIMIT, ttlMs = OPEN_THREAD_MAP_TTL_MS): void {
  if (map.size <= limit) return;
  for (const [key, at] of map) {
    if (now - at > ttlMs) map.delete(key);
  }
  for (const key of map.keys()) {
    if (map.size <= limit) break;
    map.delete(key);
  }
}

export async function refreshOpenThread(
  input: { creatorId: string; threadKey: string },
  deps: OpenThreadRefreshDeps,
): Promise<OpenThreadRefresh> {
  const key = `${input.creatorId}:${input.threadKey}`;
  const changedAt = () => deps.changedAt?.get(key) ?? null;
  const result = (status: OpenThreadRefresh["status"], saved = 0, retryAfterMs = 0, gap = false): OpenThreadRefresh => ({ status, saved, retryAfterMs, changedAt: changedAt(), gap });
  if (!validOpenThreadKey(input.threadKey)) return result("failed");
  const readGap = () => deps.gap.get().catch(() => null);
  const gapMs = deps.minGapMs ?? OPEN_THREAD_REFRESH_MIN_MS;
  const now = deps.now();
  const last = deps.lastAt.get(key);
  if (last != null && now - last < gapMs) return result("recent", 0, 0, (await readGap()) != null);
  // Se marca antes de pedir: dos aperturas seguidas (o dos pestañas) no lanzan dos peticiones.
  deps.lastAt.delete(key);
  deps.lastAt.set(key, now);
  pruneTimes(deps.lastAt, now);
  if (deps.changedAt) pruneTimes(deps.changedAt, now);
  const maxPages = Math.max(1, deps.maxPages ?? OPEN_THREAD_MAX_PAGES);
  const savedGap = await readGap();
  const collected = new Map<string, ChatMessage>();
  const known = new Map<string, string>();
  // Con un hueco abierto se sigue hacia atrás desde su cursor; si no, se empieza por la página reciente.
  let cursor: string | null = savedGap;
  let closed = false;
  let interrupted: OpenThreadRefresh | null = null;
  for (let index = 0; index < maxPages; index += 1) {
    let page: OpenThreadPage;
    try {
      page = await deps.fetchPage(cursor);
    } catch {
      deps.lastAt.delete(key);
      interrupted = result("failed");
      break;
    }
    if (page.retryAfterMs > 0) {
      interrupted = result("wait", 0, page.retryAfterMs);
      break;
    }
    if (page.status === 401 && deps.onSessionRejected) await deps.onSessionRejected();
    if (page.status !== 200) {
      if (page.status == null) deps.lastAt.delete(key);
      interrupted = result("failed");
      break;
    }
    const own = page.messages.filter((message) => message.threadKey === input.threadKey);
    for (const message of own) collected.set(message.messageKey, message);
    // Sin mensajes más antiguos: no queda nada por traer.
    if (own.length === 0) {
      closed = true;
      break;
    }
    const found = await deps.stored(own.map((message) => message.messageKey));
    for (const [messageKey, signature] of found) known.set(messageKey, signature);
    if (found.size > 0) {
      closed = true;
      break;
    }
    if (index === 0 && savedGap == null && !(await deps.hasStored())) {
      closed = true;
      break;
    }
    // OnlyFans no siempre manda `hasMore`: una página llena no es el final del hilo.
    const more = page.hasMore === true || own.length >= OPEN_THREAD_PAGE;
    const next = page.cursor ?? oldestKey(own);
    if (!more || !next || next === cursor) {
      closed = true;
      break;
    }
    cursor = next;
  }
  // Un fallo antes de recoger nada no cambia el hueco guardado.
  if (collected.size === 0) {
    if (interrupted) return { ...interrupted, gap: savedGap != null };
    if (closed && savedGap != null) await deps.gap.set(null);
    return result("empty", 0, 0, !closed && savedGap != null);
  }
  const changed = [...collected.values()].filter((message) => known.get(message.messageKey) !== messageSignature(message));
  if (changed.length > 0) {
    await deps.save(changed);
    deps.changedAt?.delete(key);
    deps.changedAt?.set(key, deps.now());
  }
  // Lo recogido ya está guardado: el hueco queda donde se quedó la última página buena.
  if (closed) {
    if (savedGap != null) await deps.gap.set(null);
  } else if (cursor !== savedGap) {
    await deps.gap.set(cursor);
  }
  const open = !closed;
  if (interrupted) return { ...interrupted, saved: changed.length, retryAfterMs: interrupted.retryAfterMs, changedAt: changedAt(), gap: open };
  return result(changed.length > 0 ? "saved" : "empty", changed.length, 0, open);
}
