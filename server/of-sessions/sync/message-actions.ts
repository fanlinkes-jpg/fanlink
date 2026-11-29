import { chatSendGate, type SendAccount } from "../send/gate.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import { sessionForApi, signedHeaders, type SignedChatDeps } from "./of-chat-api.ts";
import { loadSignRules } from "./of-sign.ts";
import type { ReadSql } from "./store.ts";

/**
 * Acciones del menú ⋮ de un mensaje. Rutas confirmadas en documentación pública:
 * - POST   /api2/v2/messages/{id}/like     (theonlyapi + contrato OF de FansMetric, cuerpo { withUserId })
 * - DELETE /api2/v2/messages/{id}/like     (FansMetric, mismo path que el like)
 * - PUT    /api2/v2/messages/{id}/hide     (theonlyapi, cuerpo {})
 * Pin, marcador, reportar y cancelar envío no tienen path de OnlyFans confirmado:
 * los envoltorios públicos no coinciden, así que no se llama a nada.
 * Escribir solo con FANLINK_ENABLE_SEND y la cuenta en FANLINK_SEND_ALLOW_ACCOUNTS.
 */
export const LIKE_ACTION = "like";
export const UNLIKE_ACTION = "unlike";
export const HIDE_ACTION = "hide";

export type ConfirmedMessageAction = typeof LIKE_ACTION | typeof UNLIKE_ACTION | typeof HIDE_ACTION;
export type DisabledMessageAction = "pin" | "bookmark" | "report" | "unsend";
export type MessageActionName = ConfirmedMessageAction | DisabledMessageAction;

export type MessageActionRequest = { action: MessageActionName; messageId: string; fanId: string };

export type MessageActionResult = { ok: boolean; reason: string | null; wrote: boolean; action: MessageActionName | null };

const COMING_SOON = "Próximamente";
const DISABLED = new Set<DisabledMessageAction>(["pin", "bookmark", "report", "unsend"]);
const CONFIRMED = new Set<ConfirmedMessageAction>([LIKE_ACTION, UNLIKE_ACTION, HIDE_ACTION]);

export function numericId(value: string | null | undefined): string | null {
  if (!value) return null;
  const id = value.trim();
  return /^\d{1,18}$/.test(id) ? id : null;
}

export function messageLikePath(messageId: string): string | null {
  const id = numericId(messageId);
  return id ? `/api2/v2/messages/${id}/like` : null;
}

export function messageHidePath(messageId: string): string | null {
  const id = numericId(messageId);
  return id ? `/api2/v2/messages/${id}/hide` : null;
}

export function likeBody(fanId: string): { withUserId: number } | null {
  const id = numericId(fanId);
  if (!id) return null;
  return { withUserId: Number(id) };
}

export function normalizeMessageActionRequest(value: unknown): MessageActionRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.action !== "string" || typeof row.messageId !== "string" || typeof row.fanId !== "string") return null;
  if (!CONFIRMED.has(row.action as ConfirmedMessageAction) && !DISABLED.has(row.action as DisabledMessageAction)) return null;
  const messageId = numericId(row.messageId);
  const fanId = numericId(row.fanId);
  if (!messageId || !fanId) return null;
  return { action: row.action as MessageActionName, messageId, fanId };
}

export function messageActionPlan(request: MessageActionRequest): {
  ok: true;
  method: "POST" | "DELETE" | "PUT";
  path: string;
  body: Record<string, unknown> | null;
} | { ok: false; reason: string } {
  if (DISABLED.has(request.action as DisabledMessageAction)) return { ok: false, reason: COMING_SOON };
  if (request.action === HIDE_ACTION) {
    const path = messageHidePath(request.messageId);
    if (!path) return { ok: false, reason: "Ese mensaje no es válido." };
    return { ok: true, method: "PUT", path, body: {} };
  }
  const path = messageLikePath(request.messageId);
  const body = likeBody(request.fanId);
  if (!path || !body) return { ok: false, reason: "Ese mensaje o ese fan no son válidos." };
  return { ok: true, method: request.action === UNLIKE_ACTION ? "DELETE" : "POST", path, body };
}

async function call(
  state: StorageStateFile,
  deps: SignedChatDeps,
  path: string,
  method: "POST" | "PUT" | "DELETE",
  body: Record<string, unknown> | null,
): Promise<{ ok: boolean; status: number | null; reason: string | null }> {
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) return { ok: false, status: null, reason: "La sesión de OnlyFans no está lista." };
  const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
  if (deps.accountId && deps.sleep) await awaitAccountGap(deps.accountId, deps.now, deps.sleep, deps.minGapMs ?? REQUEST_GAP_MS);
  const headers: Record<string, string> = { ...signedHeaders(rules, path, auth, deps.now()) };
  if (body) headers["content-type"] = "application/json";
  const response = await deps.fetch(`https://onlyfans.com${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) return { ok: false, status: 401, reason: "OnlyFans ha rechazado la sesión. Pulsa Reconectar." };
  if (response.status === 400) return { ok: false, status: 400, reason: "OnlyFans rechazó la firma." };
  if (response.status === 429) return { ok: false, status: 429, reason: "OnlyFans pide esperar. Inténtalo en unos minutos." };
  if (!response.ok) return { ok: false, status: response.status, reason: `OnlyFans respondió ${response.status}.` };
  return { ok: true, status: response.status, reason: null };
}

/** Llama a OnlyFans si la acción está confirmada y el gate de envío está abierto. */
export async function writeMessageAction(input: {
  flag: string | undefined;
  allowlist: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  request: MessageActionRequest;
}): Promise<MessageActionResult> {
  const gate = chatSendGate(input.flag, input.allowlist, input.account);
  if (!gate.allowed) return { ok: false, reason: gate.reason, wrote: false, action: input.request.action };
  const plan = messageActionPlan(input.request);
  if (!plan.ok) return { ok: false, reason: plan.reason, wrote: false, action: input.request.action };
  const page = await call(input.state, input.deps, plan.path, plan.method, plan.body);
  return { ok: page.ok, reason: page.reason, wrote: page.ok, action: input.request.action };
}

export async function patchChatMessageFlags(
  sql: ReadSql,
  input: { creatorId: string; messageId: string; liked?: boolean; hidden?: boolean },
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
  if (sets.length === 0) return false;
  const rows = await sql.query<{ message_key: string }>(
    `update of_chat_message set ${sets.join(", ")}
     where creator_id = $1 and message_key = $2
     returning message_key`,
    values,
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
