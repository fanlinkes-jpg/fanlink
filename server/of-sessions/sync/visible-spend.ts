import { accountApiSendWaiting, accountApiUiWaiting, accountApiVaultWaiting, awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import type { PhaseTimer } from "./phase-timer.ts";
import { collectFanSpend } from "./fan-spend.ts";
import { signedHeaders } from "./of-chat-api.ts";
import type { SignRules } from "./of-sign.ts";
import type { ReadSql } from "./store.ts";

/** Un GET /users/{id} sin respuesta en este tiempo se corta: antes ocupaba el turno de la cuenta sin límite. */
export const SPEND_GET_TIMEOUT_MS = 20_000;
/** Si un GET de gasto se corta o no responde, no se guarda «sin dato» y el panel reintenta tras este plazo. */
export const SPEND_NO_RESPONSE_RETRY_MS = 15_000;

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
  /** Tiempos por tramos (hueco de la cuenta y red) y peticiones hechas o cedidas. */
  phases?: PhaseTimer;
}): Promise<VisibleSpendResult> {
  const fanIds = [...new Set(input.fanIds.filter((id) => /^\d{1,20}$/.test(id)))].slice(0, 10);
  const cardIds = new Set((input.cardIds ?? []).filter((id) => /^\d{1,20}$/.test(id)));
  // Peticiones que esta pasada ya hizo: la primera nunca se cede a una apertura de hilo (así avanza siempre), las demás sí.
  let made = 0;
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
      // CDF-49: si hay un envío esperando, se suelta el turno ya (no se pide este fan): el envío no espera a nadie.
      if (accountApiSendWaiting(input.accountId)) {
        input.phases?.count("cedidas");
        return { ok: false, status: 0, body: null, retryAfterMs: 0, sessionRejected: false, yielded: true };
      }
      // La bóveda abierta y la apertura de un hilo («ui») también van antes que el gasto, pero la pasada siempre hace
      // al menos UNA petición: si cediera antes de la primera, con la bóveda abierta (hasta 60 s) cada reintento del
      // panel volvía a esperar su turno en la cola, cedía sin leer nada y se pedía otra vez, en bucle.
      if (made > 0 && (accountApiVaultWaiting(input.accountId) || accountApiUiWaiting(input.accountId))) {
        input.phases?.count("cedidas");
        return { ok: false, status: 0, body: null, retryAfterMs: 0, sessionRejected: false, yielded: true };
      }
      made += 1;
      input.phases?.count("peticiones");
      // Todos los GET (también los /users/{id}) respetan el hueco por cuenta: lastRequestAt reserva el turno.
      const gapAt = input.now();
      await awaitAccountGap(input.accountId, input.now, input.sleep, REQUEST_GAP_MS);
      input.phases?.add("hueco", input.now() - gapAt);
      const netAt = input.now();
      let response: Response;
      try {
        response = await input.fetch(`https://onlyfans.com${path}`, {
          method: "GET",
          headers: signedHeaders(input.rules, path, input.auth, input.now()),
          signal: AbortSignal.timeout(SPEND_GET_TIMEOUT_MS),
        });
      } catch {
        // Sin respuesta (corte o tiempo agotado): no se trata como «sin gasto». Los fans no leídos quedan fuera
        // de byFan (el cliente no guarda null) y el panel reintenta tras SPEND_NO_RESPONSE_RETRY_MS. No es un 429.
        input.phases?.add("red", input.now() - netAt);
        input.phases?.count("sin_respuesta");
        return { ok: false, status: 0, body: null, retryAfterMs: SPEND_NO_RESPONSE_RETRY_MS, sessionRejected: false };
      }
      const retryHeader = response.headers.get("retry-after");
      let body: unknown = null;
      if (response.ok) body = await response.json().catch(() => null);
      else await response.body?.cancel().catch(() => undefined);
      input.phases?.add("red", input.now() - netAt);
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
  if (result.stopped && result.stopped.retryAfterMs > 0 && !result.stopped.yielded && result.stopped.status !== 0) input.onBlock?.("429");
  if (result.stopped?.status === 400) input.onBlock?.("400");
  const stoppedEarly = result.stopped != null && (result.stopped.sessionRejected || result.stopped.retryAfterMs > 0 || result.stopped.status === 400 || result.stopped.status === 0 || result.stopped.yielded === true);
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
