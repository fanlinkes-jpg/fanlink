/**
 * Planificador de reposo: cuando el chatter no toca una cuenta, refresca en
 * segundo plano los datos persistentes (gasto, listas de fans, bóveda y
 * mensajes antiguos) para que la pantalla abra ya fresca.
 * Solo usa las rutas api2 que ya recorren esas lecturas. Se apaga con
 * FANLINK_IDLE_REFRESH=false (o con FANLINK_SYNC_ENABLED=false).
 */

export const IDLE_REFRESH_IDLE_MS_DEFAULT = 5 * 60_000;
export const IDLE_REFRESH_GAP_MS_DEFAULT = 2_500;
export const IDLE_REFRESH_JITTER_MS_DEFAULT = 1_500;
export const IDLE_REFRESH_DAILY_PAGES_DEFAULT = 80;
export const IDLE_REFRESH_TICK_MS_DEFAULT = 30_000;

export type IdleRefreshKind = "spend" | "lists" | "vault" | "history";

const KINDS: readonly IdleRefreshKind[] = ["spend", "lists", "vault", "history"];

export type IdleBudget = {
  day: string;
  pages: number;
  lastKind: IdleRefreshKind | null;
  lastAt: number;
};

const lastChatterAt = new Map<string, number>();
const budgets = new Map<string, IdleBudget>();

export function clearIdleRefresh(): void {
  lastChatterAt.clear();
  budgets.clear();
}

export function idleRefreshEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FANLINK_SYNC_ENABLED?.trim() === "false") return false;
  const raw = env.FANLINK_IDLE_REFRESH?.trim().toLowerCase();
  return raw !== "false" && raw !== "0";
}

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return Math.round(value);
}

/** Minutos sin actividad del chatter para considerar la cuenta en reposo. FANLINK_IDLE_REFRESH_IDLE_MIN, 1-120, por defecto 5. */
export function idleRefreshIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  return boundedInt(env.FANLINK_IDLE_REFRESH_IDLE_MIN, IDLE_REFRESH_IDLE_MS_DEFAULT / 60_000, 1, 120) * 60_000;
}

/** Tope diario de páginas api2 por cuenta. FANLINK_IDLE_REFRESH_DAILY_PAGES, 1-500, por defecto 80. */
export function idleRefreshDailyPages(env: NodeJS.ProcessEnv = process.env): number {
  return boundedInt(env.FANLINK_IDLE_REFRESH_DAILY_PAGES, IDLE_REFRESH_DAILY_PAGES_DEFAULT, 1, 500);
}

/** Pausa base entre páginas. FANLINK_IDLE_REFRESH_GAP_MS, 500-15_000, por defecto 2500. */
export function idleRefreshGapMs(env: NodeJS.ProcessEnv = process.env): number {
  return boundedInt(env.FANLINK_IDLE_REFRESH_GAP_MS, IDLE_REFRESH_GAP_MS_DEFAULT, 500, 15_000);
}

/** Jitter añadido a la pausa. FANLINK_IDLE_REFRESH_JITTER_MS, 0-10_000, por defecto 1500. */
export function idleRefreshJitterMs(env: NodeJS.ProcessEnv = process.env): number {
  return boundedInt(env.FANLINK_IDLE_REFRESH_JITTER_MS, IDLE_REFRESH_JITTER_MS_DEFAULT, 0, 10_000);
}

export function noteChatterActivity(accountId: string, now: number = Date.now()): void {
  lastChatterAt.set(accountId, now);
}

export function lastChatterActivity(accountId: string): number | null {
  return lastChatterAt.get(accountId) ?? null;
}

/** Si nunca hubo actividad, se espera el mismo reposo desde `startedAt` (arranque del planificador). */
export function accountIsIdle(accountId: string, now: number, idleMs: number, startedAt: number): boolean {
  const last = lastChatterAt.get(accountId) ?? startedAt;
  return now - last >= idleMs;
}

export function canStartIdleRefresh(input: {
  enabled: boolean;
  accountId: string;
  now: number;
  idleMs: number;
  startedAt: number;
  urgentWaiting: boolean;
  busy: boolean;
}): boolean {
  if (!input.enabled) return false;
  if (input.urgentWaiting || input.busy) return false;
  return accountIsIdle(input.accountId, input.now, input.idleMs, input.startedAt);
}

export function shouldYieldIdleRefresh(urgentWaiting: boolean): boolean {
  return urgentWaiting;
}

export function madridDay(now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

export function remainingDailyPages(budget: IdleBudget | undefined, now: number, dailyLimit: number): number {
  const day = madridDay(now);
  if (!budget || budget.day !== day) return dailyLimit;
  return Math.max(0, dailyLimit - budget.pages);
}

export function nextIdleKind(lastKind: IdleRefreshKind | null): IdleRefreshKind {
  if (!lastKind) return "spend";
  const index = KINDS.indexOf(lastKind);
  return KINDS[(index + 1) % KINDS.length] ?? "spend";
}

export function addIdlePages(budget: IdleBudget | undefined, pages: number, now: number, kind: IdleRefreshKind): IdleBudget {
  const day = madridDay(now);
  const base = budget && budget.day === day ? budget.pages : 0;
  return { day, pages: base + Math.max(0, pages), lastKind: kind, lastAt: now };
}

export function idlePageGapMs(gapMs: number, jitterMs: number, random: () => number = Math.random): number {
  const jitter = Math.max(0, jitterMs);
  return Math.max(0, Math.round(gapMs + random() * jitter));
}

export function accountBudget(accountId: string): IdleBudget | undefined {
  return budgets.get(accountId);
}

export function rememberBudget(accountId: string, budget: IdleBudget): void {
  budgets.set(accountId, budget);
}

export type IdleTickResult = {
  ran: IdleRefreshKind | null;
  reason: "ok" | "disabled" | "not-idle" | "busy" | "urgent" | "budget" | "yielded" | "paused";
  pages: number;
  budget: IdleBudget | undefined;
};

/**
 * Un tick: si la cuenta está en reposo, sin cola urgente y con presupuesto,
 * corre un tipo de refresco incremental y se detiene si aparece una petición urgente.
 */
export async function runIdleRefreshTick(input: {
  accountId: string;
  now: number;
  startedAt: number;
  enabled: boolean;
  idleMs: number;
  dailyLimit: number;
  gapMs: number;
  jitterMs: number;
  urgentWaiting: () => boolean;
  busy: () => boolean;
  /** La cuenta está en pausa por un 429/400 (accountPause): el reposo no pide nada hasta que acabe. */
  paused?: () => boolean;
  refresh: Record<IdleRefreshKind, () => Promise<number>>;
  sleep: (ms: number) => Promise<void>;
  random?: () => number;
  log?: (line: string) => void;
}): Promise<IdleTickResult> {
  const budget = budgets.get(input.accountId);
  if (!input.enabled) return { ran: null, reason: "disabled", pages: 0, budget };
  if (input.paused?.()) return { ran: null, reason: "paused", pages: 0, budget };
  if (input.urgentWaiting()) return { ran: null, reason: "urgent", pages: 0, budget };
  if (input.busy()) return { ran: null, reason: "busy", pages: 0, budget };
  if (!accountIsIdle(input.accountId, input.now, input.idleMs, input.startedAt)) {
    return { ran: null, reason: "not-idle", pages: 0, budget };
  }
  if (remainingDailyPages(budget, input.now, input.dailyLimit) <= 0) {
    return { ran: null, reason: "budget", pages: 0, budget };
  }
  const kind = nextIdleKind(budget?.lastKind ?? null);
  if (shouldYieldIdleRefresh(input.urgentWaiting())) {
    return { ran: null, reason: "yielded", pages: 0, budget };
  }
  const pages = await input.refresh[kind]();
  const next = addIdlePages(budget, pages, input.now, kind);
  budgets.set(input.accountId, next);
  input.log?.(`[fanlink:reposo] tipo=${kind} paginas=${pages} cupo=${remainingDailyPages(next, input.now, input.dailyLimit)}`);
  if (pages > 0 && !shouldYieldIdleRefresh(input.urgentWaiting())) {
    await input.sleep(idlePageGapMs(input.gapMs, input.jitterMs, input.random ?? Math.random));
  }
  return { ran: kind, reason: "ok", pages, budget: next };
}
