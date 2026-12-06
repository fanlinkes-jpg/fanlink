import { logMark } from "../live/log-safe.ts";
import { noteChatterActivity } from "./idle-refresh.ts";
/** Primera página de cada hilo abierto. */
export const OPEN_PULL_MS = 2_000;
/** Primera página de la lista. */
export const LIST_HEAD_MS = 15_000;
/** Lista completa, con el tope de páginas. */
export const FULL_LIST_MS = 120_000;
/** Mínimo entre dos peticiones de la misma cuenta. */
/** Espacio entre dos GET de la misma cuenta: bóveda, avisos e histórico. */
export const REQUEST_GAP_MS = 1_500;
/** Lecturas firmadas a la vez por cuenta: no se encolan de una en una. */
export const ACCOUNT_API_CONCURRENCY = 3;
/**
 * Primera página de notificaciones. 45 s está entre 30 y 60:
 * no se pide más de una vez por ese tramo.
 */
export const NOTIFICATION_HEAD_MS = 45_000;

export type NotificationPace = { headAt: number };

export function planNotificationPull(mark: NotificationPace | undefined, now: number): { head: boolean; next: NotificationPace } {
  const prev = mark ?? { headAt: 0 };
  const head = prev.headAt === 0 || now - prev.headAt >= NOTIFICATION_HEAD_MS;
  return { head, next: { headAt: head ? now : prev.headAt } };
}

export type ChatPace = { openAt: number; headAt: number; fullAt: number };

export type ChatPlan = {
  open: boolean;
  list: "full" | "head" | "none";
  next: ChatPace;
};

export function planChatPull(mark: ChatPace | undefined, now: number, part: "all" | "list" | "open"): ChatPlan {
  const prev = mark ?? { openAt: 0, headAt: 0, fullAt: 0 };
  const full = part !== "open" && (prev.fullAt === 0 || now - prev.fullAt >= FULL_LIST_MS);
  const head = part !== "open" && !full && (prev.headAt === 0 || now - prev.headAt >= LIST_HEAD_MS);
  const open = part !== "list" && (prev.openAt === 0 || now - prev.openAt >= OPEN_PULL_MS);
  return {
    open,
    list: full ? "full" : head ? "head" : "none",
    next: {
      openAt: open ? now : prev.openAt,
      headAt: full || head ? now : prev.headAt,
      fullAt: full ? now : prev.fullAt,
    },
  };
}

const tails = new Map<string, Promise<unknown>>();
const inflight = new Map<string, number>();
const paces = new Map<string, ChatPace>();
const lastRequestAt = new Map<string, number>();

export function chatPaceOf(accountId: string): ChatPace | undefined {
  return paces.get(accountId);
}

export function rememberChatPace(accountId: string, pace: ChatPace): void {
  paces.set(accountId, pace);
}

/** Separa las peticiones de una cuenta aunque vengan de llamadas distintas. */
export async function awaitAccountGap(accountId: string, now: () => number, sleep: (ms: number) => Promise<void>, gapMs = REQUEST_GAP_MS): Promise<void> {
  const gap = Math.max(gapMs, REQUEST_GAP_MS);
  const wall = now();
  const prev = lastRequestAt.get(accountId);
  const logicalNow = prev == null ? wall : Math.max(wall, prev);
  const earliest = prev == null ? wall : prev + gap;
  const slot = Math.max(logicalNow, earliest);
  lastRequestAt.set(accountId, slot);
  const wait = slot - logicalNow;
  if (wait > 0) await sleep(wait);
}

/**
 * Búsqueda de la lupa en curso por cuenta y por chatter. Cada búsqueda nueva del mismo chatter en la misma cuenta toma
 * un número; la anterior lo ve cambiar y deja de pedir páginas antes de su siguiente petición (así una consulta que el
 * chatter ya cambió no sigue gastando peticiones de la cuenta). La de otro chatter no se toca. Se pierde al reiniciar.
 */
const chatSearchTickets = new Map<string, number>();

export function startAccountChatSearch(accountId: string, userId: string): { superseded: () => boolean } {
  const key = `${accountId}\u0000${userId}`;
  const ticket = (chatSearchTickets.get(key) ?? 0) + 1;
  chatSearchTickets.set(key, ticket);
  return { superseded: () => chatSearchTickets.get(key) !== ticket };
}

export function clearAccountChatPace(): void {
  chatSearchTickets.clear();
  tails.clear();
  inflight.clear();
  pendingApi.clear();
  paces.clear();
  lastRequestAt.clear();
  lastApiPriority.clear();
  holdUntil.clear();
  holdSince.clear();
  vaultOpenUntil.clear();
  vaultOpenSince.clear();
  vaultOpenRest.clear();
  for (const timer of holdTimers.values()) clearTimeout(timer);
  holdTimers.clear();
}

/** Recorre `items` con como mucho `limit` tareas a la vez. */
export async function mapLimited<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  limit = ACCOUNT_API_CONCURRENCY,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  if (items.length === 0) return out;
  let next = 0;
  async function run(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await worker(items[index]!, index);
    }
  }
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, () => run()));
  return out;
}

/** La lectura en vivo ya ocupa la cuenta. El histórico no se encola delante. */
export function accountApiBusy(accountId: string): boolean {
  return (inflight.get(accountId) ?? 0) > 0;
}

/** Hay una petición de la UI esperando o en curso: el refresco de reposo debe ceder. */
export function accountApiUrgentWaiting(accountId: string): boolean {
  return (pendingApi.get(accountId) ?? []).some((job) => job.priority !== "background");
}

/**
 * Hay una petición "ui" (la apertura de un hilo, que una persona espera) en la cola, aún sin arrancar.
 * La lectura del gasto, que ocupa el carril "chat" durante varias peticiones seguidas, suelta el turno por esto.
 */
export function accountApiUiWaiting(accountId: string): boolean {
  return (pendingApi.get(accountId) ?? []).some((job) => job.priority === "ui");
}

/** Hay un envío de mensaje o PPV del chat esperando en la cola (aún no en curso). */
export function accountApiSendWaiting(accountId: string): boolean {
  return (pendingApi.get(accountId) ?? []).some((job) => job.priority === "send");
}

/**
 * ¿Debe soltar el turno una lectura larga (lista de hilos, gasto) entre una petición y la siguiente?
 * Hoy: si hay un envío esperando. Una lectura que cede termina antes y se repite en el siguiente ciclo.
 */
export function accountApiYieldWaiting(accountId: string): boolean {
  return accountApiSendWaiting(accountId) || accountApiVaultWaiting(accountId);
}

/**
 * Bóveda abierta por un chatter: sus peticiones (página siguiente del scroll, subcarpetas) van por delante de todo
 * menos de un envío, también de la lectura de hilos, el gasto, los avisos y el fondo. Dura mientras siga pidiendo:
 * `VAULT_OPEN_MS` desde la última petición (al cerrarla vuelve la prioridad normal) y como mucho `VAULT_OPEN_MAX_MS`
 * seguidos, para que el chat no se quede parado si algo sigue pidiendo sin parar.
 */
export const VAULT_OPEN_MS = 8_000;
export const VAULT_OPEN_MAX_MS = 60_000;
const vaultOpenUntil = new Map<string, number>();
const vaultOpenSince = new Map<string, number>();

/** Tras llegar al tope seguido, la prioridad de bóveda descansa este tiempo para que el chat avance. */
export const VAULT_OPEN_REST_MS = 5_000;
const vaultOpenRest = new Map<string, number>();

export function noteVaultOpen(accountId: string, now = Date.now()): void {
  if ((vaultOpenRest.get(accountId) ?? 0) > now) return;
  const since0 = vaultOpenSince.get(accountId);
  if (since0 != null && now >= since0 + VAULT_OPEN_MAX_MS && (vaultOpenUntil.get(accountId) ?? 0) >= since0 + VAULT_OPEN_MAX_MS) {
    vaultOpenUntil.delete(accountId);
    vaultOpenSince.delete(accountId);
    vaultOpenRest.set(accountId, now + VAULT_OPEN_REST_MS);
    return;
  }
  const prevUntil = vaultOpenUntil.get(accountId) ?? 0;
  if (prevUntil <= now) vaultOpenSince.delete(accountId);
  const since = vaultOpenSince.get(accountId) ?? now;
  vaultOpenSince.set(accountId, since);
  vaultOpenUntil.set(accountId, Math.min(now + VAULT_OPEN_MS, since + VAULT_OPEN_MAX_MS));
}

/** Cierre explícito de la bóveda de esa cuenta: la prioridad normal vuelve al momento. */
export function closeAccountVault(accountId: string): void {
  vaultOpenUntil.delete(accountId);
  vaultOpenSince.delete(accountId);
  vaultOpenRest.delete(accountId);
}

export function accountVaultOpen(accountId: string, now = Date.now()): boolean {
  const until = vaultOpenUntil.get(accountId);
  if (until == null) return false;
  if (until <= now) {
    vaultOpenUntil.delete(accountId);
    vaultOpenSince.delete(accountId);
    return false;
  }
  return true;
}

/** Con la bóveda abierta, hay una página o carpeta suya esperando turno: lo demás cede. */
export function accountApiVaultWaiting(accountId: string, now = Date.now()): boolean {
  return accountVaultOpen(accountId, now) && (pendingApi.get(accountId) ?? []).some((job) => job.vault === true);
}

/**
 * Prioridad en la cola por cuenta. CDF-49: «send» (mensaje y PPV del chat) va por delante de todo;
 * luego «chat» (hilo, historial, marcar leído, buscador, gasto del fan), luego «ui» (bóveda, difusión)
 * y el fondo. No cambia el ritmo total: misma cola, una petición a la vez y el mismo hueco.
 */
export type AccountApiPriority = "send" | "chat" | "ui" | "background";

/**
 * Con la bóveda abierta su petición va delante del chat, pero el chat no espera más de esto: pasado el plazo,
 * la siguiente petición que arranca es la del chat y la bóveda sigue después. Antes, con dos peticiones de
 * bóveda esperando siempre, el chat podía quedarse hasta unos 65 s sin turno. Sin probar contra OnlyFans.
 */
export const VAULT_CHAT_MAX_WAIT_MS = 3_000;

/**
 * Turno mínimo del trabajo en lote («Anular envío» de un masivo). Cede ante el chatter y ante la bóveda abierta,
 * pero con la bóveda abierta y peticiones del chat siempre pendientes no llegaba a salir (QA, E12: 1 anulación en
 * 600 s). Pasado este plazo en cola, es la siguiente petición en arrancar, justo detrás de un envío: como mucho una
 * anulación por plazo, así que el chatter retrasa como mucho una petición más. Sin probar contra OnlyFans.
 */
export const BULK_MAX_WAIT_MS = 15_000;

type AccountApiJob = {
  priority: AccountApiPriority;
  /** Cuándo entró en la cola (para que el chat no espere más de VAULT_CHAT_MAX_WAIT_MS detrás de la bóveda). */
  queuedAt: number;
  /** Trabajo en lote (p. ej. «Anular envío» de un masivo): va al carril chat pero detrás de lo que un chatter espera. */
  bulk?: boolean;
  /** Petición de la bóveda que un chatter tiene abierta. */
  vault?: boolean;
  start: () => void;
};

const pendingApi = new Map<string, AccountApiJob[]>();
/** Última prioridad que arrancó en esa cuenta: para ceder un turno a bóveda o fondo si el chat no para. */
const lastApiPriority = new Map<string, AccountApiPriority>();

/**
 * Una lectura firmada a la vez por cuenta. Por defecto es de FONDO: no cuenta como actividad de un chatter y cede ante la UI.
 * Solo lo que un humano está esperando va con `withAccountApiUi` (se cuela delante y marca actividad para el reposo).
 */
export function withAccountApi<T>(accountId: string, run: () => Promise<T>, priority: AccountApiPriority = "background"): Promise<T> {
  return withAccountChatReader(accountId, run, priority);
}

/** CDF-49: el envío de mensaje y PPV del chat no espera detrás de nada de esta cola. */
export function withAccountApiSend<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  return withAccountChatReader(accountId, run, "send");
}

/** CDF-49: lo que el chatter espera en la conversación. Pasa delante de la bóveda y del fondo. */
export function withAccountApiChat<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  return withAccountChatReader(accountId, run, "chat");
}

/**
 * «Anular envío» de un masivo: carril chat (por delante de la bóveda de fondo y del resto), pero cada paso
 * cede el turno a lo que un chatter espera en la conversación: no sube su espera, que con 20 anulaciones
 * seguidas llegaba a 17 s.
 */
export function withAccountApiChatBulk<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  return withAccountChatReader(accountId, run, "chat", false, true);
}

/** Una petición que un humano está esperando: pasa delante de las de fondo y marca actividad. */
export function withAccountApiUi<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  return withAccountChatReader(accountId, run, "ui");
}

/** Espera en la cola de la cuenta a partir de la cual se deja una línea en el log (solo prioridad y ms; la cuenta, como marca). */
export const QUEUE_WAIT_LOG_MS = 1_000;
export function queueWaitLine(accountId: string, priority: string, waitedMs: number): string | null {
  if (waitedMs < QUEUE_WAIT_LOG_MS) return null;
  return `[fanlink:cola] cuenta=${logMark(accountId)} prioridad=${priority} espera_ms=${Math.round(waitedMs)}`;
}
function noteQueueWait(accountId: string, priority: string, waitedMs: number): void {
  const line = queueWaitLine(accountId, priority, waitedMs);
  if (line) console.info(line);
}

export function withAccountChatReader<T>(accountId: string, run: () => Promise<T>, priority: AccountApiPriority = "background", vault = false, bulk = false): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const queuedAt = Date.now();
    const start = (): void => {
      noteQueueWait(accountId, priority, Date.now() - queuedAt);
      inflight.set(accountId, (inflight.get(accountId) ?? 0) + 1);
      const finish = (): void => {
        const left = (inflight.get(accountId) ?? 1) - 1;
        if (left <= 0) inflight.delete(accountId);
        else inflight.set(accountId, left);
        pumpAccountApi(accountId);
      };
      // La cuenta deja de estar ocupada antes de resolver: el histórico no ve un "busy" fantasma.
      run().then(
        (value) => { finish(); resolve(value); },
        (error) => { finish(); reject(error); },
      );
    };
    if (priority !== "background") noteChatterActivity(accountId);
    const queue = pendingApi.get(accountId) ?? [];
    queue.push({ priority, start, queuedAt: Date.now(), ...(vault ? { vault: true } : {}), ...(bulk ? { bulk: true } : {}) });
    pendingApi.set(accountId, queue);
    pumpAccountApi(accountId);
  });
}

/**
 * CDF-49: mientras un chatter consulta la bóveda, la cuenta no arranca lecturas de fondo de la cola
 * (recorrido de bóveda, listas, avisos de fondo...). Lo que espera una persona sigue pasando.
 * La lectura de chats (fetchSignedChats) no usa esta cola: si el fan escribe, la conversación se sigue leyendo.
 */
export const VAULT_HOLD_MS = 6_000;
const holdUntil = new Map<string, number>();
const holdTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Tope seguido del freno: pasado, el fondo (también la lectura de chats de fondo) puede arrancar. */
export const VAULT_HOLD_MAX_MS = 15_000;
const holdSince = new Map<string, number>();

export function holdAccountBackground(accountId: string, ms = VAULT_HOLD_MS, now = Date.now()): void {
  const prevUntil = holdUntil.get(accountId) ?? 0;
  if (prevUntil <= now) holdSince.delete(accountId);
  const since = holdSince.get(accountId) ?? now;
  holdSince.set(accountId, since);
  const until = Math.max(prevUntil, Math.min(now + ms, since + VAULT_HOLD_MAX_MS));
  holdUntil.set(accountId, until);
  const prev = holdTimers.get(accountId);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    holdTimers.delete(accountId);
    pumpAccountApi(accountId);
  }, Math.max(0, until - now) + 5);
  (timer as { unref?: () => void }).unref?.();
  holdTimers.set(accountId, timer);
}

export function accountBackgroundHeld(accountId: string, now = Date.now()): boolean {
  const until = holdUntil.get(accountId);
  if (until == null) return false;
  if (until <= now) {
    holdUntil.delete(accountId);
    return false;
  }
  return true;
}

/** Bóveda que un chatter está mirando: prioridad de persona y frena el fondo de esa cuenta un rato. */
export function withAccountApiVault<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  holdAccountBackground(accountId);
  noteVaultOpen(accountId);
  return withAccountChatReader(accountId, async () => {
    try {
      return await run();
    } finally {
      // Mientras sigue pidiendo páginas, el freno y la prioridad de bóveda abierta se renuevan.
      holdAccountBackground(accountId);
      noteVaultOpen(accountId);
    }
  }, "ui", true);
}

function firstPendingIndex(queue: AccountApiJob[], order: AccountApiPriority[]): number {
  for (const priority of order) {
    if (priority === "chat") {
      // Lo que un chatter espera va antes que el trabajo en lote del mismo carril.
      const own = queue.findIndex((job) => job.priority === "chat" && job.bulk !== true);
      if (own >= 0) return own;
    }
    const index = queue.findIndex((job) => job.priority === priority);
    if (index >= 0) return index;
  }
  return -1;
}

/** Un trabajo en lote que lleva esperando más de BULK_MAX_WAIT_MS. Devuelve el más antiguo. */
function starvedBulkIndex(queue: AccountApiJob[], now: number): number {
  let found = -1;
  for (let i = 0; i < queue.length; i += 1) {
    const job = queue[i];
    if (job.bulk !== true) continue;
    if (now - job.queuedAt < BULK_MAX_WAIT_MS) continue;
    if (found < 0 || job.queuedAt < queue[found].queuedAt) found = i;
  }
  return found;
}

/** Un chat de un chatter (no en lote) que lleva esperando más de VAULT_CHAT_MAX_WAIT_MS. Devuelve el más antiguo. */
function starvedChatIndex(queue: AccountApiJob[], now: number): number {
  let found = -1;
  for (let i = 0; i < queue.length; i += 1) {
    const job = queue[i];
    if (job.priority !== "chat" || job.bulk === true) continue;
    if (now - job.queuedAt < VAULT_CHAT_MAX_WAIT_MS) continue;
    if (found < 0 || job.queuedAt < queue[found].queuedAt) found = i;
  }
  return found;
}

function startQueuedJob(accountId: string, queue: AccountApiJob[], index: number): void {
  const job = queue.splice(index, 1)[0];
  if (!queue.length) pendingApi.delete(accountId);
  lastApiPriority.set(accountId, job.priority);
  job.start();
}

function pumpAccountApi(accountId: string): void {
  if ((inflight.get(accountId) ?? 0) > 0) return;
  const queue = pendingApi.get(accountId);
  if (!queue?.length) {
    pendingApi.delete(accountId);
    return;
  }
  // CDF-49: «send» no espera detrás de nada. Luego chat, bóveda (ui) y fondo.
  // Si el chat no para, tras un chat se cede un turno a la bóveda o, si el freno
  // ya caducó, al fondo, para que no se queden parados. Sin probar contra OnlyFans.
  const send = queue.findIndex((job) => job.priority === "send");
  if (send >= 0) {
    startQueuedJob(accountId, queue, send);
    return;
  }
  // Turno mínimo del lote: ni el chat ni la bóveda lo dejan sin salir más de BULK_MAX_WAIT_MS (solo un envío pasa delante).
  const bulkDue = starvedBulkIndex(queue, Date.now());
  if (bulkDue >= 0) {
    startQueuedJob(accountId, queue, bulkDue);
    return;
  }
  // Bóveda abierta: su página o carpeta va antes que el chat, el gasto, los avisos y el fondo (solo un envío pasa delante).
  if (accountVaultOpen(accountId)) {
    const vault = queue.findIndex((job) => job.vault === true);
    if (vault >= 0) {
      // El chat cede solo un turno por plazo: no se queda sin salir mientras la bóveda siga pidiendo.
      const starved = starvedChatIndex(queue, Date.now());
      if (starved >= 0) {
        startQueuedJob(accountId, queue, starved);
        return;
      }
      startQueuedJob(accountId, queue, vault);
      return;
    }
  }
  const last = lastApiPriority.get(accountId);
  if (last === "chat") {
    const ui = queue.findIndex((job) => job.priority === "ui");
    if (ui >= 0) {
      startQueuedJob(accountId, queue, ui);
      return;
    }
    if (!accountBackgroundHeld(accountId)) {
      const bg = queue.findIndex((job) => job.priority === "background");
      if (bg >= 0) {
        startQueuedJob(accountId, queue, bg);
        return;
      }
    }
  }
  if (last === "ui" && !accountBackgroundHeld(accountId)) {
    const bg = queue.findIndex((job) => job.priority === "background");
    if (bg >= 0) {
      startQueuedJob(accountId, queue, bg);
      return;
    }
  }
  const index = firstPendingIndex(queue, ["chat", "ui"]);
  // Con la bóveda abierta el fondo espera al timer del freno.
  if (index < 0 && accountBackgroundHeld(accountId)) return;
  startQueuedJob(accountId, queue, index >= 0 ? index : 0);
}
