import { assertCreatorAccess, type CreatorScope } from "../../../src/lib/access-policy.ts";
import type { SessionManager } from "../sessions/session-manager.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { noteAccountBlock } from "./backoff.ts";
import { fetchSignedVault, type SignedVaultRead } from "./of-chat-api.ts";
import { SESSION_EXPIRED_LABEL } from "./session-link.ts";
import type { ReadSql } from "./store.ts";
import { openProfileThumbs } from "./vault-owner.ts";
import { loadVaultMirror, mirroredFolderItems, persistVaultRead } from "./vault-store.ts";
import { VAULT_MEDIA_LIMIT } from "./of-chat-api.ts";
import { rememberVaultThumbs, type ThumbBrowser } from "./vault-thumbs.ts";
import { continueVaultSlowly, isFolderFillOffset, vaultEndSeen, walkVault } from "./vault-walk.ts";
import { vaultTailBusy } from "./vault-pace.ts";


export type VaultReadPurpose = "chat" | "masivo";

/** Quién puede leer la bóveda: el chat exige «mensajes»; el masivo acepta bóveda o masivos. */
export function vaultReadAccessError(
  access: { role: string; perms: readonly string[] },
  purpose: VaultReadPurpose = "chat",
): string | null {
  if (access.role === "owner") return null;
  if (purpose === "masivo") {
    if (access.perms.includes("vault") || access.perms.includes("campanas") || access.perms.includes("mensajes")) return null;
    return "No tienes permiso para abrir la bóveda en los masivos. Hace falta el permiso de bóveda o el de masivos.";
  }
  if (access.perms.includes("mensajes")) return null;
  return "No tienes permiso para escribir.";
}

export type VaultReadSessions = Pick<SessionManager, "listAccounts" | "readStorageState" | "borrowProfile"> & {
  sessionGeneration?: (accountId: string) => number;
  noteRouteRejection?: (accountId: string, reason: string | null, readEpoch?: number) => Promise<boolean>;
};

export type VaultReadDeps = {
  fetch: typeof fetch;
  now?: () => number;
  sql: ReadSql;
  sessions: VaultReadSessions;
  /** Con `creatorIds` (el acceso real del usuario) se exige que la creadora esté asignada. Un miembro sin la lista no entra. */
  access: { role: "owner" | "member"; perms: readonly string[]; creatorIds?: readonly string[] };
  openBrowser?: () => Promise<ThumbBrowser | null>;
  sleep?: (ms: number) => Promise<void>;
  /** Precarga de fondo del resto de la lista tras la primera página (producción la activa). Sin probar contra OnlyFans. */
  prefetch?: boolean;
};

export type VaultPageResult = {
  items: Array<{ id: string; title: string; kind: "foto" | "video" | "audio" | "gif" | null }>;
  reason: string | null;
  hasMore: boolean;
  nextOffset: number;
  cached: boolean;
};

/** Medios de una página y sus miniaturas. No abre un segundo Chromium. */
export async function readChatVaultView(
  input: { creatorId: string; threadKey?: string; listId?: string; offset?: number; refresh?: boolean; purpose?: VaultReadPurpose },
  deps: VaultReadDeps,
): Promise<VaultPageResult> {
  const denied = vaultReadAccessError(deps.access, input.purpose ?? "chat");
  if (denied) throw new Error(denied);
  // El permiso del masivo (bóveda o masivos) no abre la bóveda de una creadora no asignada: ni en el chat ni en el masivo.
  // Sin la lista de asignadas, un miembro no entra (salvo el permiso «todas»); la dueña sí.
  const scope: CreatorScope = { role: deps.access.role, perms: deps.access.perms, creatorIds: deps.access.creatorIds ?? [] };
  assertCreatorAccess(scope, input.creatorId);
  const account = (await deps.sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account || !account.hasStorageState) {
    console.info(`[fanlink:sync] creator=${input.creatorId} estado=${account?.loginInProgress ? "sincronizando" : "sin-sesion"}`);
    return {
      items: [],
      reason: account?.loginInProgress ? "Sincronizando…" : "Sin sesión",
      hasMore: false,
      nextOffset: 0,
      cached: false,
    };
  }
  const state = await deps.sessions.readStorageState(account.id);
  const list = input.listId || "all";
  const offset = input.offset ?? 0;
  const now = deps.now ?? (() => Date.now());
  const epoch = deps.sessions.sessionGeneration?.(account.id);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  if (!input.refresh) {
    try {
      const cached = await cachedVaultPage(deps.sql, input.creatorId, list, offset, now());
      if (cached) return cached;
    } catch {
      // Sin cache usable: se lee en vivo.
    }
  }
  // Sin espera propia por página: el hueco de 1,5 s por cuenta (readVaultPath) ya separa las peticiones.
  // Antes cada página esperaba 3-4,5 s más, también cuando la persona ya estaba mirando.
  const walked = await walkVault({
    creatorId: input.creatorId,
    listId: list,
    offset,
    state,
    fetch: deps.fetch,
    now,
    sql: deps.sql,
    accountId: account.id,
    sleep,
    singlePage: true,
    follow: false,
    background: false,
  });
  console.info(`[fanlink:vault] creator=${input.creatorId} status=${walked.status ?? "sin"}`);
  if ((walked.status === 429 || walked.retryAfterMs > 0) && !walked.sessionRejected && !walked.signatureRejected) {
    const saved = walked.thumbItems.length > 0 ? walked.thumbItems : walked.items;
    if (saved.length > 0) enqueueVaultThumbs(rememberPageThumbs({ ...deps, now }, account.id, input.creatorId, saved, state, list, offset));
    return {
      items: walked.items.map((item) => ({ id: item.id, title: item.title ?? "", kind: item.kind })),
      reason: walked.items.length === 0 ? "OnlyFans respondió 429" : null,
      hasMore: true,
      nextOffset: walked.nextOffset,
      cached: false,
    };
  }
  const blocked = vaultAuthReason(walked);
  if (blocked && walked.items.length === 0) {
    if (walked.sessionRejected) await deps.sessions.noteRouteRejection?.(account.id, walked.reason, epoch)?.catch(() => undefined);
    if (walked.signatureRejected) noteAccountBlock(account.id, "400");
    return { items: [], reason: blocked, hasMore: false, nextOffset: offset, cached: false };
  }
  const saved = walked.thumbItems.length > 0 ? walked.thumbItems : walked.items;
  console.info(`[fanlink:vault] api medios=${walked.items.length} fotos=${walked.items.filter((item) => item.preview).length}`);
  if (walked.items.length === 0 && walked.hasMore && list !== "all" && isFolderFillOffset(walked.nextOffset)) {
    // Carpeta que se rellena por trozos desde Todos: este trozo no trajo medios pero quedan páginas por leer.
    // No es un error ni una carpeta vacía: el cliente pide el siguiente trozo.
    return { items: [], reason: null, hasMore: true, nextOffset: walked.nextOffset, cached: false };
  }
  if (walked.items.length === 0) {
    return { items: [], reason: walked.reason ?? "No se ha podido leer la bóveda.", hasMore: false, nextOffset: offset, cached: walked.cached };
  }
  enqueueVaultThumbs(rememberPageThumbs({ ...deps, now }, account.id, input.creatorId, saved, state, list, offset));
  // Al abrir una lista (offset 0), el resto se precarga de fondo. En otra página solo si no hay ya una precarga en curso.
  if (deps.prefetch === true && walked.hasMore && !walked.cached && (offset === 0 || !vaultTailBusy(input.creatorId))) {
    continueVaultSlowly({ creatorId: input.creatorId, accountId: account.id, listId: list, offset: walked.nextOffset, state, fetch: deps.fetch, now, sql: deps.sql, sleep, follow: false, prefetch: true });
  }
  return {
    items: walked.items.map((item) => ({ id: item.id, title: item.title ?? "", kind: item.kind })),
    reason: null,
    hasMore: walked.hasMore,
    nextOffset: walked.nextOffset,
    cached: walked.cached,
  };
}

/** Página ya sincronizada en disco: se pinta al instante y el cliente pide el refresco. */
export async function cachedVaultPage(sql: ReadSql, creatorId: string, listId: string, offset: number, now = Date.now()): Promise<VaultPageResult | null> {
  const start = Math.max(0, Math.floor(offset));
  const limit = VAULT_MEDIA_LIMIT;
  const source = listId && listId !== "all"
    ? await mirroredFolderItems(sql, creatorId, listId, start + limit + 1)
    : (await loadVaultMirror(sql, creatorId)).items;
  const slice = source.slice(start, start + limit);
  if (slice.length === 0) return null;
  return {
    items: slice.map((item) => ({ id: item.id, title: item.title ?? "", kind: item.kind })),
    reason: null,
    // La copia en disco puede ser solo lo leído hasta ahora: sin que OnlyFans haya dicho que se acabó, hay más.
    hasMore: source.length > start + slice.length || !vaultEndSeen(creatorId, listId || "all", now),
    nextOffset: start + slice.length,
    cached: true,
  };
}


const vaultThumbJobs = new Set<Promise<void>>();

function enqueueVaultThumbs(work: Promise<void>): void {
  const job = work.catch(() => undefined);
  vaultThumbJobs.add(job);
  void job.finally(() => { vaultThumbJobs.delete(job); });
}

/** Las miniaturas ya no bloquean la página: los tests esperan aquí a que terminen. */
export function pendingVaultThumbs(): Promise<void> {
  return Promise.all([...vaultThumbJobs]).then(() => undefined);
}

async function rememberPageThumbs(
  deps: VaultReadDeps & { now: () => number },
  accountId: string,
  creatorId: string,
  saved: ReadonlyArray<{ id: string; preview: string | null }>,
  state: StorageStateFile,
  list: string,
  offset: number,
): Promise<void> {
  await rememberVaultThumbs({
    creatorId,
    items: saved,
    state,
    fetch: deps.fetch,
    now: deps.now(),
    refreshPage: async () => {
      const again = await fetchSignedVault(state, { fetch: deps.fetch, now: deps.now, accountId, sleep: deps.sleep, priority: "ui" }, list, offset);
      if (again.sessionRejected || again.signatureRejected || again.retryAfterMs > 0) return saved;
      const next = await persistVaultRead(deps.sql, creatorId, again.payloads, { listId: list, offset });
      return next.length > 0 ? next : saved;
    },
    openBrowser: deps.openBrowser ?? (() => openProfileThumbs(deps.sessions, accountId)),
  });
}

function vaultAuthReason(read: Pick<SignedVaultRead, "sessionRejected" | "signatureRejected" | "retryAfterMs">): string | null {
  if (read.sessionRejected) return SESSION_EXPIRED_LABEL;
  if (read.signatureRejected) return "OnlyFans ha rechazado la firma";
  if (read.retryAfterMs > 0) return "OnlyFans respondió 429";
  return null;
}
