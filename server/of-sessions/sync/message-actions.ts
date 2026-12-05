import { chatSendGate, type SendAccount } from "../send/gate.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import { sessionForApi, signedHeaders, type SignedChatDeps } from "./of-chat-api.ts";
import { loadSignRules } from "./of-sign.ts";
import type { ReadSql } from "./store.ts";

/**
 * Acciones del menú ⋮ de un mensaje. Rutas leídas del JS público de OnlyFans
 * (static/prod/f/202611271546-053fafb120, módulos 204607, 458723 y 156591,
 * y el menú en 13560.js):
 * - POST   /api2/v2/messages/{id}/like              cuerpo { withUserId }
 * - DELETE /api2/v2/messages/{id}/like              cuerpo { withUserId }
 * - PUT    /api2/v2/messages/{id}/hide              cuerpo { withUserId }
 * - POST   /api2/v2/messages/{id}/pin/user/{fanId}  Pin
 * - DELETE /api2/v2/messages/{id}/pin/user/{fanId}  Desanclar
 * - POST   /api2/v2/posts/{id}/bookmarks            Marcador (el cliente web usa /posts incluso en mensajes)
 * - DELETE /api2/v2/posts/{id}/bookmarks            Eliminar marcador; si hay queueId, cuerpo { chat_group_id }
 * - DELETE /api2/v2/messages/{id}                   Cancelar envío, cuerpo { withUserId }
 * - GET    /api2/v2/reports/reasons
 * - GET    /api2/v2/reports/reasons/{id}/details-options
 * - POST   /api2/v2/messages/{id}/report            cuerpo con reasonId, issues, issue, signature, username, withUserId
 * Escribir con el mismo gate que el envío 1:1 (solo si FANLINK_ENABLE_SEND=true).
 * Unsend: DELETE /api2/v2/messages/{id} con cuerpo { withUserId } (axios data), no query.
 * Like: POST/DELETE /api2/v2/messages/{id}/like con cuerpo { withUserId }.
 * OnlyFans solo deja anular mientras message.cancelSeconds > 0.
 */
export const LIKE_ACTION = "like";
export const UNLIKE_ACTION = "unlike";
export const HIDE_ACTION = "hide";
export const PIN_ACTION = "pin";
export const UNPIN_ACTION = "unpin";
export const BOOKMARK_ACTION = "bookmark";
export const UNBOOKMARK_ACTION = "unbookmark";
export const REPORT_ACTION = "report";
export const UNSEND_ACTION = "unsend";

export type MessageActionName =
  | typeof LIKE_ACTION
  | typeof UNLIKE_ACTION
  | typeof HIDE_ACTION
  | typeof PIN_ACTION
  | typeof UNPIN_ACTION
  | typeof BOOKMARK_ACTION
  | typeof UNBOOKMARK_ACTION
  | typeof REPORT_ACTION
  | typeof UNSEND_ACTION;

export type MessageReportPayload = {
  reasonId: string;
  issue: string;
  signature: boolean;
  username: string;
  name?: string;
  email?: string;
};

export type MessageActionRequest = {
  action: MessageActionName;
  messageId: string;
  fanId: string;
  queueId?: string | null;
  report?: MessageReportPayload;
};

export type MessageActionResult = { ok: boolean; reason: string | null; wrote: boolean; action: MessageActionName | null };

export type MessageReportReason = { id: string; label: string };

const ACTIONS = new Set<MessageActionName>([
  LIKE_ACTION, UNLIKE_ACTION, HIDE_ACTION, PIN_ACTION, UNPIN_ACTION,
  BOOKMARK_ACTION, UNBOOKMARK_ACTION, REPORT_ACTION, UNSEND_ACTION,
]);

export function numericId(value: string | null | undefined): string | null {
  if (!value) return null;
  const id = value.trim();
  return /^\d{1,18}$/.test(id) ? id : null;
}

export function reasonIdValue(value: string | null | undefined): string | null {
  if (!value) return null;
  const id = value.trim();
  return /^[\w.-]{1,64}$/.test(id) ? id : null;
}

export function messageLikePath(messageId: string): string | null {
  const id = numericId(messageId);
  return id ? `/api2/v2/messages/${id}/like` : null;
}

export function messageHidePath(messageId: string): string | null {
  const id = numericId(messageId);
  return id ? `/api2/v2/messages/${id}/hide` : null;
}

export function messagePinPath(messageId: string, fanId: string): string | null {
  const id = numericId(messageId);
  const user = numericId(fanId);
  return id && user ? `/api2/v2/messages/${id}/pin/user/${user}` : null;
}

export function messageUnsendPath(messageId: string): string | null {
  const id = numericId(messageId);
  return id ? `/api2/v2/messages/${id}` : null;
}

export function messageBookmarkPath(messageId: string): string | null {
  const id = numericId(messageId);
  return id ? `/api2/v2/posts/${id}/bookmarks` : null;
}

export function messageReportPath(messageId: string): string | null {
  const id = numericId(messageId);
  return id ? `/api2/v2/messages/${id}/report` : null;
}

export function reportReasonsPath(): string {
  return "/api2/v2/reports/reasons";
}

export function reportReasonDetailsPath(reasonId: string): string | null {
  const id = reasonIdValue(reasonId);
  return id ? `/api2/v2/reports/reasons/${encodeURIComponent(id)}/details-options` : null;
}

export function likeBody(fanId: string): { withUserId: number } | null {
  const id = numericId(fanId);
  if (!id) return null;
  return { withUserId: Number(id) };
}

export function bookmarkBody(queueId: string | null | undefined): { chat_group_id: number } | null {
  const id = numericId(queueId ?? undefined);
  if (!id) return null;
  return { chat_group_id: Number(id) };
}

export function normalizeReportPayload(value: unknown): MessageReportPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const reasonId = typeof row.reasonId === "string" || typeof row.reasonId === "number" ? reasonIdValue(String(row.reasonId)) : null;
  if (!reasonId) return null;
  if (typeof row.issue !== "string" || !row.issue.trim()) return null;
  if (row.signature !== true) return null;
  if (typeof row.username !== "string" || !row.username.trim()) return null;
  const payload: MessageReportPayload = {
    reasonId,
    issue: row.issue.trim(),
    signature: true,
    username: row.username.trim(),
  };
  if (typeof row.name === "string" && row.name.trim()) payload.name = row.name.trim();
  if (typeof row.email === "string" && row.email.trim()) payload.email = row.email.trim();
  return payload;
}

export function normalizeMessageActionRequest(value: unknown): MessageActionRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.action !== "string" || typeof row.messageId !== "string" || typeof row.fanId !== "string") return null;
  if (!ACTIONS.has(row.action as MessageActionName)) return null;
  const messageId = numericId(row.messageId);
  const fanId = numericId(row.fanId);
  if (!messageId || !fanId) return null;
  const request: MessageActionRequest = { action: row.action as MessageActionName, messageId, fanId };
  const queueId = numericId(typeof row.queueId === "string" || typeof row.queueId === "number" ? String(row.queueId) : null);
  if (queueId) request.queueId = queueId;
  if (request.action === REPORT_ACTION) {
    const report = normalizeReportPayload(row.report);
    if (!report) return null;
    request.report = report;
  }
  return request;
}

export function messageActionPlan(request: MessageActionRequest): {
  ok: true;
  method: "POST" | "DELETE" | "PUT";
  path: string;
  body: Record<string, unknown> | null;
} | { ok: false; reason: string } {
  const withUser = likeBody(request.fanId);
  if (request.action === HIDE_ACTION) {
    const path = messageHidePath(request.messageId);
    if (!path || !withUser) return { ok: false, reason: "Ese mensaje o ese fan no son válidos." };
    return { ok: true, method: "PUT", path, body: withUser };
  }
  if (request.action === LIKE_ACTION || request.action === UNLIKE_ACTION) {
    const path = messageLikePath(request.messageId);
    if (!path || !withUser) return { ok: false, reason: "Ese mensaje o ese fan no son válidos." };
    return { ok: true, method: request.action === UNLIKE_ACTION ? "DELETE" : "POST", path, body: withUser };
  }
  if (request.action === PIN_ACTION || request.action === UNPIN_ACTION) {
    const path = messagePinPath(request.messageId, request.fanId);
    if (!path) return { ok: false, reason: "Ese mensaje o ese fan no son válidos." };
    return { ok: true, method: request.action === UNPIN_ACTION ? "DELETE" : "POST", path, body: null };
  }
  if (request.action === BOOKMARK_ACTION || request.action === UNBOOKMARK_ACTION) {
    const path = messageBookmarkPath(request.messageId);
    if (!path) return { ok: false, reason: "Ese mensaje no es válido." };
    return {
      ok: true,
      method: request.action === UNBOOKMARK_ACTION ? "DELETE" : "POST",
      path,
      body: bookmarkBody(request.queueId),
    };
  }
  if (request.action === UNSEND_ACTION) {
    const path = messageUnsendPath(request.messageId);
    if (!path || !withUser) return { ok: false, reason: "Ese mensaje o ese fan no son válidos." };
    return { ok: true, method: "DELETE", path, body: withUser };
  }
  if (request.action === REPORT_ACTION) {
    const path = messageReportPath(request.messageId);
    const report = request.report;
    if (!path || !withUser || !report) return { ok: false, reason: "Confirma el reporte y el motivo." };
    const body: Record<string, unknown> = {
      issues: ["other"],
      reasonId: report.reasonId,
      issue: report.issue,
      signature: report.signature,
      username: report.username,
      withUserId: withUser.withUserId,
    };
    if (report.name) body.name = report.name;
    if (report.email) body.email = report.email;
    return { ok: true, method: "POST", path, body };
  }
  return { ok: false, reason: "Próximamente" };
}


export function ofErrorText(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  const error = row.error && typeof row.error === "object" && !Array.isArray(row.error)
    ? row.error as Record<string, unknown>
    : null;
  const candidates = [row.message, error?.message, error?.text, typeof row.error === "string" ? row.error : null];
  for (const value of candidates) {
    if (typeof value !== "string" || !value.trim()) continue;
    const text = value.replace(/\s+/g, " ").trim();
    if (/cookie|set-cookie|authorization|password|\bsess\b|x-bc|sign=|token/i.test(text)) continue;
    return text.slice(0, 180);
  }
  return null;
}

/** Motivo seguro para la UI: el texto de OnlyFans si es limpio, si no el fallback. */
export function publicOfActionReason(status: number | null, data: unknown, fallback: string): string {
  const raw = ofErrorText(data);
  if (raw) {
    if (/cancel.?seconds|unsend|too late|no longer|ya no (se )?puede|expir/i.test(raw)) {
      return "OnlyFans ya no permite anular este mensaje (se ha pasado el tiempo).";
    }
    return raw.slice(0, 180);
  }
  if (status === 401) return "OnlyFans ha rechazado la sesión. Pulsa Reconectar.";
  if (status === 429) return "OnlyFans pide esperar. Inténtalo en unos minutos.";
  return (fallback || "OnlyFans no ha aceptado la acción.").slice(0, 180);
}

/**
 * El cliente web de OnlyFans solo da la acción por hecha si success no es false (leído en el JS público
 * de OnlyFans, módulos citados al inicio de este archivo). Eso no dice qué cuerpo trae un DELETE de
 * mensaje correcto: en el repo no hay captura, fixture sacado de OnlyFans ni log de servidor de esa
 * respuesta. Sin esa evidencia, para anular se usa la opción segura, sin probar contra OnlyFans:
 * hace falta una señal positiva (204, success:true o un id en el cuerpo). Un HTML, un null, un 200
 * sin objeto o un {} no confirma.
 */
export type OfActionKind = "default" | "unsend";

function ofUnsendHasId(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.trim() !== "";
  return false;
}

export function ofActionAccepted(status: number | null, data: unknown, kind: OfActionKind = "default"): boolean {
  if (status == null || status < 200 || status >= 300) return false;
  if (kind === "unsend") {
    if (status === 204) return true;
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const row = data as Record<string, unknown>;
    if (row.success === false) return false;
    if (row.error != null && row.success !== true) return false;
    // Sin probar contra OnlyFans: no hay evidencia de que un {} vacío confirme la anulación.
    return row.success === true || ofUnsendHasId(row.id);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return true;
  }
  const row = data as Record<string, unknown>;
  if (row.success === false) return false;
  if (row.error != null && row.success !== true) return false;
  return true;
}

/** Motivo de un 404 en el primer intento: no se adivina el cuerpo de OnlyFans (no hay evidencia). */
export const UNSEND_NOT_FOUND_REASON = "OnlyFans no ha encontrado este mensaje. No se da por anulado.";

/**
 * Un 404 solo cuenta como anulado si el llamador pasa retried (intento previo: tope, fallo de
 * red o 5xx sin respuesta clara). En el primer intento es un error, también con un HTML o un
 * {}: si OnlyFans cambiara la ruta, no se daría por hecho. Un 404 o un 4xx no registran ese
 * intento. Sin probar contra OnlyFans el cuerpo de ese 404.
 */
export function ofUnsendAlreadyGone(status: number | null, retried: boolean): boolean {
  return retried === true && status === 404;
}

const unsendAttempts = new Set<string>();

function unsendAttemptKey(accountId: string | null | undefined, creatorId: string | null | undefined, messageId: string): string {
  return `${accountId || creatorId || ""}\n${messageId}`;
}

export function rememberUnsendAttempt(accountId: string | null | undefined, creatorId: string | null | undefined, messageId: string): void {
  if (!messageId) return;
  unsendAttempts.add(unsendAttemptKey(accountId, creatorId, messageId));
}

export function hasUnsendAttempt(accountId: string | null | undefined, creatorId: string | null | undefined, messageId: string): boolean {
  return unsendAttempts.has(unsendAttemptKey(accountId, creatorId, messageId));
}

/** Solo para pruebas. */
export function clearUnsendAttempts(): void {
  unsendAttempts.clear();
}

/**
 * Tope de una acción sobre un mensaje (anular, me gusta, reportar...). El turno del chat de la cuenta no se
 * queda ocupado más que esto si OnlyFans no contesta; sin tope, una anulación colgada subía la espera del
 * chatter a 17 s. Al agotarse no se sabe si OnlyFans la aplicó: no se marca como hecha y no se reintenta sola.
 * El tope cubre la petición y la lectura del cuerpo. Máximo que puede retrasar a un chat que llega justo después
 * de arrancar una anulación: este tope más el hueco de la cuenta (REQUEST_GAP_MS), ~9,5 s. No se corta antes a
 * propósito: abortar una anulación solo porque otro chat espera dejaría sin saber si OnlyFans la aplicó.
 */
export const MESSAGE_ACTION_TIMEOUT_MS = 8_000;
export const MESSAGE_ACTION_TIMEOUT_REASON = "OnlyFans no ha contestado a tiempo. Mira el mensaje antes de repetirlo.";

export function isUnsendTimeoutReason(reason: string | null | undefined): boolean {
  return reason === MESSAGE_ACTION_TIMEOUT_REASON;
}

export const UNSEND_NETWORK_REASON = "No se ha podido hablar con OnlyFans.";
/** 5xx de anular sin texto útil: no se sabe si OnlyFans aplicó el DELETE. */
export const UNSEND_UNCLEAR_SERVER_REASON = "OnlyFans no ha confirmado la anulación.";

/** Intento previo que permite contar un 404 como anulado: tope, red o 5xx sin respuesta clara. Nunca un 404 ni un 4xx. */
export function isUnsendPriorAttemptReason(reason: string | null | undefined): boolean {
  return isUnsendTimeoutReason(reason)
    || reason === UNSEND_NETWORK_REASON
    || reason === UNSEND_UNCLEAR_SERVER_REASON;
}

/** Resuelve con `work`, o rechaza en cuanto `signal` aborta (aunque `work` nunca termine). */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

async function call(
  state: StorageStateFile,
  deps: SignedChatDeps,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body: Record<string, unknown> | null,
  timeoutMs = MESSAGE_ACTION_TIMEOUT_MS,
  kind: OfActionKind = "default",
  retried = false,
): Promise<{ ok: boolean; status: number | null; reason: string | null; data: unknown }> {
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) return { ok: false, status: null, reason: "La sesión de OnlyFans no está lista.", data: null };
  const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
  if (deps.accountId && deps.sleep) await awaitAccountGap(deps.accountId, deps.now, deps.sleep, deps.minGapMs ?? REQUEST_GAP_MS);
  const headers: Record<string, string> = { ...signedHeaders(rules, path, auth, deps.now()) };
  if (body) headers["content-type"] = "application/json";
  const signal = AbortSignal.timeout(timeoutMs);
  // AbortSignal.timeout no mantiene el event loop (timer unref). Si fetch es una promesa zombi
  // (no respeta la señal y no deja socket), este timer sí dispara el tope.
  const hold = setTimeout(() => undefined, timeoutMs + 25);
  let response: Response;
  let data: unknown = null;
  try {
    // El tope cubre la petición y el cuerpo, también si fetch o json() no respetan la señal.
    response = await raceAbort(deps.fetch(`https://onlyfans.com${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    }), signal);
    try {
      data = await raceAbort(response.json(), signal);
    } catch {
      data = null;
    }
    if (signal.aborted) return { ok: false, status: null, reason: MESSAGE_ACTION_TIMEOUT_REASON, data: null };
  } catch (error) {
    if (signal.aborted) return { ok: false, status: null, reason: MESSAGE_ACTION_TIMEOUT_REASON, data: null };
    throw error;
  } finally {
    clearTimeout(hold);
  }
  // 404 = éxito solo con retried (tope, red o 5xx poco claro). En el primero es un error.
  if (kind === "unsend" && response.status === 404) {
    if (ofUnsendAlreadyGone(response.status, retried)) {
      return { ok: true, status: response.status, reason: null, data };
    }
    return { ok: false, status: 404, reason: UNSEND_NOT_FOUND_REASON, data };
  }
  if (response.status === 401) return { ok: false, status: 401, reason: "OnlyFans ha rechazado la sesión. Pulsa Reconectar.", data };
  if (response.status === 429) return { ok: false, status: 429, reason: "OnlyFans pide esperar. Inténtalo en unos minutos.", data };
  if (!response.ok) {
    if (kind === "unsend" && response.status >= 500 && !ofErrorText(data)) {
      return { ok: false, status: response.status, reason: UNSEND_UNCLEAR_SERVER_REASON, data };
    }
    return {
      ok: false,
      status: response.status,
      reason: publicOfActionReason(response.status, data, `OnlyFans no ha aceptado la acción (${response.status}).`),
      data,
    };
  }
  if (!ofActionAccepted(response.status, data, kind)) {
    return {
      ok: false,
      status: response.status,
      reason: publicOfActionReason(response.status, data, "OnlyFans no ha confirmado la acción."),
      data,
    };
  }
  return { ok: true, status: response.status, reason: null, data };
}

/** Llama a OnlyFans si la acción está confirmada y el gate de envío no está en false. */
export async function writeMessageAction(input: {
  flag: string | undefined;
  allowlist: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  request: MessageActionRequest;
  /** Solo para pruebas: por defecto MESSAGE_ACTION_TIMEOUT_MS. */
  timeoutMs?: number;
  /** El llamador lo pasa tras un tope, un fallo de red o un 5xx sin respuesta clara de anular ese mensaje. */
  retried?: boolean;
}): Promise<MessageActionResult> {
  const gate = chatSendGate(input.flag, input.allowlist, input.account);
  if (!gate.allowed) return { ok: false, reason: gate.reason, wrote: false, action: input.request.action };
  const plan = messageActionPlan(input.request);
  if (!plan.ok) return { ok: false, reason: plan.reason, wrote: false, action: input.request.action };
  const kind: OfActionKind = input.request.action === UNSEND_ACTION ? "unsend" : "default";
  let page: { ok: boolean; status: number | null; reason: string | null; data: unknown };
  try {
    page = await call(input.state, input.deps, plan.path, plan.method, plan.body, input.timeoutMs, kind, input.retried === true);
  } catch (error) {
    if (kind !== "unsend") throw error;
    rememberUnsendAttempt(input.account.accountId, input.account.creatorId, input.request.messageId);
    return { ok: false, reason: UNSEND_NETWORK_REASON, wrote: false, action: input.request.action };
  }
  // Solo un tope, un fallo de red o un 5xx poco claro registran el intento; un 404 o un 4xx no.
  if (kind === "unsend" && !page.ok && isUnsendPriorAttemptReason(page.reason)) {
    rememberUnsendAttempt(input.account.accountId, input.account.creatorId, input.request.messageId);
  }
  return { ok: page.ok, reason: page.reason, wrote: page.ok, action: input.request.action };
}

export function normalizeReportReasons(value: unknown): MessageReportReason[] {
  const rows = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? (() => {
          const row = value as Record<string, unknown>;
          for (const key of ["list", "items", "reasons", "data"]) {
            if (Array.isArray(row[key])) return row[key] as unknown[];
          }
          return [];
        })()
      : [];
  const out: MessageReportReason[] = [];
  const seen = new Set<string>();
  for (const item of rows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const rawId = row.id ?? row.reasonId ?? row.value;
    const id = typeof rawId === "string" || typeof rawId === "number" ? reasonIdValue(String(rawId)) : null;
    if (!id || seen.has(id)) continue;
    const labelSource = [row.name, row.title, row.label, row.text, row.description].find((entry) => typeof entry === "string" && entry.trim());
    seen.add(id);
    out.push({ id, label: typeof labelSource === "string" ? labelSource.trim() : id });
  }
  return out;
}

/** Motivos de reporte (GET). Mismo gate que el envío 1:1. */
export async function readReportReasons(input: {
  flag: string | undefined;
  allowlist: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  reasonId?: string | null;
}): Promise<{ ok: boolean; reason: string | null; reasons: MessageReportReason[]; details: unknown }> {
  const gate = chatSendGate(input.flag, input.allowlist, input.account);
  if (!gate.allowed) return { ok: false, reason: gate.reason, reasons: [], details: null };
  const path = input.reasonId ? reportReasonDetailsPath(input.reasonId) : reportReasonsPath();
  if (!path) return { ok: false, reason: "Ese motivo no es válido.", reasons: [], details: null };
  const page = await call(input.state, input.deps, path, "GET", null);
  if (!page.ok) return { ok: false, reason: page.reason, reasons: [], details: null };
  return {
    ok: true,
    reason: null,
    reasons: input.reasonId ? [] : normalizeReportReasons(page.data),
    details: input.reasonId ? page.data : null,
  };
}

export async function patchChatMessageFlags(
  sql: ReadSql,
  input: { creatorId: string; messageId: string; liked?: boolean; hidden?: boolean; pinned?: boolean; bookmarked?: boolean },
): Promise<boolean> {
  const sets: string[] = [];
  const values: unknown[] = [input.creatorId, input.messageId];
  if (input.liked !== undefined) {
    values.push(input.liked);
    sets.push(`liked = $${values.length}`);
  }
  if (input.hidden !== undefined) {
    values.push(input.hidden);
    sets.push(`hidden = $${values.length}`);
  }
  if (input.pinned !== undefined) {
    values.push(input.pinned);
    sets.push(`pinned = $${values.length}`);
  }
  if (input.bookmarked !== undefined) {
    values.push(input.bookmarked);
    sets.push(`bookmarked = $${values.length}`);
  }
  if (sets.length === 0) return false;
  const rows = await sql.query<{ message_key: string }>(
    // synced_at = now(): ocultar, fijar, guardar o dar like cambia lo que se ve; el cursor del tiempo real
    // (/api/chat-live, readLiveCursor) solo mira synced_at, así que las otras pestañas lo ven al momento.
    `update of_chat_message set ${sets.join(", ")}, synced_at = now()
     where creator_id = $1 and message_key = $2
     returning message_key`,
    values,
  );
  return rows.length > 0;
}

export async function deleteChatMessage(sql: ReadSql, creatorId: string, messageId: string): Promise<boolean> {
  const rows = await sql.query<{ message_key: string }>(
    "delete from of_chat_message where creator_id = $1 and message_key = $2 returning message_key",
    [creatorId, messageId],
  );
  return rows.length > 0;
}

export async function markChatMessageUnsent(
  sql: ReadSql,
  input: { creatorId: string; messageId: string; byId: string; byName: string; at: string },
): Promise<boolean> {
  const rows = await sql.query<{ message_key: string }>(
    `update of_chat_message
     set unsended = true, unsended_by_id = $3, unsended_by_name = $4, unsended_at = $5::timestamptz,
         synced_at = now()
     where creator_id = $1 and message_key = $2
     returning message_key`,
    [input.creatorId, input.messageId, input.byId, input.byName, input.at],
  );
  return rows.length > 0;
}

export async function chatMessageExists(
  sql: ReadSql,
  creatorId: string,
  messageId: string,
): Promise<{ fromFan: boolean; fanKey: string | null } | null> {
  const rows = await sql.query<{ from_fan: boolean | string; fan_key: string | null }>(
    "select from_fan, fan_key from of_chat_message where creator_id = $1 and message_key = $2",
    [creatorId, messageId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    fromFan: row.from_fan === true || row.from_fan === "t" || row.from_fan === "true",
    fanKey: row.fan_key,
  };
}
