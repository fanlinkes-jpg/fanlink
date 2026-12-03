/**
 * Escrituras de Vault Pro en la bóveda de OnlyFans: crear, renombrar y borrar
 * categorías (listas), meter medios en una lista y borrar medios.
 *
 * Todas pasan por el mismo candado que el envío del chat
 * (`chatSendGate`: FANLINK_ENABLE_SEND=true).
 * Salen firmadas por api2 y por el proxy de la cuenta (`api2-envio`).
 *
 * NO PROBADO contra OnlyFans real: rutas de la referencia pública de api2
 * (vault/lists, vault/lists/{id}/media, vault/media/hidden).
 */
import { chatSendGate, type SendAccount } from "./gate.ts";
import { awaitAccountGap, REQUEST_GAP_MS, withAccountApiUi } from "../sync/api-list-pace.ts";
import { pauseAccountFor } from "../sync/backoff.ts";
import { signedHeaders } from "../sync/of-chat-api.ts";
import type { SignRules } from "../sync/of-sign.ts";
import type { ReadSql } from "../sync/store.ts";
import { ofMediaIds } from "../../../src/lib/vault-pro.ts";

const HOST = "https://onlyfans.com";

export type VaultWriteAction =
  | { kind: "crear-lista"; name: string }
  | { kind: "renombrar-lista"; listId: string; name: string }
  | { kind: "borrar-lista"; listId: string }
  | { kind: "meter-en-lista"; listId: string; mediaIds: string[] }
  | { kind: "borrar-medios"; mediaIds: string[] };

export type VaultWriteRequest = { method: "POST" | "PATCH" | "DELETE" | "PUT"; path: string; body: Record<string, unknown> | null };

export type VaultWriteResult = {
  ok: boolean;
  reason: string | null;
  status: number | null;
  /** Id de la lista nueva, si OnlyFans lo devuelve. */
  listId: string | null;
  untested: true;
};

function listIdOk(id: string): boolean {
  return /^\d{1,18}$/.test(id);
}

/** Petición exacta de cada acción. `null` si los datos no valen. */
export function vaultWriteRequest(action: VaultWriteAction): VaultWriteRequest | null {
  switch (action.kind) {
    case "crear-lista": {
      const name = action.name.replace(/\s+/g, " ").trim();
      if (!name || name.length > 64) return null;
      return { method: "POST", path: "/api2/v2/vault/lists", body: { name } };
    }
    case "renombrar-lista": {
      const name = action.name.replace(/\s+/g, " ").trim();
      if (!listIdOk(action.listId) || !name || name.length > 64) return null;
      return { method: "PATCH", path: `/api2/v2/vault/lists/${action.listId}`, body: { name } };
    }
    case "borrar-lista":
      if (!listIdOk(action.listId)) return null;
      return { method: "DELETE", path: `/api2/v2/vault/lists/${action.listId}`, body: null };
    case "meter-en-lista": {
      const ids = ofMediaIds(action.mediaIds);
      if (!listIdOk(action.listId) || ids.length === 0) return null;
      return { method: "POST", path: `/api2/v2/vault/lists/${action.listId}/media`, body: { mediaIds: ids } };
    }
    case "borrar-medios": {
      const ids = ofMediaIds(action.mediaIds);
      if (ids.length === 0) return null;
      return { method: "PUT", path: "/api2/v2/vault/media/hidden", body: { mediaIds: ids } };
    }
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/** Texto corto para el log. Sin ids de medios ni nombres. */
export function vaultWriteLog(action: VaultWriteAction, status: number | null): string {
  const count = "mediaIds" in action ? action.mediaIds.length : 0;
  return `[fanlink:vault-pro] accion=${action.kind} medios=${count} status=${status ?? "sin"}`;
}

export function vaultWriteGate(env: { FANLINK_ENABLE_SEND?: string; FANLINK_SEND_ALLOW_ACCOUNTS?: string }, account: SendAccount): { allowed: boolean; reason: string } {
  return chatSendGate(env.FANLINK_ENABLE_SEND, env.FANLINK_SEND_ALLOW_ACCOUNTS, account);
}

export type VaultWriteDeps = {
  accountId: string;
  creatorId: string;
  account: SendAccount;
  env: { FANLINK_ENABLE_SEND?: string; FANLINK_SEND_ALLOW_ACCOUNTS?: string };
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Se piden solo si el candado deja pasar. */
  signing: () => Promise<{ rules: SignRules; auth: { cookie: string; userId: string; xBc: string } } | { reason: string }>;
  sql: ReadSql | null;
  log?: (line: string) => void;
  onSessionRejected?: () => Promise<void> | void;
};

function untested(partial: Omit<VaultWriteResult, "untested">): VaultWriteResult {
  return { ...partial, untested: true };
}

export async function runVaultWrite(deps: VaultWriteDeps, action: VaultWriteAction): Promise<VaultWriteResult> {
  const request = vaultWriteRequest(action);
  if (!request) return untested({ ok: false, reason: "Datos no válidos", status: null, listId: null });
  const gate = vaultWriteGate(deps.env, deps.account);
  if (!gate.allowed) return untested({ ok: false, reason: gate.reason, status: null, listId: null });
  const signing = await deps.signing();
  if ("reason" in signing) return untested({ ok: false, reason: signing.reason, status: null, listId: null });
  return withAccountApiUi(deps.accountId, async () => {
    await awaitAccountGap(deps.accountId, deps.now, deps.sleep, REQUEST_GAP_MS);
    const headers: Record<string, string> = signedHeaders(signing.rules, request.path, signing.auth, deps.now());
    if (request.body) headers["content-type"] = "application/json";
    let status: number | null = null;
    let body: unknown = null;
    let retryHeader: string | null = null;
    try {
      const response = await deps.fetch(`${HOST}${request.path}`, {
        method: request.method,
        headers,
        ...(request.body ? { body: JSON.stringify(request.body) } : {}),
      });
      status = response.status;
      retryHeader = response.headers.get("retry-after");
      body = await response.json().catch(() => null);
    } catch {
      status = null;
    }
    deps.log?.(vaultWriteLog(action, status));
    if (status === 401) {
      pauseAccountFor(deps.accountId, "401", 60_000, deps.now());
      await deps.onSessionRejected?.();
      return untested({ ok: false, reason: "OnlyFans ha rechazado la sesión. Pulsa Reconectar.", status, listId: null });
    }
    if (status === 429) {
      const seconds = Number(retryHeader);
      pauseAccountFor(deps.accountId, "429", Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000, deps.now());
      return untested({ ok: false, reason: "OnlyFans pide esperar (429)", status, listId: null });
    }
    if (status == null || status < 200 || status >= 300) {
      return untested({ ok: false, reason: status == null ? "Sin respuesta de OnlyFans" : `OnlyFans respondió ${status}`, status, listId: null });
    }
    const listId = action.kind === "crear-lista" ? createdListId(body) : null;
    if (deps.sql) await mirrorAfterWrite(deps.sql, deps.creatorId, action, listId);
    return untested({ ok: true, reason: null, status, listId });
  });
}

export function createdListId(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  const id = raw.id ?? (raw.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>).id : null);
  if (typeof id === "number" && Number.isFinite(id)) return String(id);
  if (typeof id === "string" && /^\d{1,18}$/.test(id)) return id;
  return null;
}

/** El espejo local se pone al día para que la pantalla no espere al siguiente recorrido. */
export async function mirrorAfterWrite(sql: ReadSql, creatorId: string, action: VaultWriteAction, newListId: string | null): Promise<void> {
  const now = new Date().toISOString();
  switch (action.kind) {
    case "crear-lista":
      if (!newListId) return;
      await sql.query(
        `insert into of_vault_list (creator_id, list_key, name, synced_at) values ($1, $2, $3, $4)
         on conflict (creator_id, list_key) do update set name = excluded.name, synced_at = excluded.synced_at`,
        [creatorId, newListId, action.name.replace(/\s+/g, " ").trim(), now],
      );
      return;
    case "renombrar-lista":
      await sql.query("update of_vault_list set name = $3 where creator_id = $1 and list_key = $2", [creatorId, action.listId, action.name.replace(/\s+/g, " ").trim()]);
      return;
    case "borrar-lista":
      await sql.query("delete from of_vault_list_item where creator_id = $1 and list_key = $2", [creatorId, action.listId]).catch(() => undefined);
      await sql.query("delete from of_vault_list where creator_id = $1 and list_key = $2", [creatorId, action.listId]);
      return;
    case "meter-en-lista":
      for (const id of ofMediaIds(action.mediaIds)) {
        await sql.query(
          `insert into of_vault_list_item (creator_id, list_key, item_key) values ($1, $2, $3)
           on conflict (creator_id, list_key, item_key) do nothing`,
          [creatorId, action.listId, String(id)],
        ).catch(() => undefined);
      }
      return;
    case "borrar-medios": {
      const ids = ofMediaIds(action.mediaIds).map(String);
      await sql.query("delete from of_vault_list_item where creator_id = $1 and item_key = any($2::text[])", [creatorId, ids]).catch(() => undefined);
      await sql.query("delete from of_vault_item where creator_id = $1 and item_key = any($2::text[])", [creatorId, ids]);
      return;
    }
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

export function parseVaultWriteAction(raw: unknown): VaultWriteAction | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const str = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : "");
  const ids = Array.isArray(value.mediaIds) ? value.mediaIds.filter((item): item is string => typeof item === "string").slice(0, 500) : [];
  switch (value.kind) {
    case "crear-lista":
      return { kind: "crear-lista", name: str("name") };
    case "renombrar-lista":
      return { kind: "renombrar-lista", listId: str("listId"), name: str("name") };
    case "borrar-lista":
      return { kind: "borrar-lista", listId: str("listId") };
    case "meter-en-lista":
      return { kind: "meter-en-lista", listId: str("listId"), mediaIds: ids };
    case "borrar-medios":
      return { kind: "borrar-medios", mediaIds: ids };
    default:
      return null;
  }
}
