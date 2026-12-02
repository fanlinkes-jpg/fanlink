import { accountApiBusy, accountApiUrgentWaiting, REQUEST_GAP_MS, withAccountApi } from "./api-list-pace.ts";
import { collectFanSpend } from "./fan-spend.ts";
import { signedGet, syncOfUserLists, type OfGet, type OfPage } from "./of-user-lists.ts";
import { saveFanSpendCents } from "./visible-spend.ts";
import { walkVault } from "./vault-walk.ts";
import type { ReadSql } from "./store.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import {
  canStartIdleRefresh,
  idlePageGapMs,
  idleRefreshDailyPages,
  idleRefreshEnabled,
  idleRefreshGapMs,
  idleRefreshIdleMs,
  idleRefreshJitterMs,
  remainingDailyPages,
  runIdleRefreshTick,
  type IdleRefreshKind,
} from "./idle-refresh.ts";

const spendCursor = new Map<string, number>();
const vaultCursor = new Map<string, number>();

export function clearIdleRefreshRun(): void {
  spendCursor.clear();
  vaultCursor.clear();
}

export type IdleAccount = {
  id: string;
  creatorId: string;
  identityState: string;
  sessionRejected?: boolean;
};

export type IdleSessions = {
  listAccounts: () => Promise<Array<{ id: string; creatorId: string | null; identityState: string; sessionRejected?: boolean }>>;
  readStorageState: (accountId: string) => Promise<StorageStateFile>;
  netFetch: (accountId: string, kind: "api2-lectura") => typeof fetch;
};

export function idleRefreshEnv(env: NodeJS.ProcessEnv = process.env): {
  enabled: boolean;
  idleMs: number;
  dailyLimit: number;
  gapMs: number;
  jitterMs: number;
} {
  return {
    enabled: idleRefreshEnabled(env),
    idleMs: idleRefreshIdleMs(env),
    dailyLimit: idleRefreshDailyPages(env),
    gapMs: idleRefreshGapMs(env),
    jitterMs: idleRefreshJitterMs(env),
  };
}

/** Un lote pequeño de fans de la cuenta: GET /users/{id} incremental, sin recorrer suscriptores. */
/** Qué hace el reposo cuando OnlyFans corta: pausa de la cuenta ante un 429 o 400, sesión rechazada ante un 401. */
export type IdleBlockHandlers = {
  onRateLimit?: (reason: "429" | "400") => void;
  onSessionRejected?: () => Promise<void> | void;
  /** La cuenta está en pausa (accountPause). Se mira ANTES de cada petición, no solo al empezar el tick. */
  paused?: () => boolean;
};

async function applyBlock(handlers: IdleBlockHandlers | undefined, block: { status?: number | null; retryAfterMs?: number; sessionRejected?: boolean; signatureRejected?: boolean }): Promise<boolean> {
  if (block.sessionRejected || block.status === 401) {
    await handlers?.onSessionRejected?.();
    return true;
  }
  // Un 400 suelto de una lista o de un fan es un fallo de ESA lectura; no pausa la cuenta entera como «firma rechazada».
  // Solo la lectura que dice explícitamente signatureRejected (reglas de firma caducadas) la pausa.
  if (block.signatureRejected) {
    handlers?.onRateLimit?.("400");
    return true;
  }
  if (block.status === 429 || (block.retryAfterMs ?? 0) > 0) {
    handlers?.onRateLimit?.("429");
    return true;
  }
  return false;
}

export async function refreshIdleSpend(input: IdleBlockHandlers & {
  accountId: string;
  creatorId: string;
  sql: ReadSql;
  request: (path: string) => Promise<{
    ok: boolean;
    status: number;
    body: unknown;
    retryAfterMs: number;
    sessionRejected: boolean;
  }>;
  now: number;
  cap: number;
}): Promise<number> {
  const take = Math.max(1, Math.min(10, input.cap));
  const offset = spendCursor.get(input.accountId) ?? 0;
  const rows = await input.sql.query<{ fan_key: string }>(
    "select fan_key from of_chat_thread where creator_id = $1 and fan_key ~ '^[0-9]{1,20}$' order by fan_key offset $2 limit $3",
    [input.creatorId, offset, take],
  );
  const ids = rows.map((row) => row.fan_key);
  spendCursor.set(input.accountId, ids.length < take ? 0 : offset + ids.length);
  if (!ids.length) return 0;
  const read = await collectFanSpend({
    accountId: input.accountId,
    creatorId: input.creatorId,
    threads: ids.map((id) => ({ fanKey: id, spentCents: null })),
    visibleIds: ids,
    refreshList: false,
    request: async (path) => {
      // Cada GET /users/{id} mira la pausa: una pausa que llega a mitad de lote corta el lote.
      if (input.paused?.()) return { ok: false, status: 0, body: null, retryAfterMs: 0, sessionRejected: false };
      return input.request(path);
    },
    now: input.now,
  });
  await saveFanSpendCents(input.sql, input.creatorId, read.byFan);
  if (read.stopped) await applyBlock(input, read.stopped);
  return ids.length;
}

export function idleListGet(input: IdleBlockHandlers & {
  accountId: string;
  get: OfGet;
  urgentWaiting: () => boolean;
  cap: number;
  pages: { count: number };
}): OfGet {
  return async (path) => {
    if (input.paused?.()) return { ok: false, status: 0, body: null, reason: "pausa", stop: true };
    if (input.urgentWaiting() || input.pages.count >= input.cap) {
      return { ok: false, status: 0, body: null, reason: input.urgentWaiting() ? "urgente" : "cupo", stop: true };
    }
    const page = await withAccountApi(input.accountId, () => (input.paused?.() ? Promise.resolve<OfPage>({ ok: false, status: 0, body: null, reason: "pausa", stop: true }) : input.get(path)), "background");
    if (page.reason === "pausa" && page.status === 0) return page;
    input.pages.count += 1;
    if (!page.ok) await applyBlock(input, { status: page.status });
    return page;
  };
}

export async function refreshIdleVault(input: IdleBlockHandlers & {
  creatorId: string;
  accountId: string;
  state: StorageStateFile;
  fetch: typeof fetch;
  sql: ReadSql;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  cap: number;
}): Promise<number> {
  if (input.paused?.()) return 0;
  const offset = vaultCursor.get(input.accountId) ?? 0;
  const walk = await walkVault({
    creatorId: input.creatorId,
    accountId: input.accountId,
    state: input.state,
    fetch: input.fetch,
    sql: input.sql,
    now: input.now,
    sleep: input.sleep,
    offset,
    singlePage: true,
    follow: false,
    background: true,
    budget: Math.max(1, input.cap),
  });
  await applyBlock(input, walk);
  vaultCursor.set(input.accountId, walk.hasMore ? walk.nextOffset : 0);
  return 1;
}

export { canStartIdleRefresh, idlePageGapMs, remainingDailyPages, runIdleRefreshTick };
export type { IdleRefreshKind };
export { accountApiBusy, accountApiUrgentWaiting };
