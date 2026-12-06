/** No recargar un hilo antes de este plazo, ni dos hilos más seguidos que esto. */
export const FALLBACK_RELOAD_MS = 15_000;

/** Cierra la pestaña si nadie mira la bandeja. */
export const WATCH_IDLE_MS = 5 * 60_000;

export const NAV_PACE_MS = 1_200;

/** Tope del respaldo sin socket. El WebSocket de la cuenta cubre el resto. */
export const MAX_FALLBACK_THREADS = 8;

/**
 * Latencia esperada con la bandeja abierta:
 * una pestaña por cuenta escucha el WebSocket, que trae todos los chats.
 * Ese mensaje se guarda al llegar y la pantalla lo ve en ≤2 s.
 * Si el socket no trae mensajes, se rota entre los hilos vigilados,
 * primero el que más gente mira, como mínimo cada 15 s por hilo
 * y nunca más de un hilo cada 15 s, con un tope de 8.
 * Con la lectura firmada cada creadora con bandeja abierta se lee por su cuenta (cola y ritmo propios).
 * Con el respaldo de navegador se rota entre creadoras (`pickRotatingWatch`).
 * El barrido programado se salta las creadoras que ya se escuchan (`unlistenedAccounts`).
 */

export type WatchedThread = { threadKey: string; watchers: number };

/** Más watchers primero. A igual número, la clave ordena el desempate. */
export function rankWatchedThreads(watches: Array<{ threadKey: string | null }>): WatchedThread[] {
  const counts = new Map<string, number>();
  for (const watch of watches) {
    if (!watch.threadKey) continue;
    counts.set(watch.threadKey, (counts.get(watch.threadKey) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([threadKey, watchers]) => ({ threadKey, watchers }))
    .sort((left, right) => right.watchers - left.watchers || left.threadKey.localeCompare(right.threadKey));
}

export type AccountWatch = { creatorId: string; threads: WatchedThread[]; watchers: number };

/**
 * Todas las creadoras con alguna bandeja abierta, la que más gente mira primero.
 * A igual número, el id ordena el desempate.
 */
export function listAccountWatches(
  watches: Array<{ creatorId: string; threadKey: string | null }>,
): AccountWatch[] {
  const byCreator = new Map<string, Array<{ threadKey: string | null }>>();
  for (const watch of watches) {
    const list = byCreator.get(watch.creatorId) ?? [];
    list.push(watch);
    byCreator.set(watch.creatorId, list);
  }
  return [...byCreator.entries()]
    .map(([creatorId, list]) => ({ creatorId, threads: rankWatchedThreads(list), watchers: list.length }))
    .sort((left, right) => right.watchers - left.watchers || left.creatorId.localeCompare(right.creatorId));
}

/** La creadora con más bandejas abiertas. */
export function pickAccountWatch(
  watches: Array<{ creatorId: string; threadKey: string | null }>,
): AccountWatch | null {
  return listAccountWatches(watches)[0] ?? null;
}

/** Con la pestaña de respaldo (un perfil, una cuenta a la vez) se cambia de creadora tras este tiempo. */
export const ROTATE_DWELL_MS = 60_000;

/**
 * Respaldo con navegador: el perfil solo admite una cuenta a la vez. Se queda con la actual
 * mientras sea la única o no haya pasado `dwellMs`; después pasa a la que lleva más tiempo sin
 * turno (las nunca servidas primero), y a igual turno la que más gente mira.
 * La lectura firmada no usa esto: cada cuenta tiene su propia cola y ritmo.
 */
export function pickRotatingWatch<T extends { creatorId: string; watchers: number }>(
  list: readonly T[],
  current: { creatorId: string | null; since: number },
  served: ReadonlyMap<string, number>,
  now: number,
  dwellMs = ROTATE_DWELL_MS,
): T | null {
  if (list.length === 0) return null;
  const stay = list.find((item) => item.creatorId === current.creatorId);
  if (stay && (list.length === 1 || now - current.since < dwellMs)) return stay;
  const others = list.filter((item) => item.creatorId !== current.creatorId);
  const pool = others.length > 0 ? others : list;
  return [...pool].sort((left, right) => {
    const leftAt = served.get(left.creatorId) ?? 0;
    const rightAt = served.get(right.creatorId) ?? 0;
    return leftAt - rightAt || right.watchers - left.watchers || left.creatorId.localeCompare(right.creatorId);
  })[0] ?? null;
}

/**
 * Siguiente hilo a recargar si el socket no trae mensajes.
 * Respeta 15 s desde que se abrió la pestaña, 15 s por hilo y 15 s entre cualquier recarga.
 * Fuera del tope no entra.
 */
export function nextFallbackThread(
  threads: WatchedThread[],
  reloadedAt: ReadonlyMap<string, number>,
  openedAt: number | null,
  lastGlobalReloadAt: number | null,
  now: number,
  perThreadMs = FALLBACK_RELOAD_MS,
): string | null {
  if (lastGlobalReloadAt != null && now - lastGlobalReloadAt < perThreadMs) return null;
  const due = threads.slice(0, MAX_FALLBACK_THREADS).filter((thread) => {
    const last = reloadedAt.get(thread.threadKey);
    const since = last == null ? (openedAt == null ? 0 : now - openedAt) : now - last;
    return since >= perThreadMs;
  });
  due.sort((left, right) => {
    const leftAt = reloadedAt.get(left.threadKey) ?? openedAt ?? 0;
    const rightAt = reloadedAt.get(right.threadKey) ?? openedAt ?? 0;
    if (leftAt !== rightAt) return leftAt - rightAt;
    return right.watchers - left.watchers || left.threadKey.localeCompare(right.threadKey);
  });
  return due[0]?.threadKey ?? null;
}
export function planWatch(input: {
  watchers: number;
  wantedThread: string | null;
  pageThread: string | null;
  pageOpen: boolean;
  lastNavAt: number | null;
  lastUsefulAt: number | null;
  lastReloadAt: number | null;
  lastWatcherAt: number;
  now: number;
  blockedUntil: number | null;
  paceMs?: number;
  fallbackMs?: number;
  idleMs?: number;
}): "close" | "hold" | "open" | "navigate" | "reload" {
  const pace = input.paceMs ?? NAV_PACE_MS;
  const fallback = input.fallbackMs ?? FALLBACK_RELOAD_MS;
  const idle = input.idleMs ?? WATCH_IDLE_MS;
  if (input.blockedUntil != null && input.now < input.blockedUntil) {
    return input.pageOpen ? "close" : "hold";
  }
  if (input.watchers <= 0) {
    if (input.now - input.lastWatcherAt >= idle) return "close";
    return "hold";
  }
  if (!input.pageOpen) return "open";
  if (input.wantedThread !== input.pageThread) {
    if (input.lastNavAt == null || input.now - input.lastNavAt >= pace) return "navigate";
    return "hold";
  }
  const quiet = input.lastUsefulAt == null || input.now - input.lastUsefulAt >= fallback;
  const reloadDue = input.lastReloadAt == null || input.now - input.lastReloadAt >= fallback;
  const sinceNav = input.lastNavAt == null || input.now - input.lastNavAt >= fallback;
  if (quiet && reloadDue && sinceNav) return "reload";
  return "hold";
}

/** Una cuenta cuenta como escuchada si su última lectura de la escucha salió bien hace menos de esto. */
export const LISTEN_FRESH_MS = 30_000;

/**
 * El barrido programado deja fuera las cuentas que la escucha acaba de leer bien:
 * su hilo abierto (2 s), la primera página (15 s) y la lista completa (2 min) ya van por ahí.
 * Si la escucha falla (sin sesión firmada, pausa), la cuenta vuelve al barrido.
 */
export function unlistenedAccounts<T extends { accountId: string }>(
  accounts: readonly T[],
  lastListenOkAt: ReadonlyMap<string, number>,
  now: number,
  freshMs = LISTEN_FRESH_MS,
): T[] {
  return accounts.filter((account) => {
    const at = lastListenOkAt.get(account.accountId);
    return at == null || now - at >= freshMs;
  });
}
