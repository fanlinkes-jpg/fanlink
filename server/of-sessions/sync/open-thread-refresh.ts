import type { ChatMessage } from "./chats.ts";
import { messageSignature } from "./chat-store.ts";

/**
 * Al abrir un hilo, el CRM pide a OnlyFans la página MÁS RECIENTE de esa
 * conversación (cursor nulo) y la guarda junto a lo que ya había. Así entran
 * los mensajes vengan de donde vengan: CRM, OnlyFans, Infloww o automáticos.
 *
 * Si desde lo último guardado llegaron más mensajes que una página, sigue
 * pidiendo páginas hacia atrás hasta llegar al top ya enlazado (`linked_top`):
 * el mensaje más nuevo de la historia continua que ya estaba guardada, no un
 * mensaje suelto reciente (por ejemplo un 120 aislado sobre un 1..60).
 * Con tope por refresco: si se llega al tope (o una página falla) sin enlazar,
 * se guarda lo recogido y el hueco (`cursor` hacia `linked_top`, y si hace
 * falta `upper_cursor` para lo que llegó arriba). Los refrescos siguientes
 * piden primero la página reciente y después el hueco. Mientras haya hueco
 * el resultado lo dice (`gap: true`) y la pantalla avisa al chatter.
 *
 * No toca el cursor ni la marca `done` del histórico antiguo, no borra nada
 * (el guardado es un upsert por message_key) y no envía nada.
 * Un mensaje viejo o una página del hueco no genera aviso; solo la página
 * reciente, y solo si el `sent_at` es reciente.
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
/** Solo se avisa de un mensaje del fan en la página reciente si su sent_at no es más viejo que esto. */
export const OPEN_THREAD_ALERT_MAX_AGE_MS = 15 * 60_000;
// El texto y el aviso viven en un módulo sin imports porque los usa el navegador (real-chats.tsx):
// importar este fichero desde allí arrastraría chat-store, live/debug y, con ellos, playwright al bundle del cliente.
export { OPEN_THREAD_GAP_NOTICE, openThreadGapBanner } from "./open-thread-banner.ts";

/** Interruptor: FANLINK_OPEN_THREAD_REFRESH=0 (o off/false/no) apaga el refresco. Encendido por defecto. */
export function openThreadRefreshEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env.FANLINK_OPEN_THREAD_REFRESH ?? "").trim().toLowerCase();
  return !["0", "off", "false", "no"].includes(raw);
}

/** Solo la apertura del hilo la espera una persona. El refresco de 45 s y el cierre del hueco van de fondo y ceden. */
export function openThreadPriority(first: boolean | undefined): "ui" | "background" {
  return first === true ? "ui" : "background";
}

/**
 * Páginas por refresco. La apertura (`first`) la espera una persona y cada página cuesta ≥ 1,5 s de hueco por cuenta
 * más la llamada (~1,4 s): pide solo la reciente y el hueco se cierra de fondo (los refrescos siguientes ya lo hacen,
 * con `OPEN_THREAD_MAX_PAGES`). FANLINK_OPEN_THREAD_UI_PAGES=N cambia ese tope (1..OPEN_THREAD_MAX_PAGES).
 */
export const OPEN_THREAD_UI_PAGES = 1;
export function openThreadMaxPages(first: boolean | undefined, env: Record<string, string | undefined> = process.env): number {
  if (first !== true) return OPEN_THREAD_MAX_PAGES;
  const raw = Number.parseInt((env.FANLINK_OPEN_THREAD_UI_PAGES ?? "").trim(), 10);
  if (!Number.isFinite(raw) || raw < 1) return OPEN_THREAD_UI_PAGES;
  return Math.min(raw, OPEN_THREAD_MAX_PAGES);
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

/** Hueco persistido: `cursor` hacia `linkedTop`; `upperCursor` si llegaron mensajes más nuevos mientras se rellenaba. */
export type OpenThreadGap = {
  cursor: string;
  linkedTop: string | null;
  upperCursor?: string | null;
};

export type OpenThreadGapStore = {
  get: () => Promise<OpenThreadGap | null>;
  set: (gap: OpenThreadGap | null) => Promise<void>;
};

export type OpenThreadRefreshDeps = {
  now: () => number;
  /** Última petición por `creatorId:threadKey`. Compartido entre llamadas y pestañas. */
  lastAt: Map<string, number>;
  /** Último momento en que entró algo nuevo por hilo. Compartido; lo lee la pantalla para recargar. */
  changedAt?: Map<string, number>;
  /** Promesa en curso por hilo: dos refrescos a la vez comparten la misma. */
  inflight?: Map<string, Promise<OpenThreadRefresh>>;
  minGapMs?: number;
  maxPages?: number;
  /** GET firmado de `/chats/{hilo}/messages`. Sin cursor: la página reciente. */
  fetchPage: (cursor: string | null) => Promise<OpenThreadPage>;
  /** Firma de lo guardado para esas claves. Una clave ausente no está guardada. */
  stored: (keys: string[]) => Promise<Map<string, string>>;
  /** Si el hilo no tiene nada guardado no hay hueco que cerrar: basta la página reciente. */
  hasStored: () => Promise<boolean>;
  /** Mensaje guardado más nuevo del hilo que es estrictamente más antiguo que `below`. */
  storedTopBelow: (below: string) => Promise<string | null>;
  /**
   * `recent` es la primera página (la más nueva): puede avisar si el sent_at es reciente.
   * `gap` son las páginas hacia atrás: no avisan.
   */
  save: (messages: ChatMessage[], source: "recent" | "gap") => Promise<void>;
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

export function numericMessageKey(key: string): bigint | null {
  return /^[0-9]+$/.test(key) ? BigInt(key) : null;
}

/** a < b para ids numéricos; si no, comparación de texto. */
export function keyLessThan(a: string, b: string): boolean {
  const left = numericMessageKey(a);
  const right = numericMessageKey(b);
  if (left != null && right != null) return left < right;
  return a < b;
}

/** El id más antiguo de una página, para seguir hacia atrás si OnlyFans no da cursor. */
export function oldestKey(messages: ChatMessage[]): string | null {
  let best: string | null = null;
  for (const message of messages) {
    if (!/^[0-9]+$/.test(message.messageKey)) continue;
    if (best == null || keyLessThan(message.messageKey, best)) best = message.messageKey;
  }
  return best;
}

/** La página ya llegó al top enlazado (lo contiene o ya es más antigua). */
export function reachedLinkedTop(messages: ChatMessage[], linkedTop: string): boolean {
  if (messages.some((message) => message.messageKey === linkedTop)) return true;
  const oldest = oldestKey(messages);
  return oldest != null && !keyLessThan(linkedTop, oldest);
}

function pageContinues(page: OpenThreadPage, own: ChatMessage[], cursor: string | null): { more: boolean; next: string | null } {
  const more = page.hasMore === true || own.length >= OPEN_THREAD_PAGE;
  const next = page.cursor ?? oldestKey(own);
  if (!more || !next || next === cursor) return { more: false, next: null };
  return { more: true, next };
}

/** En la página hay algún mensaje guardado más nuevo que el top enlazado: es una isla reciente, no el enlace. */
function metUpperIsland(found: ReadonlyMap<string, string>, linkedTop: string | null): boolean {
  if (found.size === 0) return false;
  if (linkedTop == null) return true;
  for (const key of found.keys()) {
    if (keyLessThan(linkedTop, key)) return true;
  }
  return false;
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
  const pending = deps.inflight?.get(key);
  if (pending) return pending;
  const work = runRefresh(input, deps, key);
  if (!deps.inflight) return work;
  deps.inflight.set(key, work);
  try {
    return await work;
  } finally {
    deps.inflight.delete(key);
  }
}

async function runRefresh(
  input: { creatorId: string; threadKey: string },
  deps: OpenThreadRefreshDeps,
  key: string,
): Promise<OpenThreadRefresh> {
  const changedAt = () => deps.changedAt?.get(key) ?? null;
  const result = (status: OpenThreadRefresh["status"], saved = 0, retryAfterMs = 0, gap = false): OpenThreadRefresh => ({ status, saved, retryAfterMs, changedAt: changedAt(), gap });
  if (!validOpenThreadKey(input.threadKey)) return result("failed");
  const readGap = () => deps.gap.get().catch(() => null);
  const gapMs = deps.minGapMs ?? OPEN_THREAD_REFRESH_MIN_MS;
  const now = deps.now();
  const last = deps.lastAt.get(key);
  if (last != null && now - last < gapMs) return result("recent", 0, 0, (await readGap()) != null);
  deps.lastAt.delete(key);
  deps.lastAt.set(key, now);
  pruneTimes(deps.lastAt, now);
  if (deps.changedAt) pruneTimes(deps.changedAt, now);
  const maxPages = Math.max(1, deps.maxPages ?? OPEN_THREAD_MAX_PAGES);
  const savedGap = await readGap();
  const hadStored = savedGap != null || await deps.hasStored();
  const collectedRecent = new Map<string, ChatMessage>();
  const collectedGap = new Map<string, ChatMessage>();
  const known = new Map<string, string>();
  // Siempre se empieza por la página reciente; el hueco se retoma después.
  let cursor: string | null = null;
  let phase: "recent" | "upper" | "lower" = "recent";
  let linkedTop = savedGap?.linkedTop ?? null;
  let lowerCursor = savedGap?.cursor ?? null;
  let upperCursor = savedGap?.upperCursor ?? null;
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
    const bucket = phase === "recent" ? collectedRecent : collectedGap;
    for (const message of own) {
      if (collectedRecent.has(message.messageKey) || collectedGap.has(message.messageKey)) continue;
      bucket.set(message.messageKey, message);
    }
    if (own.length === 0) {
      closed = true;
      break;
    }
    const found = await deps.stored(own.map((message) => message.messageKey));
    for (const [messageKey, signature] of found) known.set(messageKey, signature);
    const walk = pageContinues(page, own, cursor);

    if (phase === "recent") {
      const oldest = walk.next ?? oldestKey(own);
      if (linkedTop == null && oldest) linkedTop = await deps.storedTopBelow(oldest);
      if (!hadStored) {
        closed = true;
        break;
      }
      if (linkedTop && reachedLinkedTop(own, linkedTop)) {
        closed = true;
        break;
      }
      if (!walk.more || !walk.next) {
        closed = true;
        break;
      }
      if (metUpperIsland(found, linkedTop) && lowerCursor) {
        cursor = lowerCursor;
        phase = "lower";
      } else if (upperCursor && !metUpperIsland(found, linkedTop)) {
        cursor = upperCursor;
        phase = "upper";
      } else {
        cursor = walk.next;
        phase = "upper";
        upperCursor = walk.next;
      }
      continue;
    }

    if (linkedTop && reachedLinkedTop(own, linkedTop)) {
      closed = true;
      break;
    }
    if (!walk.more || !walk.next) {
      closed = true;
      break;
    }
    if (phase === "upper") {
      upperCursor = walk.next;
      if (metUpperIsland(found, linkedTop) && lowerCursor) {
        cursor = lowerCursor;
        phase = "lower";
        upperCursor = null;
      } else {
        cursor = walk.next;
      }
      continue;
    }
    lowerCursor = walk.next;
    cursor = walk.next;
  }

  const recentChanged = [...collectedRecent.values()].filter((message) => known.get(message.messageKey) !== messageSignature(message));
  const gapChanged = [...collectedGap.values()].filter((message) => known.get(message.messageKey) !== messageSignature(message));
  if (recentChanged.length > 0) {
    await deps.save(recentChanged, "recent");
    deps.changedAt?.delete(key);
    deps.changedAt?.set(key, deps.now());
  }
  if (gapChanged.length > 0) {
    await deps.save(gapChanged, "gap");
    deps.changedAt?.delete(key);
    deps.changedAt?.set(key, deps.now());
  }
  const savedCount = recentChanged.length + gapChanged.length;

  if (closed) {
    await deps.gap.set(null);
  } else if (!interrupted || savedCount > 0 || savedGap != null) {
    const nextCursor = phase === "lower" ? (lowerCursor ?? cursor) : (lowerCursor ?? cursor);
    const nextUpper = phase === "upper" ? (upperCursor ?? cursor) : (phase === "recent" ? upperCursor : null);
    const persist = nextCursor ?? nextUpper;
    if (persist) {
      await deps.gap.set({
        cursor: lowerCursor ?? persist,
        linkedTop,
        upperCursor: nextUpper && nextUpper !== (lowerCursor ?? persist) ? nextUpper : null,
      });
    }
  }

  const open = !closed && (await readGap()) != null;
  if (interrupted) return { ...interrupted, saved: savedCount, retryAfterMs: interrupted.retryAfterMs, changedAt: changedAt(), gap: open };
  if (collectedRecent.size === 0 && collectedGap.size === 0) return result("empty", 0, 0, open);
  return result(savedCount > 0 ? "saved" : "empty", savedCount, 0, open);
}
