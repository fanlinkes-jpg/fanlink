/**
 * El navegador se entera de un mensaje ya guardado como mucho en este plazo.
 * La API firmada deja el hilo abierto en la base en cada ciclo de 2 s
 * (`OPEN_CYCLE_MS`). Bajar de 2 s es acortar este intervalo, no la pantalla.
 */
export const LIVE_PUSH_MS = 2_000;

let openInboxes = 0;

export type InboxWatch = { creatorId: string; threadKey: string | null };

const threadWatches = new Map<string, InboxWatch>();

export function noteThreadWatch(creatorId: string | null, threadKey: string | null): () => void {
  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  if (creatorId) threadWatches.set(id, { creatorId, threadKey });
  return () => {
    threadWatches.delete(id);
  };
}

export function activeThreadWatches(): InboxWatch[] {
  return [...threadWatches.values()];
}

export function noteInboxOpen(): () => void {
  openInboxes += 1;
  return () => {
    openInboxes = Math.max(0, openInboxes - 1);
  };
}

export function inboxIsOpen(): boolean {
  return openInboxes > 0;
}

/** La bandeja abierta no acorta el barrido. El tiempo real lo cubre la pestaña que escucha. */
export function chatIntervalMinutes(storedMin: number, _inboxOpen = false): number {
  return storedMin;
}

export function liveCursorChanged(previous: string | null, next: string | null): boolean {
  return next != null && next !== previous;
}

type CursorSql = { query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]> };

/**
 * Último cambio guardado de una creadora (mensajes, hilos y notas).
 * `null` o `""`: el de todas (solo la dueña o quien ve todas). Una lista: el de esas cuentas, sin mezclar otras.
 * Un array vacío no consulta: no hay cuentas permitidas.
 */
export async function readLiveCursor(sql: CursorSql, creatorId: string | readonly string[] | null): Promise<string | null> {
  const ids = Array.isArray(creatorId)
    ? [...new Set(creatorId.filter((id) => typeof id === "string" && id !== ""))]
    : (creatorId != null && creatorId !== "" ? [creatorId] : []);
  if (Array.isArray(creatorId) && ids.length === 0) return null;
  const where = ids.length === 0
    ? ""
    : ids.length === 1
      ? " where creator_id = $1"
      : ` where creator_id in (${ids.map((_, index) => `$${index + 1}`).join(", ")})`;
  const params = ids;
  const rows = await sql.query<{ cursor: string | null }>(
    `select greatest(
       (select max(synced_at) from of_chat_message${where}),
       (select max(synced_at) from of_chat_thread${where}),
       (select max(updated_at) from of_fan_note${where})
     )::text as cursor`,
    params,
  );
  return rows[0]?.cursor ?? null;
}

export type ChatLiveScope =
  | { ok: true; cursorOf: string | readonly string[] | null; memoKey: string; watchCreatorId: string | null }
  | { ok: false };

/**
 * Alcance del cursor de /api/chat-live: solo las creadoras que esta persona puede ver.
 * Una pedida y no permitida se rechaza (403, como /api/chat-media). Sin parámetro, la dueña (o «todas»)
 * mira el cursor global; un chatter, solo el de las suyas.
 */
export function resolveChatLiveScope(input: {
  requested: string | null;
  watchCreatorId: string | null;
  allowed: readonly string[];
  canAccess: (creatorId: string) => boolean;
  seesAll: boolean;
}): ChatLiveScope {
  const requested = input.requested?.trim() || null;
  const watch = input.watchCreatorId && input.canAccess(input.watchCreatorId) ? input.watchCreatorId : null;
  if (requested) {
    if (!input.canAccess(requested)) return { ok: false };
    return { ok: true, cursorOf: requested, memoKey: requested, watchCreatorId: watch };
  }
  if (input.seesAll) return { ok: true, cursorOf: null, memoKey: "", watchCreatorId: watch };
  if (input.allowed.length === 0) return { ok: false };
  const ids = [...input.allowed];
  return { ok: true, cursorOf: ids, memoKey: [...ids].sort().join(","), watchCreatorId: watch };
}
