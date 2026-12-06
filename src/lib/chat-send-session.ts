import {
  acceptSend,
  applyDiscardResult,
  expireStuckSending,
  laneKey,
  runnableJobIds,
  shouldWarnOnLeave,
  type LaneHold,
  type OutboundSend,
  type VaultAttachment,
} from "./send-queue.ts";
import { friendlyOfReason } from "./of-reject-reason.ts";

export const REAL_SEND_OFF_REASON = "Envío real desactivado";
/**
 * Tope de espera del transporte en el navegador. Con prioridad «send», la cola
 * solo retrasa el envío lo que tarde la petición en curso más el hueco de 1,5 s;
 * los 45 s cubren la respuesta de OnlyFans o el navegador, no la espera en cola.
 * Si se cumple, la burbuja pasa a «Pendiente de confirmar». No se reintenta solo.
 * Un reintento del usuario reutiliza el mismo clientId: el servidor no lo vuelve
 * a mandar si esa clave ya existe (replayOf / claimSend).
 */
export const SEND_WAIT_MS = 45_000;
/** Tope del POST en vuelo: como el margen de 3 minutos del lease. Luego se libera el hilo. */
export const SEND_INFLIGHT_MS = 180_000;

function cleanTag(value: string | null | undefined): string | null {
  const handle = value?.replace(/^@/, "").trim() ?? "";
  return /^[A-Za-z0-9._]{2,40}$/.test(handle) ? handle : null;
}

export type SendTransportResult = {
  sent: boolean;
  reason: string | null;
  messageId: string | null;
  retry?: boolean;
};

export type SendTransport = (job: OutboundSend) => Promise<SendTransportResult>;

export type ComposerSend = {
  body: string;
  creatorId: string;
  threadKey: string;
  fanKey: string | null;
  priceCents: number | null;
  priceLabel: string | null;
  vault: VaultAttachment[];
  tagHandle?: string | null;
  replyToMessageId?: string | null;
};

export type PressResult =
  | { action: "newline" }
  | { action: "ignored" }
  | { action: "blocked"; reason: string }
  | { action: "duplicate" }
  | { action: "queued"; clientId: string };

/**
 * La cola no vive en la página. Cambiar de sección desmonta Mensajes y el
 * `beforeunload` no salta: este store sigue con los envíos y el transporte.
 * La fila en el servidor sigue naciendo cuando el envío llega, no al encolar.
 */
export function createChatSendSession(options?: {
  now?: () => number;
  uuid?: () => string;
  transport?: SendTransport;
  waitMs?: number;
  inFlightMs?: number;
  /** Para tests: dispara pump al vencer el tope de inFlight, con reloj simulado. */
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (id: unknown) => void;
}) {
  let jobs: OutboundSend[] = [];
  let holds: LaneHold[] = [];
  let transport: SendTransport = options?.transport ?? (async () => ({
    sent: false,
    reason: "Sin transporte",
    messageId: null,
  }));
  const listeners = new Set<() => void>();
  const running = new Set<string>();
  /** POST aún vivo: clientId → instante en que salió. */
  const inFlight = new Map<string, number>();
  let flightTimer: unknown = null;
  const waiters: Array<() => void> = [];

  function armFlightTimer() {
    const cancel = options?.cancel ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
    const schedule = options?.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    if (flightTimer != null) cancel(flightTimer);
    flightTimer = null;
    if (inFlight.size === 0) return;
    const now = (options?.now ?? Date.now)();
    const flightMs = options?.inFlightMs ?? SEND_INFLIGHT_MS;
    let delay: number | null = null;
    for (const started of inFlight.values()) {
      const left = started + flightMs - now;
      if (delay == null || left < delay) delay = left;
    }
    if (delay == null) return;
    flightTimer = schedule(() => {
      flightTimer = null;
      pump();
    }, Math.max(0, delay));
    unrefTimer(flightTimer);
  }
  let ownerId: string | null = null;

  function emit() {
    for (const listener of listeners) listener();
  }

  function settle() {
    if (running.size > 0) return;
    const pending = waiters.splice(0);
    for (const resolve of pending) resolve();
  }

  function setJobs(next: OutboundSend[]) {
    jobs = next;
    emit();
  }

  function patch(clientId: string, partial: Partial<OutboundSend>) {
    setJobs(jobs.map((job) => job.clientId === clientId ? { ...job, ...partial } : job));
  }

  function releaseHold(clientId: string) {
    const next = holds.filter((hold) => hold.clientId !== clientId);
    if (next.length !== holds.length) holds = next;
  }

  function clearQueue() {
    jobs = [];
    holds = [];
    running.clear();
    inFlight.clear();
    if (flightTimer != null) {
      (options?.cancel ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>)))(flightTimer);
      flightTimer = null;
    }
    waiters.splice(0);
    emit();
  }

  function applyTransportResult(clientId: string, result: SendTransportResult) {
    const current = jobs.find((item) => item.clientId === clientId);
    if (!current || current.state === "sent") return;
    if (result.sent) {
      patch(clientId, { state: "sent", messageId: result.messageId, reason: null, retryable: undefined });
      releaseHold(clientId);
      return;
    }
    if (result.reason === "Pendiente de confirmar") {
      patch(clientId, { state: "awaiting", reason: result.reason, retryable: false });
      releaseHold(clientId);
      return;
    }
    // Rechazo tardío de OnlyFans: sent:false con motivo. Una excepción no llega aquí.
    patch(clientId, { state: "error", reason: chatterReason(result.reason), retryable: result.retry !== false });
  }

  async function deliver(job: OutboundSend) {
    const deadline = sendDeadline(options?.waitMs ?? SEND_WAIT_MS);
    const signal = deadline.signal;
    const work = transport(job);
    inFlight.set(job.clientId, (options?.now ?? Date.now)());
    armFlightTimer();
    work.then(
      (result) => applyTransportResult(job.clientId, result),
      () => undefined,
    ).finally(() => {
      inFlight.delete(job.clientId);
      armFlightTimer();
      pump();
      settle();
    });
    try {
      const result = await waitForSend(work, signal);
      applyTransportResult(job.clientId, result);
    } catch {
      const current = jobs.find((item) => item.clientId === job.clientId);
      if (current?.state === "sent") {
        // ya confirmado
      } else if (!current || current.state === "sending" || current.state === "awaiting") {
        if (current?.state !== "awaiting") {
          patch(job.clientId, { state: "awaiting", reason: "Pendiente de confirmar" });
        }
      }
    } finally {
      deadline.done();
    }
  }

  function pump() {
    const now = (options?.now ?? Date.now)();
    const expired = expireStuckSending(jobs, now, options?.waitMs ?? SEND_WAIT_MS);
    if (expired.expiredIds.length > 0) {
      jobs = expired.jobs.map((job) => (
        expired.expiredIds.includes(job.clientId) && job.state === "awaiting" && !job.reason
          ? { ...job, reason: "Pendiente de confirmar" }
          : job
      ));
      emit();
    }
    const flightMs = options?.inFlightMs ?? SEND_INFLIGHT_MS;
    let flightExpired = false;
    for (const [id, started] of [...inFlight]) {
      if (now - started < flightMs) continue;
      inFlight.delete(id);
      flightExpired = true;
      const current = jobs.find((item) => item.clientId === id);
      if (current && current.state === "sending") {
        patch(id, { state: "awaiting", reason: "Pendiente de confirmar" });
      }
    }
    if (flightExpired) armFlightTimer();
    const ids = runnableJobIds(jobs, holds);
    for (const id of ids) {
      if (running.has(id)) continue;
      const job = jobs.find((item) => item.clientId === id);
      if (!job || job.state !== "queued") continue;
      const busy = jobs.some((item) => laneKey(item) === laneKey(job) && inFlight.has(item.clientId));
      if (busy) continue;
      running.add(id);
      patch(id, { state: "sending", reason: null, sendingAt: (options?.now ?? Date.now)() });
      const sending = jobs.find((item) => item.clientId === id) ?? job;
      void deliver({ ...sending, state: "sending" }).finally(() => {
        running.delete(id);
        pump();
        settle();
      });
    }
    settle();
  }

  function submit(input: ComposerSend & { realSend: boolean; now?: number }): PressResult {
    const body = input.body.trim();
    if (!body || !input.creatorId || !input.threadKey) return { action: "ignored" };
    if (!input.realSend) return { action: "blocked", reason: REAL_SEND_OFF_REASON };
    const now = input.now ?? (options?.now ?? Date.now)();
    const next: Omit<OutboundSend, "state"> = {
      clientId: (options?.uuid ?? (() => crypto.randomUUID()))(),
      creatorId: input.creatorId,
      threadKey: input.threadKey,
      fanKey: input.fanKey,
      body,
      priceCents: input.priceCents,
      priceLabel: input.priceLabel,
      vault: input.vault.map((item) => ({ id: item.id, name: item.name, ...(typeof item.free === "boolean" ? { free: item.free } : {}) })),
      tagHandle: cleanTag(input.tagHandle),
      replyToMessageId: input.replyToMessageId && /^\d{1,18}$/.test(input.replyToMessageId) ? input.replyToMessageId : null,
      at: now,
      messageId: null,
      reason: null,
    };
    const decision = acceptSend(jobs, next, now);
    if (!decision.accepted) return { action: "duplicate" };
    setJobs(decision.jobs);
    pump();
    return { action: "queued", clientId: next.clientId };
  }

  return {
    getJobs(): OutboundSend[] {
      return jobs;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setTransport(next: SendTransport) {
      transport = next;
    },
    setHolds(next: LaneHold[]) {
      holds = next;
      pump();
    },
    /** Enter envía. Mayúsculas+Enter es un salto de línea y no encola. */
    press(input: ComposerSend & { key: string; shiftKey: boolean; composing?: boolean; realSend: boolean; now?: number }): PressResult {
      if (input.composing) return { action: "ignored" };
      if (input.key === "Enter" && input.shiftKey) return { action: "newline" };
      if (input.key !== "Enter") return { action: "ignored" };
      return submit(input);
    },
    submit,
    retry(clientId: string, source?: OutboundSend) {
      const local = jobs.find((job) => job.clientId === clientId);
      if (local) {
        if (local.state !== "error" || local.retryable === false) return;
        patch(clientId, { state: "queued", reason: null });
        pump();
        return;
      }
      if (!source || source.state === "sent" || source.state === "awaiting") return;
      const queued: OutboundSend = { ...source, clientId, state: "queued", reason: null, messageId: null };
      const next = [...jobs];
      const index = next.findIndex((row) => row.creatorId === queued.creatorId && row.threadKey === queued.threadKey);
      if (index < 0) next.push(queued);
      else next.splice(index, 0, queued);
      setJobs(next);
      pump();
    },
    /** El servidor ya casó el envío: la copia local toma ese id y deja de decir pendiente. */
    noteMatches(matches: readonly { clientId: string; messageId: string }[]) {
      if (matches.length === 0) return;
      const byId = new Map(matches.map((match) => [match.clientId, match.messageId]));
      let changed = false;
      const next = jobs.map((job) => {
        const messageId = byId.get(job.clientId);
        if (!messageId || (job.state !== "awaiting" && job.state !== "sent")) return job;
        if (job.messageId === messageId && job.state === "sent" && job.reason == null) return job;
        changed = true;
        return { ...job, state: "sent" as const, messageId, reason: null };
      });
      if (changed) setJobs(next);
    },
    noteFailure(clientId: string, reason: string) {
      if (!jobs.some((job) => job.clientId === clientId)) return;
      patch(clientId, { state: "error", reason });
    },
    /** Solo si el servidor aceptó el descarte. Si no, la cola se queda. */
    remove(clientId: string) {
      const next = applyDiscardResult(jobs, clientId, { ok: true });
      if (next.length !== jobs.length) setJobs(next);
      pump();
    },
    shouldWarn(): boolean {
      return shouldWarnOnLeave(jobs);
    },
    whenIdle(): Promise<void> {
      if (running.size === 0) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
    /** Vacía la cola de este navegador. No cambia el usuario atado. */
    reset() {
      clearQueue();
    },
    /** Si entra otro usuario, se tira la cola anterior. Un vacío mientras la sesión carga no la toca. */
    bindUser(userId: string | null, options?: { pending?: boolean }) {
      if (options?.pending && !userId) return;
      if (userId === ownerId) return;
      ownerId = userId;
      clearQueue();
    },
  };
}

function unrefTimer(timer: unknown): void {
  if (timer && typeof timer === "object" && "unref" in timer && typeof (timer as { unref?: unknown }).unref === "function") {
    (timer as { unref: () => void }).unref();
  }
}

export function sendDeadline(ms: number): { signal: AbortSignal; done: () => void; timer: ReturnType<typeof setTimeout> } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  unrefTimer(timer);
  return {
    signal: controller.signal,
    done: () => clearTimeout(timer),
    timer,
  };
}

export function waitForSend<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const fail = () => reject(abortError());
    signal.addEventListener("abort", fail, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", fail));
  });
}

function abortError(): Error {
  const error = new Error("No se envió");
  error.name = "AbortError";
  return error;
}

/** Motivo para el chatter: sin URLs ni texto interminable. */
export function chatterReason(reason: string | null | undefined): string {
  const text = (reason ?? "").replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
  return friendlyOfReason(text || "No se envió").slice(0, 180);
}

export const chatSendSession = createChatSendSession();
