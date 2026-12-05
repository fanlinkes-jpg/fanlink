import { accountApiYieldWaiting, awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import { collectFanSpend } from "./fan-spend.ts";
import { signedHeaders } from "./of-chat-api.ts";
import type { SignRules } from "./of-sign.ts";
import type { ReadSql } from "./store.ts";

export type VisibleSpendResult = {
  byFan: Record<string, number | null>;
  /** Milisegundos hasta reintentar. 0 si no hay que esperar. */
  retryAfterMs: number;
  /** Pausa o sesión rechazada: no se llamó a OnlyFans. */
  blocked: boolean;
};

/** Leer el gasto no es escribir. Dueña o permiso de mensajes. */
export function canReadFanSpend(role: string, perms: readonly string[]): boolean {
  return role === "owner" || perms.includes("mensajes");
}

/** Sesión rechazada o identidad que no coincide. La pausa se mira aparte. */
export function spendReadsBlocked(account: { sessionRejected: boolean; identityState: string }): boolean {
  return account.sessionRejected || account.identityState === "mismatch";
}

/** No llama a OnlyFans. La pausa dice cuánto falta; la sesión rechazada no reintenta sola. */
export function blockedVisibleSpend(pauseUntil: number | null, readsBlocked: boolean, now: number): VisibleSpendResult | null {
  if (pauseUntil == null && !readsBlocked) return null;
  return {
    byFan: {},
    retryAfterMs: pauseUntil == null ? 0 : Math.max(1_000, pauseUntil - now),
    blocked: true,
  };
}

export async function runVisibleFanSpend(input: {
  accountId: string;
  creatorId: string;
  fanIds: readonly string[];
  cardIds?: readonly string[];
  /** Gasto ya guardado en of_chat_thread: no se vuelve a pedir. */
  knownSpend?: ReadonlyMap<string, number | null>;
  auth: { cookie: string; userId: string; xBc: string };
  rules: SignRules;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  sql: ReadSql;
  log?: (line: string) => void;
  onSessionRejected?: () => Promise<void> | void;
  onBlock?: (reason: "400" | "429") => void;
  /** 0..1, para el reintento tras ceder el turno. Solo cambia en los tests. */
  random?: () => number;
}): Promise<VisibleSpendResult> {
  const fanIds = [...new Set(input.fanIds.filter((id) => /^\d{1,20}$/.test(id)))].slice(0, 10);
  const cardIds = new Set((input.cardIds ?? []).filter((id) => /^\d{1,20}$/.test(id)));
  const result = await collectFanSpend({
    accountId: input.accountId,
    creatorId: input.creatorId,
    threads: fanIds.map((id) => ({ fanKey: id, spentCents: input.knownSpend?.get(id) ?? null })),
    visibleIds: fanIds,
    cardIds,
    refreshList: false,
    now: input.now(),
    log: input.log,
    request: async (path) => {
      // CDF-49: entre fan y fan, si hay un envío esperando, se suelta el turno (no se pide este fan).
      if (accountApiYieldWaiting(input.accountId)) {
        return { ok: false, status: 0, body: null, retryAfterMs: 0, sessionRejected: false, yielded: true };
      }
      // Todos los GET (también los /users/{id}) respetan el hueco por cuenta: lastRequestAt reserva el turno.
      await awaitAccountGap(input.accountId, input.now, input.sleep, REQUEST_GAP_MS);
      const response = await input.fetch(`https://onlyfans.com${path}`, {
        method: "GET",
        headers: signedHeaders(input.rules, path, input.auth, input.now()),
      });
      const retryHeader = response.headers.get("retry-after");
      let body: unknown = null;
      if (response.ok) body = await response.json().catch(() => null);
      else await response.body?.cancel().catch(() => undefined);
      return {
        ok: response.ok,
        status: response.status,
        body,
        retryAfterMs: response.status === 429 ? retryHeaderMs(retryHeader) : 0,
        sessionRejected: response.status === 401,
      };
    },
  });
  if (result.stopped?.sessionRejected) await input.onSessionRejected?.();
  // Un yield por envío no es un 429: no se pausa la cuenta.
  if (result.stopped && result.stopped.retryAfterMs > 0 && !result.stopped.yielded) input.onBlock?.("429");
  if (result.stopped?.status === 400) input.onBlock?.("400");
  const stoppedEarly = result.stopped != null && (result.stopped.sessionRejected || result.stopped.retryAfterMs > 0 || result.stopped.status === 400 || result.stopped.yielded === true);
  const byFan: Record<string, number | null> = {};
  for (const id of fanIds) {
    if (!result.byFan.has(id)) {
      if (!stoppedEarly) byFan[id] = null;
      continue;
    }
    const cents = result.byFan.get(id);
    if (cents == null) {
      if (!stoppedEarly) byFan[id] = null;
      continue;
    }
    byFan[id] = cents;
    await input.sql.query(
      "update of_chat_thread set spent_cents = $3 where creator_id = $1 and fan_key = $2 and spent_cents is null",
      [input.creatorId, id, cents],
    );
  }
  return {
    byFan,
    retryAfterMs: result.stopped?.yielded ? yieldRetryMs((input.random ?? Math.random)()) : result.stopped?.retryAfterMs ?? 0,
    blocked: false,
  };
}

/** Tras ceder el turno a un envío, el panel reintenta entre 1,5 y 3 s después, no al instante. */
export function yieldRetryMs(unit: number): number {
  const span = Number.isFinite(unit) ? Math.min(1, Math.max(0, unit)) : 0;
  return REQUEST_GAP_MS + Math.round(span * REQUEST_GAP_MS);
}

function retryHeaderMs(header: string | null): number {
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  return 15_000;
}


/** Escribe el gasto ya leído en of_chat_thread. Pisa el valor anterior: es el refresco incremental. */
export async function saveFanSpendCents(sql: ReadSql, creatorId: string, byFan: ReadonlyMap<string, number | null>): Promise<number> {
  let wrote = 0;
  for (const [fanKey, cents] of byFan) {
    if (cents == null || !/^\d{1,20}$/.test(fanKey)) continue;
    await sql.query("update of_chat_thread set spent_cents = $3 where creator_id = $1 and fan_key = $2", [creatorId, fanKey, cents]);
    wrote += 1;
  }
  return wrote;
}
