import { clampVaultOffset } from "../../../src/lib/vault-offset.ts";
import { effectiveUserAgent } from "../sessions/native-identity.ts";
import { domainMatches, isCookieUnexpired, type StorageCookie, type StorageStateFile } from "../sessions/storage-state.ts";
import { backoffDelayMs } from "./backoff.ts";
import { applyUserDirectory, mergeMessages, mergeThreads, parseChatList, parseChatMessages, parsePreviewMessages, parseUsersDirectory, type ChatMessage, type ChatThread } from "./chats.ts";
import { usersListPath } from "../../../src/lib/notifications.ts";
import { CHAT_SEARCH_LIMIT, chatSearchPath } from "../../../src/lib/chat-list-search.ts";
import { olderChatMessagesPath } from "./history.ts";
import { collectFanSpend, userSpendPath } from "./fan-spend.ts";
import { type AccountApiPriority, awaitAccountGap, REQUEST_GAP_MS, withAccountApi, withAccountApiVault } from "./api-list-pace.ts";
import { accountPause } from "./backoff.ts";
import { pauseVaultRate, VAULT_RATE_CAP_MS } from "./vault-pace.ts";
import { noteMissingUnread } from "./unread-chats.ts";
import { usersMeKeepsSession, usersMeVerdict } from "../identity.ts";
import { loadSignRules, signedUserId, signOnlyfans, type SignRules } from "./of-sign.ts";
import { vaultFolderMark } from "./vault-model.ts";
import { SESSION_EXPIRED_LABEL } from "./session-link.ts";

const HOST = "onlyfans.com";

export const CHAT_LIST_PAGE = 20;
export const DEFAULT_CHAT_LIST_CAP = 60;
export const DEFAULT_MESSAGE_PAGE_CAP = 1;
const MESSAGE_PAGE = 10;
const MAX_OPEN_THREADS = 20;
const MAX_LIST_CAP = 500;
const MAX_MESSAGE_PAGES = 3;
const MAX_RETRY_MS = 30 * 60_000;

export type SignedChats = {
  threads: ChatThread[];
  messages: ChatMessage[];
  reason: string | null;
  /** 401 de OnlyFans. El llamador marca Expirada o Pendiente de login y no abre Chromium. */
  sessionRejected: boolean;
  /** 429. Cero si no hay que esperar. */
  retryAfterMs: number;
  /** 400. La fila muestra el motivo y el ciclo espera el backoff. */
  signatureRejected: boolean;
  /**
   * Cookies de Set-Cookie. No se escriben aquí.
   * El encargo 1-1 (rama grok/fase1-perfil-chromium, un Chromium por perfil
   * y el JSON de sesión al día) es quien debe guardarlas en el JSON cifrado.
   * Este módulo no toca data/sessions ni FANLINK_SESSION_KEY.
   */
  rotatedCookies: StorageCookie[];
  /** Hubo al menos un HTTP 200. Un 401 no cuenta como lectura buena. */
  accepted?: boolean;
  /** La lectura soltó el turno entre dos peticiones porque había algo más urgente esperando: va a medias y no es un fallo. */
  yielded?: boolean;
};

export type SignedChatOptions = {
  /** Hilos que el chatter tiene abiertos. Solo la primera página de mensajes. */
  openThreadKeys?: readonly string[];
  /** full pagina hasta el tope; head es solo offset 0; none no pide la lista. */
  list?: "full" | "head" | "none";
  /** open pide la primera página de los hilos abiertos. */
  messages?: "open" | "none";
  /** Tope de hilos de la lista. También vale FANLINK_CHAT_LIST_CAP. */
  listCap?: number;
  /** Páginas de mensajes por hilo. Tope 3. El ritmo normal usa 1. */
  messagePageCap?: number;
};

export type SignedChatDeps = {
  fetch: typeof fetch;
  now: () => number;
  /** Reglas ya leídas. Si no vienen, se piden a DATAHOARDERS. */
  rules?: SignRules;
  /** Si viene, separa las peticiones de esta cuenta, también entre llamadas. */
  sleep?: (ms: number) => Promise<void>;
  minGapMs?: number;
  accountId?: string;
  /** Solo para el log si falta unreadMessagesCount. No entra en el motivo. */
  creatorId?: string | null;
  log?: (line: string) => void;
  /** Se mira ANTES de cada petición (entre hilo e hilo, entre páginas de lista y entre fans del gasto). Si dice true, la lectura termina ahí. */
  shouldYield?: () => boolean;
};

export function sessionForApi(state: StorageStateFile, nowMs: number): { cookie: string; userId: string; xBc: string } | { reason: string } {
  const cookies = state.cookies.filter((cookie) => domainMatches(cookie.domain, HOST) && isCookieUnexpired(cookie.expires, nowMs));
  const userId = cookies.find((cookie) => cookie.name === "auth_id")?.value ?? "";
  if (!userId || !cookies.some((cookie) => cookie.name === "sess")) return { reason: "la sesión guardada no tiene auth_id y sess" };
  const stored = state.origins.flatMap((origin) => origin.localStorage);
  const xBc = stored.find((item) => item.name === "bcTokenSha" || item.name === "fp")?.value
    ?? cookies.find((cookie) => cookie.name === "fp" || cookie.name === "x-bc")?.value
    ?? "";
  if (!xBc) return { reason: "falta la huella x-bc de la sesión" };
  return { cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "), userId, xBc };
}

/** Única función que arma las cabeceras firmadas. `signOnlyfans` solo calcula sign y time. */
export function signedHeaders(rules: SignRules, pathWithQuery: string, auth: { cookie: string; userId: string; xBc: string }, timeMs: number, userAgent: string = effectiveUserAgent()): Record<string, string> {
  const signed = signOnlyfans(rules, pathWithQuery, auth.userId, timeMs);
  const headers: Record<string, string> = {
    accept: "application/json, text/plain, */*",
    "app-token": rules.appToken,
    cookie: auth.cookie,
    sign: signed.sign,
    time: signed.time,
    "user-agent": userAgent,
    "x-bc": auth.xBc,
    referer: "https://onlyfans.com/",
    "user-id": signedUserId(auth.userId),
  };
  return headers;
}

export async function fetchSignedChats(state: StorageStateFile, deps: SignedChatDeps, options: SignedChatOptions = {}): Promise<SignedChats> {
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) return emptySigned(auth.reason);
  const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
  const cap = listCapOf(options);
  const pageCap = messagePageCapOf(options);
  const opened = openThreadKeys(options);
  const listMode = options.list ?? "full";
  const messageMode = options.messages ?? (opened.length > 0 ? "open" : "none");
  let threads: ChatThread[] = [];
  let messages: ChatMessage[] = [];
  const rotatedCookies: StorageCookie[] = [];
  let lastRequestAt = 0;
  let accepted = false;

  let failure: string | null = null;
  let yielded = false;
  const yieldNow = (): boolean => {
    if (yielded) return true;
    if (deps.shouldYield?.() === true) yielded = true;
    return yielded;
  };
  const take = (page: JsonPage): SignedChats | null => {
    rotatedCookies.push(...page.rotatedCookies);
    if (page.ok && page.status === 200) accepted = true;
    if (!fatalPage(page)) return null;
    return {
      threads,
      messages,
      reason: page.reason,
      sessionRejected: page.sessionRejected,
      signatureRejected: page.signatureRejected,
      retryAfterMs: page.retryAfterMs,
      rotatedCookies,
      accepted,
    };
  };

  const request = async (path: string): Promise<JsonPage> => {
    const gap = deps.sleep ? (deps.minGapMs ?? REQUEST_GAP_MS) : 0;
    if (gap > 0 && deps.sleep) {
      if (deps.accountId) await awaitAccountGap(deps.accountId, deps.now, deps.sleep, gap);
      else if (lastRequestAt > 0) {
        const wait = gap - (deps.now() - lastRequestAt);
        if (wait > 0) await deps.sleep(wait);
      }
    }
    const page = await getJson(deps.fetch, path, signedHeaders(rules, path, auth, deps.now()), deps.now());
    lastRequestAt = deps.now();
    return page;
  };

  if (messageMode === "open") {
    for (const threadKey of opened) {
      if (yieldNow()) break;
      const read = await readMessagePages(request, threadKey, threadKey, auth.userId, pageCap);
      messages = mergeMessages(messages, read.messages);
      const stopped = take(read.page);
      if (stopped) return stopped;
    }
  }

  if (listMode !== "none") {
    const maxPages = listMode === "head" ? 1 : Math.ceil(cap / CHAT_LIST_PAGE);
    let offset = 0;
    let pages = 0;
    const known = new Set<string>();
    while (pages < maxPages && threads.length < cap) {
      if (yieldNow()) break;
      pages += 1;
      const listPath = chatListPagePath(offset);
      const list = await request(listPath);
      const stopped = take(list);
      if (stopped) return stopped;
      if (!list.ok) {
        failure = list.reason;
        break;
      }
      const pageThreads = parseChatList(list.body, auth.userId);
      const fresh = pageThreads.filter((thread) => !known.has(thread.threadKey));
      if (fresh.length === 0) break;
      for (const thread of fresh) known.add(thread.threadKey);
      threads = mergeThreads(threads, fresh);
      messages = mergeMessages(messages, parsePreviewMessages(list.body, auth.userId));
      if (threads.length >= cap) break;
      if (!listHasMore(list.body, pageThreads.length)) break;
      const next = nextListOffset(list.body, offset);
      if (next <= offset) break;
      offset = next;
    }
  }

  if (threads.length > 0 && deps.accountId) {
    const filled = await collectFanSpend({
      accountId: deps.accountId,
      creatorId: deps.creatorId ?? "",
      threads,
      visibleIds: [],
      request: async (path) => {
        // Entre fan y fan también se cede el turno.
        if (yieldNow()) return { ok: false, status: 0, body: null, retryAfterMs: 0, sessionRejected: false, yielded: true };
        const page = await request(path);
        return {
          ok: page.ok,
          status: page.status,
          body: page.body,
          retryAfterMs: page.retryAfterMs,
          sessionRejected: page.sessionRejected,
        };
      },
      now: deps.now(),
      log: deps.log,
    });
    threads = threads.map((thread) => {
      if (thread.spentCents != null || !thread.fanKey) return thread;
      const cents = filled.byFan.get(thread.fanKey);
      return cents == null ? thread : { ...thread, spentCents: cents };
    });
    if (filled.stopped && (filled.stopped.sessionRejected || filled.stopped.retryAfterMs > 0 || filled.stopped.status === 400)) {
      const stopped = take({
        ok: false,
        body: null,
        reason: filled.stopped.sessionRejected ? "OnlyFans ha rechazado la sesión (401). Pulsa Reconectar." : filled.stopped.status === 400 ? "OnlyFans rechazó la firma" : "OnlyFans respondió 429",
        status: filled.stopped.status,
        sessionRejected: filled.stopped.sessionRejected,
        signatureRejected: filled.stopped.status === 400,
        retryAfterMs: filled.stopped.retryAfterMs,
        rotatedCookies: [],
      });
      if (stopped) return { ...stopped, threads };
    }
  }

  const nothing = threads.length === 0 && messages.length === 0;
  noteMissingUnread(deps.creatorId, threads.filter((thread) => thread.unread == null).length);
  return {
    threads,
    messages,
    reason: nothing ? failure : null,
    sessionRejected: false,
    signatureRejected: false,
    retryAfterMs: 0,
    rotatedCookies,
    accepted,
    ...(yielded ? { yielded: true } : {}),
  };
}

export type SignedVaultRead = {
  payloads: unknown[];
  status: number | null;
  reason: string | null;
  sessionRejected: boolean;
  signatureRejected: boolean;
  retryAfterMs: number;
  /** Parámetro que salió en la URL de vault/media. `list` también es el reintento. */
  queryParam: "list" | "list_id" | null;
};

export type VaultFetchOptions = {
  /** false: no pide vault/lists. Por defecto se pide solo en offset 0. */
  includeLists?: boolean;
  /** false: no pide vault/media. */
  includeMedia?: boolean;
  /** Página de vault/lists. El límite es el de la web: 50. */
  listOffset?: number;
  /** Nombre de la carpeta. Solo entra en la URL de reintento; no se escribe en el log. */
  listName?: string | null;
  /** El catálogo trae fotos, vídeos, GIF o audios. Un 200 vacío prueba la otra URL. */
  expectMedia?: boolean;
  /** Pide vault/media?list={id} en vez de lists/{id}/media. Lo usa el respaldo tras un 5xx. */
  forceWebList?: boolean;
}

/** La web pide las carpetas de 50 en 50 (`view=main`) y sigue con offset mientras `hasMore`. */
export const VAULT_LIST_LIMIT = 50;
/**
 * La web pagina con `limit` 40, `offset` y `sort=desc`.
 * La web pide `limit`, `offset`, `field=recent`, `sort=desc` y `list`.
 * `list=all` es Toda la bóveda. Una carpeta usa el mismo parámetro con su id.
 * No va `type` ni `list_id`.
 */
export const VAULT_MEDIA_LIMIT = 40;

export function vaultListsPath(offset: number): string {
  return `/api2/v2/vault/lists?view=main&offset=${offset}&limit=${VAULT_LIST_LIMIT}`;
}

/** La misma query que la bóveda web: `field=recent`, `sort=desc` y `list`. */
export function vaultMediaPath(listId: string, offset: number, name?: string | null): string {
  const params = new URLSearchParams({
    limit: String(VAULT_MEDIA_LIMIT),
    offset: String(offset),
    field: "recent",
    sort: "desc",
    list: listId.trim() || "all",
  });
  const label = name?.trim();
  if (label) params.set("name", label);
  return `/api2/v2/vault/media?${params.toString()}`;
}

/** Medios de una carpeta o subcarpeta. La web abre `lists/{id}/media`, no `vault/media?list=`. */
export function vaultListMediaPath(listId: string, offset: number): string {
  const id = listId.trim();
  const params = new URLSearchParams({
    limit: String(VAULT_MEDIA_LIMIT),
    offset: String(offset),
    list: id,
    field: "recent",
    sort: "desc",
  });
  return `/api2/v2/vault/lists/${encodeURIComponent(id)}/media?${params.toString()}`;
}

/** Un medio de la bóveda. La web lo pide al abrir un vídeo cuyo listado no trae URL. */
export function vaultMediaDetailPath(mediaId: string): string {
  const id = mediaId.trim();
  return `/api2/v2/vault/media/${encodeURIComponent(id)}`;
}

/** Ruta, estado y conteos. Sin query firmada ni cookies. */
export function vaultPageLog(input: {
  route: string;
  status: number | null;
  count: number;
  hasMore: string;
  offset: number;
  listId: string;
  reason?: string | null;
}): string {
  const route = publicVaultRoute(input.route, input.listId);
  const listId = input.listId === "listas" ? "listas" : vaultFolderMark(input.listId);
  return `[fanlink:vault] pagina ruta=${route} status=${input.status ?? "sin"} motivo=${vaultPageReason(input.reason)} n=${input.count} hasMore=${input.hasMore} offset=${input.offset} list=${listId}`;
}

/** Motivo corto. Sin URL, cookie, firma, id ni nombre de carpeta. */
export function vaultPageReason(reason: string | null | undefined): string {
  if (!reason) return "sin";
  const clean = reason
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/cookie|sign|sess|x-bc|token|user-agent|name=/gi, "")
    .replace(/[^a-zA-Z0-9 áéíóúñÁÉÍÓÚÑ.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return clean || "sin";
}

function publicVaultRoute(route: string, listId: string): string {
  const path = route.split("?")[0] || "/api2/v2/vault/media";
  if (listId === "all" || listId === "listas") return path;
  if (path.includes("/vault/lists/") && path.endsWith("/media")) return "/api2/v2/vault/lists/{carpeta}/media";
  if (path.startsWith("/api2/v2/vault/media")) return "/api2/v2/vault/media";
  return "/api2/v2/vault/media";
}

/**
 * Una página de `vault/lists` y/o `vault/media`. No relee miniaturas.
 * El estado HTTP sale en el resultado: un 401 no es una lista vacía.
 * Quien quiera el resto de las páginas llama otra vez con el offset siguiente.
 */
export async function fetchSignedVault(state: StorageStateFile, deps: {
  fetch: typeof fetch;
  now: () => number;
  /** Misma cola que el chat: una petición firmada a la vez, con el hueco de la cuenta. */
  accountId?: string;
  sleep?: (ms: number) => Promise<void>;
  /** "ui" solo si una persona espera la página (abrir la bóveda, una miniatura). Por defecto de fondo. */
  priority?: AccountApiPriority | (() => AccountApiPriority);
}, listId = "all", offset = 0, options?: VaultFetchOptions): Promise<SignedVaultRead> {
  const empty: SignedVaultRead = {
    payloads: [],
    status: null,
    reason: null,
    sessionRejected: false,
    signatureRejected: false,
    retryAfterMs: 0,
    queryParam: null,
  };
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) return { ...empty, reason: auth.reason };
  const rules = await loadSignRules(deps.fetch, deps.now());
  const list = listId.trim().slice(0, 80) || "all";
  const skip = clampVaultOffset(offset);
  const listSkip = clampVaultOffset(options?.listOffset);
  const wantLists = options?.includeLists ?? skip === 0;
  const wantMedia = options?.includeMedia !== false;
  const payloads: unknown[] = [];
  let status: number | null = null;
  if (wantLists) {
    const path = vaultListsPath(listSkip);
    const read = await readVaultPath(deps, () => getJson(deps.fetch, path, signedHeaders(rules, path, auth, deps.now()), deps.now()));
    status = read.status;
    console.info(vaultPageLog({ route: path, status: read.status, count: listCountOf(read.body), hasMore: hasMoreLabelOf(read.body), offset: listSkip, listId: "listas", reason: read.reason }));
    const stopped = stopVaultRead(payloads, read);
    if (stopped) return holdVaultRate(deps, stopped);
    if (read.ok) payloads.push(read.body);
    else return { ...empty, status: read.status, reason: read.reason };
  }
  let queryParam: "list" | "list_id" | null = null;
  if (wantMedia) {
    const primary = list === "all" || options?.forceWebList ? vaultMediaPath(list, skip) : vaultListMediaPath(list, skip);
    queryParam = "list";
    let read = await readVaultPath(deps, () => getJson(deps.fetch, primary, signedHeaders(rules, primary, auth, deps.now()), deps.now()));
    logVaultPage(list, primary, read, skip);
    if (read.status === 429 || read.retryAfterMs > 0) {
      return holdVaultRate(deps, {
        payloads,
        status: 429,
        reason: "OnlyFans respondió 429",
        sessionRejected: false,
        signatureRejected: false,
        retryAfterMs: read.retryAfterMs > 0 ? read.retryAfterMs : backoffDelayMs(0),
        queryParam,
      });
    }
    const listed = folderListedCounts(payloads, list);
    const catalogHasMedia = options?.expectMedia === true || (listed != null && listed.total > 0);
    const emptyCounted = read.ok && mediaCountOf(read.body) === 0 && catalogHasMedia;
    const folderName = options?.listName?.trim() || nameFromLists(payloads, list);
    if (options?.forceWebList && list !== "all" && mediaCountOf(read.body) === 0 && folderName) {
      const namedPath = vaultMediaPath(list, skip, folderName);
      if (deps.sleep) await deps.sleep(800);
      const named = await readVaultPath(deps, () => getJson(deps.fetch, namedPath, signedHeaders(rules, namedPath, auth, deps.now()), deps.now()));
      logVaultPage(list, namedPath, named, skip);
      if (mediaCountOf(named.body) > 0) read = named;
    } else if (!options?.forceWebList && list !== "all" && mediaCountOf(read.body) === 0 && (clientFolderMiss(read) || emptyCounted)) {
      const folderName = options?.listName?.trim() || nameFromLists(payloads, list);
      const webPath = vaultMediaPath(list, skip);
      if (deps.sleep) await deps.sleep(800);
      const web = await readVaultPath(deps, () => getJson(deps.fetch, webPath, signedHeaders(rules, webPath, auth, deps.now()), deps.now()));
      logVaultPage(list, webPath, web, skip);
      if (mediaCountOf(web.body) > 0) {
        read = web;
      } else if (folderName) {
        const namedPath = vaultMediaPath(list, skip, folderName);
        if (deps.sleep) await deps.sleep(800);
        const named = await readVaultPath(deps, () => getJson(deps.fetch, namedPath, signedHeaders(rules, namedPath, auth, deps.now()), deps.now()));
        logVaultPage(list, namedPath, named, skip);
        if (mediaCountOf(named.body) > 0) read = named;
      }
    }
    status = read.status;
    const stopped = stopVaultRead(payloads, read, queryParam);
    if (stopped) return holdVaultRate(deps, stopped);
    if (read.ok) payloads.push(read.body);
    else return { ...empty, payloads, status: read.status, reason: read.reason, queryParam };
  }
  return { ...empty, payloads, status, queryParam, reason: payloads.length === 0 ? "No se ha podido leer la bóveda." : null };
}

/** Detalle firmado de un medio. No registra la URL ni el id. */
export async function fetchSignedMediaDetail(state: StorageStateFile, deps: {
  fetch: typeof fetch;
  now: () => number;
  accountId?: string;
  sleep?: (ms: number) => Promise<void>;
  priority?: AccountApiPriority | (() => AccountApiPriority);
}, mediaId: string): Promise<{ status: number | null; body: unknown; reason: string | null }> {
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) return { status: null, body: null, reason: auth.reason };
  const rules = await loadSignRules(deps.fetch, deps.now());
  const path = vaultMediaDetailPath(mediaId);
  const read = await readVaultPath(deps, () => getJson(deps.fetch, path, signedHeaders(rules, path, auth, deps.now()), deps.now()));
  console.info(`[fanlink:vault] video medio=${vaultFolderMark(mediaId)} detalle status=${read.status || "sin"}`);
  if (!read.ok) return { status: read.status, body: null, reason: read.reason };
  return { status: read.status, body: read.body, reason: null };
}

function holdVaultRate(deps: { accountId?: string; now: () => number }, read: SignedVaultRead): SignedVaultRead {
  if (deps.accountId && (read.status === 429 || read.retryAfterMs > 0)) {
    pauseVaultRate(deps.accountId, read.retryAfterMs, deps.now());
  }
  return read;
}

function stopVaultRead(payloads: unknown[], read: JsonPage, queryParam: "list" | "list_id" | null = null): SignedVaultRead | null {
  if (read.sessionRejected) {
    return { payloads, status: 401, reason: SESSION_EXPIRED_LABEL, sessionRejected: true, signatureRejected: false, retryAfterMs: 0, queryParam };
  }
  if (read.signatureRejected) {
    return { payloads, status: 400, reason: "OnlyFans ha rechazado la firma", sessionRejected: false, signatureRejected: true, retryAfterMs: 0, queryParam };
  }
  if (read.status === 429 || read.retryAfterMs > 0) {
    return {
      payloads,
      status: 429,
      reason: "OnlyFans respondió 429",
      sessionRejected: false,
      signatureRejected: false,
      retryAfterMs: read.retryAfterMs > 0 ? read.retryAfterMs : backoffDelayMs(0),
      queryParam,
    };
  }
  return null;
}

function listCountOf(body: unknown): number {
  if (!body || typeof body !== "object") return 0;
  const raw = body as Record<string, unknown>;
  if (Array.isArray(raw.list)) return raw.list.length;
  if (Array.isArray(raw.lists)) return raw.lists.length;
  return 0;
}

function mediaCountOf(body: unknown): number {
  if (!body || typeof body !== "object") return 0;
  const raw = body as Record<string, unknown>;
  for (const key of ["medias", "list", "media", "items"]) {
    const value = raw[key];
    if (Array.isArray(value) && value.length > 0) return value.length;
  }
  for (const key of ["medias", "list", "media", "items"]) {
    if (Array.isArray(raw[key])) return 0;
  }
  return 0;
}

function clientFolderMiss(read: JsonPage): boolean {
  return read.status != null && read.status >= 400 && read.status < 500 && read.status !== 401 && read.status !== 429;
}

function logVaultPage(list: string, route: string, read: JsonPage, offset: number): void {
  console.info(vaultPageLog({
    route,
    status: read.status,
    count: mediaCountOf(read.body),
    hasMore: hasMoreLabelOf(read.body),
    offset,
    listId: list,
    reason: read.reason,
  }));
}

function folderListedCounts(payloads: readonly unknown[], listId: string): { total: number } | null {
  for (const payload of payloads) {
    if (!payload || typeof payload !== "object") continue;
    const raw = payload as Record<string, unknown>;
    const rows = [raw.list, raw.lists].find((value) => Array.isArray(value));
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      if (String(item.id) !== listId) continue;
      const total = countField(item.photosCount ?? item.photos)
        + countField(item.videosCount ?? item.videos)
        + countField(item.gifsCount ?? item.gifs)
        + countField(item.audiosCount ?? item.audios);
      return { total };
    }
  }
  return null;
}

function countField(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function folderMediaRoute(pathWithQuery: string): boolean {
  const path = pathWithQuery.split("?")[0] ?? "";
  if (/^\/api2\/v2\/vault\/lists\/[^/]+\/media$/.test(path)) return true;
  if (path !== "/api2/v2/vault/media") return false;
  const list = new URLSearchParams(pathWithQuery.split("?")[1] ?? "").get("list");
  return list != null && list !== "" && list !== "all";
}

function nameFromLists(payloads: readonly unknown[], listId: string): string | null {
  for (const payload of payloads) {
    if (!payload || typeof payload !== "object") continue;
    const raw = payload as Record<string, unknown>;
    const rows = [raw.list, raw.lists].find((value) => Array.isArray(value));
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      if (String(item.id) !== listId) continue;
      if (typeof item.name === "string" && item.name.trim()) return item.name.trim();
    }
  }
  return null;
}

function hasMoreLabelOf(body: unknown): string {
  if (!body || typeof body !== "object") return "ausente";
  const raw = body as Record<string, unknown>;
  if (!("hasMore" in raw) && !("has_more" in raw)) return "ausente";
  return raw.hasMore === true || raw.has_more === true ? "si" : "no";
}

async function readVaultPath(deps: {
  accountId?: string;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
  priority?: AccountApiPriority | (() => AccountApiPriority);
}, load: () => Promise<JsonPage>): Promise<JsonPage> {
  if (!deps.accountId) return load();
  const accountId = deps.accountId;
  // CDF-49: la bóveda que mira una persona frena el fondo de la cuenta (withAccountApiVault).
  const priority = typeof deps.priority === "function" ? deps.priority() : deps.priority;
  const queue = priority === "ui" ? withAccountApiVault : withAccountApi;
  return queue(accountId, async () => {
    const paused = accountPause(accountId, deps.now());
    if (paused && deps.sleep) {
      const wait = Math.min(Math.max(0, paused.until - deps.now()), VAULT_RATE_CAP_MS);
      if (wait > 0) await deps.sleep(wait);
    }
    if (deps.sleep) await awaitAccountGap(accountId, deps.now, deps.sleep, REQUEST_GAP_MS);
    return load();
  });
}

/** users/me firmado. Un 200 de invitado no es una sesión válida. No escribe el estado. */
export async function fetchSignedUsersMe(state: StorageStateFile, deps: {
  fetch: typeof fetch;
  now: () => number;
}): Promise<{ status: number | null; guest: boolean }> {
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) return { status: null, guest: false };
  const rules = await loadSignRules(deps.fetch, deps.now());
  const page = await getJson(deps.fetch, "/api2/v2/users/me", signedHeaders(rules, "/api2/v2/users/me", auth, deps.now()), deps.now());
  if (page.status === 401) return { status: 401, guest: true };
  if (!page.ok) return { status: page.status, guest: false };
  return { status: page.status, guest: !usersMeKeepsSession(usersMeVerdict(page.body)) };
}

type JsonPage = {
  ok: boolean;
  body: unknown;
  reason: string;
  status: number;
  sessionRejected: boolean;
  signatureRejected: boolean;
  retryAfterMs: number;
  rotatedCookies: StorageCookie[];
};

async function readMessagePages(
  request: (path: string) => Promise<JsonPage>,
  threadKey: string,
  fanKey: string | null,
  accountUserId: string,
  pageCap: number,
): Promise<{ page: JsonPage; messages: ChatMessage[] }> {
  const messages: ChatMessage[] = [];
  let cursor: string | null = null;
  let page: JsonPage = {
    ok: true,
    body: null,
    reason: "",
    status: 200,
    sessionRejected: false,
    signatureRejected: false,
    retryAfterMs: 0,
    rotatedCookies: [],
  };
  for (let index = 0; index < pageCap; index += 1) {
    page = await request(messagesPath(threadKey, cursor));
    if (!page.ok) return { page, messages };
    messages.push(...parseChatMessages(page.body, threadKey, fanKey, accountUserId));
    if (!messageHasMore(page.body)) break;
    const next = messageCursor(page.body);
    if (!next || next === cursor) break;
    cursor = next;
  }
  return { page, messages };
}

async function getJson(fetchImpl: typeof fetch, pathWithQuery: string, headers: Record<string, string>, nowMs: number): Promise<JsonPage> {
  const response = await fetchImpl(`https://onlyfans.com${pathWithQuery}`, { headers });
  const rotatedCookies = setCookieLines(response).flatMap((line) => {
    const cookie = parseSetCookieLine(line, nowMs);
    return cookie ? [cookie] : [];
  });
  if (response.status === 401) {
    return { ok: false, body: null, reason: "OnlyFans ha rechazado la sesión (401). Pulsa Reconectar.", status: 401, sessionRejected: true, signatureRejected: false, retryAfterMs: 0, rotatedCookies };
  }
  if (response.status === 400) {
    if (folderMediaRoute(pathWithQuery)) {
      return { ok: false, body: null, reason: "OnlyFans respondió 400", status: 400, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, rotatedCookies };
    }
    return { ok: false, body: null, reason: "OnlyFans rechazó la firma", status: 400, sessionRejected: false, signatureRejected: true, retryAfterMs: 0, rotatedCookies };
  }
  if (response.status === 429) {
    return { ok: false, body: null, reason: "OnlyFans respondió 429", status: 429, sessionRejected: false, signatureRejected: false, retryAfterMs: retryAfterMs(response, nowMs), rotatedCookies };
  }
  if (!response.ok) {
    return { ok: false, body: null, reason: `OnlyFans respondió ${response.status}`, status: response.status, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, rotatedCookies };
  }
  try {
    return { ok: true, body: await response.json(), reason: "", status: response.status, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, rotatedCookies };
  } catch {
    return { ok: false, body: null, reason: "OnlyFans no devolvió JSON", status: response.status, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, rotatedCookies };
  }
}

function fatalPage(page: JsonPage): boolean {
  return !page.ok && (page.sessionRejected || page.signatureRejected || page.retryAfterMs > 0);
}

function emptySigned(reason: string | null): SignedChats {
  return { threads: [], messages: [], reason, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, rotatedCookies: [], accepted: false };
}

function listCapOf(options: SignedChatOptions): number {
  const fromEnv = Number(process.env.FANLINK_CHAT_LIST_CAP);
  const raw = options.listCap ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_CHAT_LIST_CAP);
  return Math.min(MAX_LIST_CAP, Math.max(1, Math.floor(raw)));
}

/**
 * Páginas de `/messages` por hilo cuando el llamador no fija `messagePageCap`.
 * `FANLINK_CHAT_MESSAGE_PAGES` vale 1, 2 o 3. El ritmo de la bandeja pasa 1:
 * solo la primera página de los hilos abiertos. De un hilo que nadie tiene
 * abierto no se pide `/messages`: de la lista se guarda el último mensaje.
 */
function messagePageCapOf(options: SignedChatOptions): number {
  const fromEnv = Number(process.env.FANLINK_CHAT_MESSAGE_PAGES);
  const raw = options.messagePageCap ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_MESSAGE_PAGE_CAP);
  return Math.min(MAX_MESSAGE_PAGES, Math.max(1, Math.floor(raw)));
}

function openThreadKeys(options: SignedChatOptions): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const key of options.openThreadKeys ?? []) {
    const clean = key.trim().slice(0, 40);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    keys.push(clean);
    if (keys.length >= MAX_OPEN_THREADS) break;
  }
  return keys;
}

function messagesPath(threadKey: string, cursor: string | null): string {
  return olderChatMessagesPath(threadKey, cursor, MESSAGE_PAGE);
}

/** Una página más antigua, GET firmado. Un 429 no marca leído y deja la espera. */
export async function fetchOlderChatPage(
  state: StorageStateFile,
  deps: SignedChatDeps,
  input: { threadKey: string; fanKey: string | null; accountUserId: string; oldestMessageId: string | null },
): Promise<{ messages: ChatMessage[]; hasMore: boolean; cursor: string | null; retryAfterMs: number; status: number | null; reason: string | null }> {
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) {
    return { messages: [], hasMore: true, cursor: input.oldestMessageId, retryAfterMs: 0, status: null, reason: auth.reason };
  }
  const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
  const path = messagesPath(input.threadKey, input.oldestMessageId);
  if (deps.accountId && deps.sleep) await awaitAccountGap(deps.accountId, deps.now, deps.sleep, deps.minGapMs ?? REQUEST_GAP_MS);
  const page = await getJson(deps.fetch, path, signedHeaders(rules, path, auth, deps.now()), deps.now());
  if (!page.ok) {
    return { messages: [], hasMore: true, cursor: input.oldestMessageId, retryAfterMs: page.retryAfterMs, status: page.status, reason: page.reason };
  }
  const messages = parseChatMessages(page.body, input.threadKey, input.fanKey, input.accountUserId);
  return {
    messages,
    hasMore: messageHasMore(page.body),
    cursor: messageCursor(page.body),
    retryAfterMs: 0,
    status: page.status,
    reason: null,
  };
}

function listHasMore(body: unknown, count: number): boolean {
  if (!body || typeof body !== "object") return false;
  const raw = body as Record<string, unknown>;
  if (raw.hasMore === false || raw.has_more === false) return false;
  if (raw.hasMore === true || raw.has_more === true) return true;
  return count >= CHAT_LIST_PAGE;
}

function nextListOffset(body: unknown, offset: number): number {
  if (body && typeof body === "object") {
    const raw = body as Record<string, unknown>;
    const cursor = raw.nextOffset ?? raw.next_offset;
    if (typeof cursor === "number" && Number.isFinite(cursor) && cursor > offset) return Math.floor(cursor);
  }
  return offset + CHAT_LIST_PAGE;
}

function messageHasMore(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const raw = body as Record<string, unknown>;
  return raw.hasMore === true || raw.has_more === true;
}

function messageCursor(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  const explicit = raw.nextLastId ?? raw.lastId ?? raw.cursor;
  if (typeof explicit === "number" || (typeof explicit === "string" && explicit.trim())) return String(explicit).trim();
  const list = Array.isArray(raw.list) ? raw.list : [];
  let oldest: string | null = null;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const id = (item as Record<string, unknown>).id;
    if (typeof id === "number" || typeof id === "string") oldest = String(id);
  }
  return oldest;
}

function retryAfterMs(response: Response, nowMs: number): number {
  const header = response.headers.get("retry-after")?.trim() ?? "";
  if (/^\d+$/.test(header)) {
    const seconds = Number(header);
    if (seconds > 0) return Math.min(seconds * 1000, MAX_RETRY_MS);
  } else if (/[a-z]/i.test(header)) {
    const at = Date.parse(header);
    if (Number.isFinite(at) && at > nowMs) return Math.min(at - nowMs, MAX_RETRY_MS);
  }
  return backoffDelayMs(0);
}

function setCookieLines(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") {
    const lines = headers.getSetCookie();
    if (lines.length > 0) return lines;
  }
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

/**
 * Una línea Set-Cookie de OnlyFans, lista para el JSON de sesión.
 * No escribe el archivo: eso es el encargo 1-1.
 */
export function parseSetCookieLine(line: string, nowMs: number): StorageCookie | null {
  const parts = line.split(";").map((part) => part.trim()).filter(Boolean);
  const first = parts[0];
  if (!first) return null;
  const eq = first.indexOf("=");
  if (eq <= 0) return null;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  if (!name || /[\r\n]/.test(name) || /[\r\n]/.test(value)) return null;
  let domain = ".onlyfans.com";
  let path = "/";
  let expires = -1;
  let httpOnly = false;
  let secure = false;
  let sameSite: StorageCookie["sameSite"] = "Lax";
  for (const part of parts.slice(1)) {
    const splitAt = part.indexOf("=");
    const key = (splitAt === -1 ? part : part.slice(0, splitAt)).trim().toLowerCase();
    const val = splitAt === -1 ? "" : part.slice(splitAt + 1).trim();
    if (key === "domain" && val) domain = val;
    else if (key === "path" && val) path = val;
    else if (key === "max-age") {
      const seconds = Number(val);
      if (Number.isFinite(seconds)) expires = Math.floor(nowMs / 1000) + Math.floor(seconds);
    } else if (key === "expires") {
      const at = Date.parse(val);
      if (Number.isFinite(at)) expires = Math.floor(at / 1000);
    } else if (key === "httponly") httpOnly = true;
    else if (key === "secure") secure = true;
    else if (key === "samesite") {
      const site = val.toLowerCase();
      sameSite = site === "strict" ? "Strict" : site === "none" ? "None" : "Lax";
    }
  }
  if (!domainMatches(domain, HOST)) return null;
  return { name, value, domain, path, expires, httpOnly, secure, sameSite };
}

/** Búsqueda de la lista de chats. Solo lectura. Confirmada en el bundle, no probada en una cuenta real. */
/**
 * CDF-51: una página de la lista de chats por offset, para el scroll del chatter (como la web de
 * OnlyFans, que pide más al bajar). Misma ruta que la lectura firmada de fondo (skip_users=none).
 * Sin probar contra OnlyFans.
 */
export async function fetchSignedChatListPage(state: StorageStateFile, deps: {
  fetch: typeof fetch;
  now: () => number;
  rules?: SignRules;
}, input: { offset: number }): Promise<{
  threads: ChatThread[];
  hasMore: boolean;
  nextOffset: number;
  reason: string | null;
  sessionRejected: boolean;
  signatureRejected: boolean;
  retryAfterMs: number;
  status: number | null;
}> {
  const offset = Number.isFinite(input.offset) ? Math.max(0, Math.floor(input.offset)) : 0;
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) {
    return { threads: [], hasMore: false, nextOffset: offset, reason: auth.reason, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, status: null };
  }
  const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
  const path = chatListPagePath(offset);
  const page = await getJson(deps.fetch, path, signedHeaders(rules, path, auth, deps.now()), deps.now());
  if (!page.ok) {
    return { threads: [], hasMore: false, nextOffset: offset, reason: page.reason, sessionRejected: page.sessionRejected, signatureRejected: page.signatureRejected, retryAfterMs: page.retryAfterMs, status: page.status };
  }
  const threads = parseChatList(page.body, auth.userId);
  return {
    threads,
    hasMore: threads.length > 0 && listHasMore(page.body, threads.length),
    nextOffset: nextListOffset(page.body, offset),
    reason: null,
    sessionRejected: false,
    signatureRejected: false,
    retryAfterMs: 0,
    status: page.status,
  };
}

export function chatListPagePath(offset: number): string {
  return `/api2/v2/chats?limit=${CHAT_LIST_PAGE}&offset=${Math.max(0, Math.floor(offset))}&skip_users=none&order=recent`;
}

/** Tope de la lectura de fondo: el scroll del chatter empieza a pedir desde ahí. */
export function backgroundChatListCap(): number {
  return listCapOf({});
}

/**
 * Offset que se comprueba la primera vez que el chatter baja la lista.
 * Si la base ya tiene más hilos que el tope del fondo (p. ej. 805 tras un reinicio),
 * no se vuelve a pedir desde 60: se comprueba la última página ya guardada.
 */
export function firstChatScrollProbeOffset(knownCount: number, pageSize = CHAT_LIST_PAGE, backgroundCap = backgroundChatListCap()): number {
  const size = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : CHAT_LIST_PAGE;
  const pages = Math.max(1, Math.ceil(Math.max(0, backgroundCap) / size));
  const lastBackground = (pages - 1) * size;
  const known = Number.isFinite(knownCount) ? Math.max(0, Math.floor(knownCount)) : 0;
  const knownPage = Math.floor(known / size) * size;
  if (knownPage > lastBackground) return Math.max(0, knownPage - size);
  return lastBackground;
}

/** Páginas de 10 que junta una búsqueda de la lupa. Tope para no encadenar lecturas sin fin. Sin probar contra OnlyFans. */
export const CHAT_SEARCH_MAX_PAGES = 5;

/**
 * Por qué una búsqueda de la lupa devuelve solo una parte (contrato de `partialReason`). Es un código estable, sin texto:
 * el aviso para el chatter sale de `chatSearchPartialNote`. Sin probar contra OnlyFans.
 * - `yielded`: había un envío esperando en la cola de la cuenta y la búsqueda le dejó el turno.
 * - `time_limit`: llegó al tope de tiempo total (`CHAT_SEARCH_MAX_TOTAL_MS`).
 * - `superseded`: el chatter ya lanzó otra búsqueda en esa cuenta.
 * - `rate_limited`: OnlyFans respondió 429 en una página posterior.
 * - `session_rejected`: OnlyFans respondió 401 en una página posterior.
 * - `signature_rejected`: OnlyFans respondió 400 (firma) en una página posterior.
 * - `unavailable`: 5xx, respuesta rara o corte de red en una página posterior.
 * - `page_limit`: se juntaron `CHAT_SEARCH_MAX_PAGES` páginas y OnlyFans dice que hay más.
 */
export type ChatSearchPartialReason =
  | "yielded"
  | "time_limit"
  | "superseded"
  | "rate_limited"
  | "session_rejected"
  | "signature_rejected"
  | "unavailable"
  | "page_limit";

/**
 * Tope de tiempo total de una búsqueda de la lupa, contado desde que arranca su trabajo (no desde que esperó en cola).
 * Se mira antes de cada petición, salvo la primera. Con el hueco de 1,5 s entre peticiones son unas 8. Sin probar contra OnlyFans.
 */
export const CHAT_SEARCH_MAX_TOTAL_MS = 12_000;

/** Aviso para el chatter: el motivo en lenguaje sencillo, sin códigos ni nombres de rutas. */
export function chatSearchPartialNote(reason: ChatSearchPartialReason | null): string {
  const base = "Hay más resultados en OnlyFans.";
  switch (reason) {
    case "yielded": return `${base} La búsqueda se paró un momento para dejar pasar un mensaje que se estaba enviando. Vuelve a buscar en unos segundos.`;
    case "time_limit": return `${base} La búsqueda tardaba mucho y se paró. Escribe algo más concreto o vuelve a buscar.`;
    case "superseded": return "Búsqueda cancelada porque se empezó otra.";
    case "rate_limited": return `${base} OnlyFans pidió ir más despacio. Vuelve a buscar en un minuto.`;
    case "session_rejected": return `${base} La sesión de esta cuenta caducó. Pulsa Reconectar y vuelve a buscar.`;
    case "signature_rejected":
    case "unavailable": return `${base} OnlyFans no respondió a la última parte de la búsqueda. Vuelve a buscar en unos minutos.`;
    default: return base;
  }
}

type ChatSearchPage = {
  threads: ChatThread[];
  hasMore: boolean;
  nextOffset: number;
  reason: string | null;
  sessionRejected: boolean;
  signatureRejected: boolean;
  retryAfterMs: number;
  status: number | null;
};

type ChatSearchDeps = {
  fetch: typeof fetch;
  now: () => number;
  rules?: SignRules;
  /**
   * Hueco entre la búsqueda y la ficha de usuarios. Con él, los hilos que llegan sin nombre
   * (la lupa usa skip_users=all, como la web de OnlyFans) se completan con /users/list.
   */
  usersGap?: () => Promise<void>;
  /** CDF-49: el primer GET también respeta el hueco de 1,5 s (la búsqueda va como chat). */
  accountId?: string;
  sleep?: (ms: number) => Promise<void>;
  /** Hay un envío (o la bóveda) esperando en la cola de la cuenta: la búsqueda suelta el turno antes de su siguiente petición. */
  shouldYield?: () => boolean;
  /** Ya hay otra búsqueda más nueva en esa cuenta: esta deja de pedir. */
  shouldAbort?: () => boolean;
  /** Tope de tiempo total (por defecto `CHAT_SEARCH_MAX_TOTAL_MS`). */
  maxTotalMs?: number;
};

/** Estado compartido por las peticiones de UNA búsqueda: cuándo empezó, cuántas hizo y por qué se paró. */
type SearchRun = { startedAt: number; requests: number; stop: ChatSearchPartialReason | null };

function searchStopReason(deps: ChatSearchDeps, run: SearchRun): ChatSearchPartialReason | null {
  if (deps.shouldAbort?.()) return "superseded";
  // La primera petición de la búsqueda siempre sale: sin ella una cola de envíos seguidos la dejaría sin avanzar nunca.
  if (run.requests === 0) return null;
  if (deps.shouldYield?.()) return "yielded";
  if (deps.now() - run.startedAt >= (deps.maxTotalMs ?? CHAT_SEARCH_MAX_TOTAL_MS)) return "time_limit";
  return null;
}

/**
 * Turno de una petición de la búsqueda (página, /users/list o ficha). Se mira ANTES del hueco de 1,5 s y otra vez
 * después, porque un envío puede llegar mientras se espera el hueco. Devuelve false si hay que parar: la petición no sale.
 */
async function searchTurn(deps: ChatSearchDeps, run: SearchRun, gap?: () => Promise<void>): Promise<boolean> {
  const before = searchStopReason(deps, run);
  if (before) { run.stop = before; return false; }
  if (gap) await gap();
  const after = searchStopReason(deps, run);
  if (after) { run.stop = after; return false; }
  run.requests += 1;
  return true;
}

function partialReasonOfFailure(page: { status: number | null; sessionRejected: boolean; signatureRejected: boolean; retryAfterMs: number }): ChatSearchPartialReason {
  if (page.sessionRejected || page.status === 401) return "session_rejected";
  if (page.retryAfterMs > 0 || page.status === 429) return "rate_limited";
  if (page.signatureRejected || page.status === 400) return "signature_rejected";
  return "unavailable";
}

function searchHasMore(body: unknown, count: number): boolean {
  if (!body || typeof body !== "object") return count >= CHAT_SEARCH_LIMIT;
  const raw = body as Record<string, unknown>;
  if (raw.hasMore === false || raw.has_more === false) return false;
  if (raw.hasMore === true || raw.has_more === true) return true;
  return count >= CHAT_SEARCH_LIMIT;
}

function searchNextOffset(body: unknown, offset: number): number {
  if (body && typeof body === "object") {
    const raw = body as Record<string, unknown>;
    const cursor = raw.nextOffset ?? raw.next_offset;
    if (typeof cursor === "number" && Number.isFinite(cursor) && cursor > offset) return Math.floor(cursor);
  }
  return offset + CHAT_SEARCH_LIMIT;
}

/** Tope de fichas sueltas (GET /users/{id}) por página de la lupa cuando /users/list no devuelve el nombre. */
const SEARCH_NAME_LOOKUPS = 5;

async function fillSearchNames(
  threads: ChatThread[],
  deps: ChatSearchDeps,
  run: SearchRun,
  rules: SignRules,
  auth: Exclude<ReturnType<typeof sessionForApi>, { reason: string }>,
): Promise<ChatThread[]> {
  // CDF-51: sin user en la respuesta, los hilos se guardaban como «Fan» / «Sin datos».
  const unnamed = (rows: ChatThread[]) => rows.flatMap((thread) => (!thread.fanName && !thread.fanHandle && thread.fanKey ? [thread.fanKey] : []));
  const usersPath = deps.usersGap ? usersListPath(unnamed(threads)) : null;
  if (!usersPath || !deps.usersGap) return threads;
  let named = threads;
  // Seguimiento #37: antes de cada petición (también /users/list y cada ficha) se mira si hay que ceder; si se para
  // aquí, se devuelven los hilos como están (los que no tienen nombre salen como «Fan»).
  if (!(await searchTurn(deps, run, deps.usersGap))) return named;
  const users = await getJson(deps.fetch, usersPath, signedHeaders(rules, usersPath, auth, deps.now()), deps.now()).catch(() => null);
  if (users?.ok) named = applyUserDirectory(named, parseUsersDirectory(users.body));
  // Si /users/list falla o no trae al fan, se pide su ficha (GET /users/{id}, la misma ruta que ya lee el gasto).
  // Sin probar contra OnlyFans.
  for (const id of unnamed(named).slice(0, SEARCH_NAME_LOOKUPS)) {
    const path = userSpendPath(id);
    if (!path) continue;
    if (!(await searchTurn(deps, run, deps.usersGap))) return named;
    const card = await getJson(deps.fetch, path, signedHeaders(rules, path, auth, deps.now()), deps.now()).catch(() => null);
    if (!card?.ok) continue;
    const people = parseUsersDirectory(card.body).filter((user) => user.id === id);
    if (people.length > 0) named = applyUserDirectory(named, people);
  }
  return named;
}

async function fetchSignedChatSearchPage(
  state: StorageStateFile,
  deps: ChatSearchDeps,
  run: SearchRun,
  input: { query: string; offset: number; firstGet?: boolean },
): Promise<ChatSearchPage> {
  const offset = Number.isFinite(input.offset) ? Math.max(0, Math.floor(input.offset)) : 0;
  const path = chatSearchPath(input.query, offset);
  if (!path) {
    return { threads: [], hasMore: false, nextOffset: offset, reason: null, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, status: null };
  }
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) {
    return { threads: [], hasMore: false, nextOffset: offset, reason: auth.reason, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, status: null };
  }
  // CDF-49: el primer GET de la lupa iba sin hueco y, al ir como chat, podía pegarse a menos de 1,5 s.
  // Las páginas siguientes esperan el hueco de `usersGap` (como antes).
  const gap = input.firstGet
    ? (deps.accountId && deps.sleep ? () => awaitAccountGap(deps.accountId!, deps.now, deps.sleep!, REQUEST_GAP_MS) : undefined)
    : deps.usersGap;
  if (!(await searchTurn(deps, run, gap))) {
    // Se paró antes de pedir esta página: aún hay más (así se llegó hasta aquí).
    return { threads: [], hasMore: !input.firstGet, nextOffset: offset, reason: null, sessionRejected: false, signatureRejected: false, retryAfterMs: 0, status: null };
  }
  const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
  const page = await getJson(deps.fetch, path, signedHeaders(rules, path, auth, deps.now()), deps.now());
  if (!page.ok) {
    return {
      threads: [],
      hasMore: false,
      nextOffset: offset,
      reason: page.reason,
      sessionRejected: page.sessionRejected,
      signatureRejected: page.signatureRejected,
      retryAfterMs: page.retryAfterMs,
      status: page.status,
    };
  }
  const threads = await fillSearchNames(parseChatList(page.body, auth.userId), deps, run, rules, auth);
  return {
    threads,
    hasMore: threads.length > 0 && searchHasMore(page.body, threads.length),
    nextOffset: searchNextOffset(page.body, offset),
    reason: null,
    sessionRejected: false,
    signatureRejected: false,
    retryAfterMs: 0,
    status: page.status,
  };
}

/**
 * Búsqueda de la lupa. Pide la página de 10 y, si OnlyFans indica que hay más, sigue por offset
 * hasta CHAT_SEARCH_MAX_PAGES. Así pueden salir conversaciones antiguas que no caben en la primera página.
 * Si una página posterior falla, se devuelven las anteriores. Sin probar contra OnlyFans.
 *
 * Seguimiento #37: va entera en un solo trabajo de la cola de la cuenta, así que entre petición y petición mira
 * `shouldYield` (envío esperando), `shouldAbort` (otra búsqueda más nueva) y el tope de tiempo. Si para, devuelve lo
 * reunido con `hasMore: true` y `partialReason`. La primera petición siempre sale.
 */
export async function fetchSignedChatSearch(state: StorageStateFile, deps: ChatSearchDeps, input: { query: string; offset?: number }): Promise<{
  threads: ChatThread[];
  hasMore: boolean;
  reason: string | null;
  /** Por qué solo viene una parte. Null si vino todo o si no vino nada por un fallo (entonces va `reason`). */
  partialReason: ChatSearchPartialReason | null;
  sessionRejected: boolean;
  signatureRejected: boolean;
  retryAfterMs: number;
  status: number | null;
}> {
  let offset = Number.isFinite(input.offset ?? 0) ? Math.max(0, Math.floor(input.offset ?? 0)) : 0;
  const run: SearchRun = { startedAt: deps.now(), requests: 0, stop: null };
  const collected: ChatThread[] = [];
  const seen = new Set<string>();
  let hasMore = false;
  let status: number | null = null;
  for (let pages = 0; pages < CHAT_SEARCH_MAX_PAGES; pages += 1) {
    let page: ChatSearchPage;
    try {
      page = await fetchSignedChatSearchPage(state, deps, run, { query: input.query, offset, firstGet: pages === 0 });
    } catch {
      // Corte de red u otra excepción: no tirar las páginas que ya llegaron.
      if (collected.length > 0) {
        return {
          threads: collected,
          hasMore: true,
          reason: "No se pudo leer.",
          partialReason: "unavailable",
          sessionRejected: false,
          signatureRejected: false,
          retryAfterMs: 0,
          status,
        };
      }
      return {
        threads: [],
        hasMore: false,
        reason: "No se pudo leer.",
        partialReason: null,
        sessionRejected: false,
        signatureRejected: false,
        retryAfterMs: 0,
        status,
      };
    }
    status = page.status ?? status;
    if (page.reason && page.threads.length === 0) {
      if (collected.length > 0) {
        return {
          threads: collected,
          hasMore: true,
          reason: page.reason,
          partialReason: partialReasonOfFailure(page),
          sessionRejected: page.sessionRejected,
          signatureRejected: page.signatureRejected,
          retryAfterMs: page.retryAfterMs,
          status,
        };
      }
      return {
        threads: [],
        hasMore: false,
        reason: page.reason,
        partialReason: null,
        sessionRejected: page.sessionRejected,
        signatureRejected: page.signatureRejected,
        retryAfterMs: page.retryAfterMs,
        status: page.status,
      };
    }
    let fresh = 0;
    for (const thread of page.threads) {
      if (seen.has(thread.threadKey)) continue;
      seen.add(thread.threadKey);
      collected.push(thread);
      fresh += 1;
    }
    if (run.stop) {
      return {
        threads: collected,
        hasMore: page.hasMore && collected.length > 0,
        reason: null,
        partialReason: run.stop,
        sessionRejected: false,
        signatureRejected: false,
        retryAfterMs: 0,
        status,
      };
    }
    const advanced = page.nextOffset > offset;
    hasMore = page.hasMore && advanced && fresh > 0;
    if (!hasMore) break;
    offset = page.nextOffset;
  }
  return {
    threads: collected,
    hasMore,
    reason: null,
    partialReason: hasMore ? "page_limit" : null,
    sessionRejected: false,
    signatureRejected: false,
    retryAfterMs: 0,
    status,
  };
}
