/**
 * Vault Pro en el servidor: estadísticas, fans de la creadora, escrituras en
 * la bóveda y el envío al fan con archivos nuevos.
 *
 * Todo lo que toca OnlyFans pasa por el candado del chat (`chatSendGate`,
 * FANLINK_ENABLE_SEND=true). La subida de archivos nuevos además exige
 * FANLINK_ENABLE_VAULT_UPLOAD=true (apagado por defecto, NO probado).
 */
import { authConfigured, DEV_USER_ID } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { ensureStaff } from "@/lib/workspace-store";
import { assertCreatorAccess, canSeeAgencyEarnings, WorkspaceAccessError } from "@/lib/access-policy";
import { netFetchOf } from "../../server/of-sessions/net/account-net.ts";
import { composeChat } from "../../server/of-sessions/send/compose.ts";
import { chatSendGate, type SendAccount } from "../../server/of-sessions/send/gate.ts";
import { parseVaultWriteAction, runVaultWrite, type VaultWriteResult } from "../../server/of-sessions/send/vault-pro-write.ts";
import { removeUploads, resolveUploads, uploadRoot } from "../../server/of-sessions/send/vault-upload-store.ts";
import { onlyFansSite } from "../../server/of-sessions/sessions/onlyfans.ts";
import { sessionForApi } from "../../server/of-sessions/sync/of-chat-api.ts";
import { loadSignRules } from "../../server/of-sessions/sync/of-sign.ts";
import { loadVaultProStats, type VaultProStats } from "../../server/of-sessions/sync/vault-pro-stats.ts";
import type { Account } from "../../server/of-sessions/types.ts";

async function runtime() {
  return import("@/lib/of-sessions-runtime.server");
}

async function getOfSessionManager() {
  return (await runtime()).getOfSessionManager();
}

async function staff(userId: string) {
  const sql = await getSql();
  const access = await ensureStaff(sql, userId, !authConfigured && userId === DEV_USER_ID);
  return { sql, access };
}

function canVault(access: { role: string; perms: readonly string[] }): boolean {
  return access.role === "owner" || access.perms.includes("vault") || access.perms.includes("mensajes");
}

function sendAccountOf(account: Account): SendAccount {
  return {
    creatorId: account.creatorId,
    accountId: account.id,
    handle: account.identityHandle,
    userId: account.identityUserId,
    label: account.label,
  };
}

export function vaultUploadEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FANLINK_ENABLE_VAULT_UPLOAD === "true";
}

export async function vaultProStatsView(userId: string, input: { creatorId: string }): Promise<VaultProStats> {
  const { sql, access } = await staff(userId);
  if (!canVault(access)) throw new WorkspaceAccessError("No tienes acceso a la bóveda.");
  assertCreatorAccess(access, input.creatorId);
  return loadVaultProStats(sql, input.creatorId, { showMoney: canSeeAgencyEarnings(access) });
}

export type VaultProGate = {
  /** El candado del chat deja enviar en esta cuenta. */
  realSend: boolean;
  /** Además, la subida de archivos nuevos está encendida. */
  uploadEnabled: boolean;
  reason: string | null;
  connected: boolean;
};

export async function vaultProGateView(userId: string, input: { creatorId: string }): Promise<VaultProGate> {
  const { access } = await staff(userId);
  if (!canVault(access)) throw new WorkspaceAccessError("No tienes acceso a la bóveda.");
  assertCreatorAccess(access, input.creatorId);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId) ?? null;
  if (!account) return { realSend: false, uploadEnabled: false, reason: "Sin sesión de OnlyFans", connected: false };
  const gate = chatSendGate(process.env.FANLINK_ENABLE_SEND, process.env.FANLINK_SEND_ALLOW_ACCOUNTS, sendAccountOf(account));
  return {
    realSend: gate.allowed,
    uploadEnabled: gate.allowed && vaultUploadEnabled(),
    reason: gate.allowed ? (vaultUploadEnabled() ? null : "Subida a OnlyFans desactivada") : gate.reason,
    connected: account.status === "active",
  };
}

export type VaultProFan = {
  threadKey: string;
  fanKey: string | null;
  handle: string | null;
  name: string | null;
  spentCents: number | null;
  lastMessageAt: string | null;
  online: boolean | null;
};

/** Fans de la creadora que ya están en los chats sincronizados. Solo lectura de la base. */
export async function vaultProFansView(userId: string, input: { creatorId: string; query: string }): Promise<{ fans: VaultProFan[] }> {
  const { sql, access } = await staff(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) throw new WorkspaceAccessError("No tienes permiso para escribir.");
  assertCreatorAccess(access, input.creatorId);
  const text = input.query.replace(/^@/, "").trim().toLowerCase().slice(0, 60);
  const like = `%${text.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
  const rows = await sql.query<{
    thread_key: string; fan_key: string | null; fan_handle: string | null; fan_name: string | null;
    spent_cents: number | null; last_message_at: Date | string | null; is_online: boolean | null;
  }>(
    `select thread_key, fan_key, fan_handle, fan_name, spent_cents, last_message_at, is_online
     from of_chat_thread
     where creator_id = $1
       and ($2 = '' or lower(coalesce(fan_handle, '')) like $3 or lower(coalesce(fan_name, '')) like $3)
     order by (case when $2 <> '' and lower(coalesce(fan_handle, '')) = $2 then 0 else 1 end),
              spent_cents desc nulls last, last_message_at desc nulls last
     limit 30`,
    [input.creatorId, text, like],
  );
  return {
    fans: rows.map((row) => ({
      threadKey: row.thread_key,
      fanKey: row.fan_key,
      handle: row.fan_handle,
      name: row.fan_name,
      spentCents: canSeeAgencyEarnings(access) ? row.spent_cents : null,
      lastMessageAt: row.last_message_at == null ? null : row.last_message_at instanceof Date ? row.last_message_at.toISOString() : String(row.last_message_at),
      online: row.is_online,
    })),
  };
}

export async function vaultProWriteView(userId: string, input: { creatorId: string; action: unknown }): Promise<VaultWriteResult> {
  const { sql, access } = await staff(userId);
  if (access.role !== "owner" && !access.perms.includes("vault")) throw new WorkspaceAccessError("No tienes permiso para cambiar la bóveda.");
  assertCreatorAccess(access, input.creatorId);
  const action = parseVaultWriteAction(input.action);
  if (!action) return { ok: false, reason: "Datos no válidos", status: null, listId: null, untested: true };
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId) ?? null;
  if (!account) return { ok: false, reason: "Sin sesión de OnlyFans", status: null, listId: null, untested: true };
  if (account.identityState === "mismatch") {
    return { ok: false, reason: "Lecturas bloqueadas: la sesión guardada es de otra cuenta.", status: null, listId: null, untested: true };
  }
  const epoch = sessions.sessionGeneration(account.id);
  return runVaultWrite({
    accountId: account.id,
    creatorId: input.creatorId,
    account: sendAccountOf(account),
    env: process.env,
    fetch: netFetchOf(sessions, account.id, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    signing: async () => {
      let state;
      try {
        state = await sessions.readStorageState(account.id);
      } catch {
        return { reason: "OnlyFans pide iniciar sesión: pulsa Reconectar" };
      }
      const auth = sessionForApi(state, Date.now());
      if ("reason" in auth) return { reason: auth.reason };
      return { rules: await loadSignRules(fetch, Date.now()), auth };
    },
    sql,
    log: (line) => console.info(line),
    onSessionRejected: () => sessions.noteApiSessionRejected(account.id, epoch),
  }, action);
}

export type VaultProSendInput = {
  creatorId: string;
  fanKey: string | null;
  threadKey: string;
  body: string;
  priceCents: number | null;
  uploadIds: string[];
  tagHandle: string | null;
  clientId?: string;
};

/**
 * Un mensaje al fan con archivos nuevos. El compositor real de OnlyFans los
 * sube (OnlyFans los deja en la bóveda) y pone el precio. NO PROBADO en real.
 */
export async function vaultProSendView(userId: string, input: VaultProSendInput): Promise<{ sent: boolean; reason: string | null; messageId: string | null; untested: true }> {
  const { access } = await staff(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) throw new WorkspaceAccessError("No tienes permiso para escribir.");
  assertCreatorAccess(access, input.creatorId);
  const ids = [...new Set(input.uploadIds)].slice(0, 40);
  if (ids.length === 0) return { sent: false, reason: "Añade al menos un archivo", messageId: null, untested: true };
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId) ?? null;
  if (!account) return { sent: false, reason: "Envío real desactivado", messageId: null, untested: true };
  const gate = chatSendGate(process.env.FANLINK_ENABLE_SEND, process.env.FANLINK_SEND_ALLOW_ACCOUNTS, sendAccountOf(account));
  if (!gate.allowed) return { sent: false, reason: gate.reason, messageId: null, untested: true };
  if (!vaultUploadEnabled()) return { sent: false, reason: "Subida a OnlyFans desactivada", messageId: null, untested: true };
  const root = uploadRoot();
  const resolved = await resolveUploads(root, access.userId, input.creatorId, ids);
  if (!resolved.ok) return { sent: false, reason: resolved.reason, messageId: null, untested: true };
  const base = {
    creatorId: input.creatorId,
    fanKey: input.fanKey,
    threadKey: input.threadKey,
    body: input.body,
    priceCents: input.priceCents,
    vaultItemIds: [] as string[],
    tagHandle: input.tagHandle,
    clientId: input.clientId,
  };
  const hooks = await (await runtime()).resolveChatSendHooks(userId, base);
  // Sin piezas de la bóveda: el envío va por el compositor, con los archivos.
  hooks.postPpv = undefined;
  hooks.postSigned = undefined;
  hooks.open = () => sessions.withSession(account.id, (context) => composeChat(context, {
    chatsUrl: onlyFansSite.chatsUrl ?? "https://onlyfans.com/my/chats",
    siteId: onlyFansSite.id,
    threadKey: input.threadKey,
    fanKey: input.fanKey,
    accountUserId: account.identityUserId,
    body: input.body,
    priceCents: input.priceCents,
    files: resolved.files,
    vaultPieces: [],
    tagHandle: cleanTag(input.tagHandle),
    typeDelayMs: null,
    settleMs: 60_000,
  }));
  const { sendChatMessageView } = await import("../../server/of-sessions/send/chat-message.ts");
  const result = await sendChatMessageView(userId, base, hooks);
  if (result.sent) await removeUploads(root, access.userId, ids).catch(() => undefined);
  return { ...result, untested: true };
}

export async function vaultProDiscardUploadsView(userId: string, input: { uploadIds: string[] }): Promise<{ ok: true }> {
  const { access } = await staff(userId);
  await removeUploads(uploadRoot(), access.userId, input.uploadIds.slice(0, 100));
  return { ok: true };
}

function cleanTag(value: string | null | undefined): string | null {
  const handle = value?.replace(/^@/, "").trim() ?? "";
  return /^[A-Za-z0-9._]{2,40}$/.test(handle) ? handle : null;
}
