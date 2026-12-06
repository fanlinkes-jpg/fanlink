import { friendlyOfReason } from "./of-reject-reason.ts";

export const DOUBLE_ENTER_MS = 1_000;
/** Tope de un pending sin motivo: como el de 3 min del POST en vuelo. Luego es «Pendiente de confirmar». */
export const PENDING_EXPIRE_MS = 180_000;

export type SendJobState = "queued" | "sending" | "error" | "awaiting" | "sent";

export type SendJob = {
  clientId: string;
  creatorId: string;
  threadKey: string;
  body: string;
  at: number;
  state: SendJobState;
};

export type VaultAttachment = { id: string; name: string; free?: boolean };

/** Lo que el compositor suelta al pulsar Enter. La cola solo mira el cuerpo y el hilo. */
export type OutboundSend = SendJob & {
  sendingAt?: number;
  fanKey: string | null;
  priceCents: number | null;
  priceLabel: string | null;
  vault: VaultAttachment[];
  messageId: string | null;
  reason: string | null;
  tagHandle: string | null;
  replyToMessageId?: string | null;
  /** false: un 409 de ya enviado / sellado no ofrece Reintentar. */
  retryable?: boolean;
};

export type ComposerDraft = {
  body: string;
  priceCents: number | null;
  priceLabel: string | null;
  vault: VaultAttachment[];
};

export type LaneHold = {
  clientId: string;
  creatorId: string;
  threadKey: string;
};

/** Enter envía. Mayúsculas+Enter y la composición del teclado no. */
export function enterSendsMessage(key: string, shiftKey: boolean, composing = false): boolean {
  if (composing) return false;
  return key === "Enter" && !shiftKey;
}

/**
 * Un doble Enter con el mismo cuerpo, en el mismo hilo y en menos de un segundo,
 * no crea otro envío. Cada pulsación aceptada trae su propio clientId.
 */
export function acceptSend<T extends Omit<SendJob, "state">>(
  jobs: readonly (T & { state: SendJobState })[],
  next: T,
  now: number,
): { jobs: (T & { state: SendJobState })[]; accepted: boolean } {
  const duplicate = jobs.some((job) => (
    job.creatorId === next.creatorId
    && job.threadKey === next.threadKey
    && job.body === next.body
    && now - job.at < DOUBLE_ENTER_MS
  ));
  if (duplicate) return { jobs: [...jobs], accepted: false };
  return { jobs: [...jobs, { ...next, state: "queued" }], accepted: true };
}

export function laneKey(job: { creatorId: string; threadKey: string }): string {
  return `${job.creatorId}\0${job.threadKey}`;
}

/**
 * Un envío por hilo, en orden. Un error o un descartado no frena los textos nuevos.
 * Una fila «sending» o un pending no caducado (hold) sí los frena, para no adelantar
 * un POST que sigue vivo. Awaiting y enviado no se vuelven a lanzar.
 */
export function runnableJobIds(jobs: readonly SendJob[], holds: readonly LaneHold[] = []): string[] {
  const lanes = new Map<string, SendJob[]>();
  for (const job of jobs) {
    const key = laneKey(job);
    const list = lanes.get(key) ?? [];
    list.push(job);
    lanes.set(key, list);
  }
  const ids: string[] = [];
  for (const list of lanes.values()) {
    const head = list[0];
    if (!head) continue;
    const blocked = holds.some((hold) => (
      hold.creatorId === head.creatorId
      && hold.threadKey === head.threadKey
    ));
    if (blocked) continue;
    for (const job of list) {
      if (job.state === "sent" || job.state === "awaiting" || job.state === "error") continue;
      if (job.state === "sending") break;
      ids.push(job.clientId);
      break;
    }
  }
  return ids;
}

export function bubbleCaption(state: SendJobState, reason: string | null): string | null {
  if (state === "queued" || state === "sending") return "Enviando…";
  if (state === "awaiting") return "Pendiente de confirmar";
  if (state === "error" && reason?.trim() === "Envío en seco") return "Envío en seco";
  if (state === "error") {
    const text = reason?.trim();
    if (!text || text === "no enviado") return "No se envió";
    return `No se envió: ${friendlyOfReason(text)}`;
  }
  return null;
}

/** Pieza del servidor (pendingOut). «Marcar como revisado» solo si sigue pendiente de confirmar. */
export function pendingCaption(item: {
  scheduledAt: string | null;
  authorName: string | null;
  status: "pending" | "error" | "sending";
  stale?: boolean;
  errorReason: string | null;
}): string {
  if (item.status === "sending" && item.stale) return "Hay que resolver";
  if (item.status === "sending") return "Enviando…";
  if (item.status === "error") return bubbleCaption("error", item.errorReason) ?? "No se envió";
  if (item.scheduledAt) return `Pendiente · programado ${item.scheduledAt.slice(0, 16).replace("T", " ")} · ${item.authorName ?? "Sin datos"} · no enviado`;
  if (item.errorReason === "Pendiente de confirmar") return "Pendiente de confirmar";
  return "Pendiente · no enviado";
}

/** Acciones de la burbuja del servidor. Un error «no enviado» no ofrece revisar, sí descartar. */
export function pendingBubbleActions(
  item: { status: string; errorReason: string | null; dedupeKey?: string | null; authorId: string | null; stale?: boolean; scheduledAt?: string | null; createdAt?: string | null; claimedAt?: string | null },
  userId: string | null,
  role: string | null,
  now = Date.now(),
): { retry: boolean; discard: boolean; review: boolean; restore: boolean; resolveStale: boolean; menu: boolean } {
  const settled = settlePendingOut([item], now)[0] ?? item;
  const mine = settled.authorId != null && settled.authorId === userId;
  const failed = settled.status === "error";
  const awaiting = settled.status === "pending" && settled.errorReason === "Pendiente de confirmar";
  const dry = item.errorReason === "Envío en seco";
  const retry = failed && mine && !item.dedupeKey && !dry && item.errorReason !== "Pendiente de confirmar";
  const discard = failed && mine;
  const review = awaiting && role === "owner";
  const restore = retry;
  const resolveStale = item.status === "sending" && item.stale === true;
  return { retry, discard, review, restore, resolveStale, menu: discard || retry || restore || review || resolveStale };
}

/** Un «sending» que no vuelve pasa a error. No reenvía. */
export function expireStuckSending<T extends SendJob>(
  jobs: readonly T[],
  now: number,
  waitMs: number,
): { jobs: T[]; expiredIds: string[] } {
  const expiredIds: string[] = [];
  const next = jobs.map((job) => {
    const started = "sendingAt" in job && typeof (job as T & { sendingAt?: number }).sendingAt === "number"
      ? (job as T & { sendingAt?: number }).sendingAt ?? job.at
      : job.at;
    if (job.state !== "sending" || now - started < waitMs) return job;
    expiredIds.push(job.clientId);
    return { ...job, state: "awaiting" as const };
  });
  return { jobs: expiredIds.length > 0 ? next : [...jobs], expiredIds };
}

/**
 * Opción G: no se crea la fila al encolar. El aviso de beforeunload cubre la cola
 * del navegador (en espera, enviando o en error). Enviado y pendiente de confirmar
 * ya están en el servidor y no avisan.
 */
export function shouldWarnOnLeave(jobs: readonly { state: SendJobState }[]): boolean {
  return jobs.some((job) => job.state === "queued" || job.state === "sending" || job.state === "error");
}

export type OutboundBubble = {
  clientId: string;
  creatorId: string;
  threadKey: string;
  body: string;
  messageId: string | null;
};

/** Quita la burbuja optimista cuando el mensaje real ya está en el hilo. No deja dos. */
export function reconcileBubbles<B extends OutboundBubble>(
  local: readonly B[],
  messages: readonly { messageKey: string; creatorId: string; threadKey: string }[],
): B[] {
  const seen = new Set<string>();
  const out: B[] = [];
  for (const bubble of local) {
    const key = `${bubble.creatorId}\0${bubble.threadKey}\0${bubble.clientId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (bubble.messageId && messages.some((message) => (
      message.messageKey === bubble.messageId
      && message.creatorId === bubble.creatorId
      && message.threadKey === bubble.threadKey
    ))) continue;
    out.push(bubble);
  }
  return out;
}

/** El pendiente del servidor no se pinta si la burbuja local de ese id ya está. */
export function pendingBesideLocal<P extends { id: string; creatorId: string; threadKey: string | null }>(
  pending: readonly P[],
  local: readonly { clientId: string; creatorId: string; threadKey: string }[],
): P[] {
  const ids = new Set(local.map((bubble) => `${bubble.creatorId}\0${bubble.threadKey}\0${bubble.clientId}`));
  return pending.filter((item) => item.threadKey != null && !ids.has(`${item.creatorId}\0${item.threadKey}\0${item.id}`));
}

export function priceLabelFromCents(cents: number | null): string | null {
  if (cents == null || cents <= 0) return null;
  return `$${(cents / 100).toFixed(2)}`;
}

/** Una fila propia en sending, o un pending no caducado, frena el hilo. Error, descartado y «Pendiente de confirmar» no. */
export type PendingHoldItem = {
  id: string;
  creatorId: string;
  threadKey: string | null;
  status: string;
  authorId: string | null;
  stale?: boolean;
  scheduledAt?: string | null;
  errorReason?: string | null;
  createdAt?: string | null;
  claimedAt?: string | null;
};

/** Un pending sin motivo y no programado caduca al tope y pasa a «Pendiente de confirmar». */
export function settlePendingOut<T extends {
  status: string;
  scheduledAt?: string | null;
  errorReason?: string | null;
  createdAt?: string | null;
  claimedAt?: string | null;
}>(items: readonly T[], now: number, capMs = PENDING_EXPIRE_MS): T[] {
  return items.map((item) => {
    if (item.status !== "pending" || item.scheduledAt) return item;
    if (item.errorReason === "Pendiente de confirmar" || item.errorReason === "Envío en seco") return item;
    const stamp = Date.parse(item.claimedAt ?? item.createdAt ?? "");
    if (!Number.isFinite(stamp) || now - stamp < capMs) return item;
    return { ...item, errorReason: "Pendiente de confirmar" };
  });
}

export function holdsForUser(
  items: readonly PendingHoldItem[],
  userId: string | null,
  now = Date.now(),
): LaneHold[] {
  if (!userId) return [];
  return settlePendingOut(items, now).flatMap((item) => (
    holdsAfterReload(item, userId)
      ? [{ clientId: item.id, creatorId: item.creatorId, threadKey: item.threadKey! }]
      : []
  ));
}

function holdsAfterReload(
  item: {
    threadKey: string | null;
    status: string;
    authorId: string | null;
    stale?: boolean;
    scheduledAt?: string | null;
    errorReason?: string | null;
  },
  userId: string,
): boolean {
  if (item.authorId !== userId || !item.threadKey || item.stale === true) return false;
  if (item.status === "sending") return true;
  if (item.status !== "pending" || item.scheduledAt) return false;
  return item.errorReason !== "Pendiente de confirmar" && item.errorReason !== "Envío en seco";
}

/** Descartar solo saca el envío si el servidor dijo que sí. Un 403 deja la cola igual. */
export function applyDiscardResult<T extends { clientId: string }>(
  jobs: readonly T[],
  clientId: string,
  result: { ok: boolean },
): T[] {
  if (!result.ok) return [...jobs];
  return jobs.filter((job) => job.clientId !== clientId);
}

/** Recuperar y reintentar usan el precio y las piezas que guardó el servidor. */
export function draftFromPending(item: {
  body: string;
  priceCents: number | null;
  vault: readonly VaultAttachment[];
}): ComposerDraft {
  return draftFromRejected({
    body: item.body,
    priceCents: item.priceCents,
    priceLabel: priceLabelFromCents(item.priceCents),
    vault: item.vault.map((piece) => ({ id: piece.id, name: piece.name, ...(typeof piece.free === "boolean" ? { free: piece.free } : {}) })),
  });
}
export function draftFromRejected(draft: ComposerDraft): ComposerDraft {
  return {
    body: draft.body,
    priceCents: draft.priceCents,
    priceLabel: draft.priceLabel,
    vault: draft.vault.map((item) => ({ id: item.id, name: item.name, ...(typeof item.free === "boolean" ? { free: item.free } : {}) })),
  };
}
