import { assertCreatorAccess, WorkspaceAccessError } from "../../../src/lib/access-policy.ts";
import { errorLogText } from "../live/log-safe.ts";
import { ONLINE_FAN_CAP } from "../../../src/lib/online-fan-row.ts";
import { noteStaleOnlineSends } from "../send/online-claim.ts";
import { type SendAccount } from "../send/gate.ts";
import { canSeeOnlineFans, onlineBroadcastGate, visibleOnlineCreatorIds } from "../send/online-broadcast.ts";
import type { SessionManager } from "../sessions/session-manager.ts";
import { accountPause, noteAccountBlock } from "./backoff.ts";
import { accountApiYieldWaiting, awaitAccountGap, REQUEST_GAP_MS, startAccountChatSearch, withAccountApiChat } from "./api-list-pace.ts";
import { markAllChatsRead, markAllReadGate, markChatsSelection, markOpenedChat, markOpenRejected, markReadGate, MARK_SELECTION_MAX } from "./mark-read.ts";
import { backgroundChatListCap, CHAT_LIST_PAGE, type ChatSearchPartialReason, chatSearchPartialNote, fetchSignedChatListPage, fetchSignedChatSearch, sessionForApi } from "./of-chat-api.ts";
import { netFetchOf } from "../net/account-net.ts";
import { loadSignRules } from "./of-sign.ts";
import { mergeOnlineAccounts, type OnlineFan } from "./online-fans.ts";
import { SESSION_EXPIRED_LABEL, signedReadsBlocked } from "./session-link.ts";
import { saveChatRead } from "./chat-store.ts";
import type { ReadSql } from "./store.ts";
import { parseCreatorId, type Account } from "../types.ts";
import { saveSnapshot } from "../metrics/insights-store.ts";
import { noteOnlineRead } from "../notify/whale-online.ts";
import { blockedVisibleSpend, canReadFanSpend, runVisibleFanSpend, spendReadsBlocked } from "./visible-spend.ts";

type StaffAccess = {
  userId: string;
  role: "owner" | "member";
  perms: readonly string[];
  creatorIds: readonly string[];
};

type SignedViewDeps = {
  accessFor: (userId: string) => Promise<StaffAccess>;
  sessions: () => Promise<SessionManager>;
  sql: () => Promise<ReadSql>;
};

let deps: SignedViewDeps | null = null;

/** La app enchufa acceso, gestor y SQL. El test enchufa los suyos. */
export function bindSignedViews(next: SignedViewDeps): void {
  deps = next;
}

function bound(): SignedViewDeps {
  if (!deps) throw new Error("Las vistas firmadas no están enchufadas.");
  return deps;
}

/** Un recuento de fans online solo vale si la lectura salió bien (sin 401, sin 429 y sin motivo de error). */
export function onlineCountUsable(read: { fans: unknown[]; reason: string | null; status?: number | null }): boolean {
  if (read.status === 401 || read.status === 429) return false;
  if (read.fans.length > 0) return true;
  return read.reason == null || read.reason === "Nadie en línea";
}

/** Guarda la lectura buena de «En línea» para el aviso de whale. Nunca rompe la lectura ni pide nada a OnlyFans. */
export async function recordOnlineWhales(sql: ReadSql, creatorId: string, read: { fans: OnlineFan[]; reason: string | null; status?: number | null }): Promise<void> {
  if (!onlineCountUsable(read)) return;
  try {
    await noteOnlineRead(sql, creatorId, read.fans.map((fan) => ({ fanKey: fan.fanKey, fanName: fan.fanName, spentCents: fan.spentCents })));
  } catch (error) {
    console.warn(`[fanlink:whale] no se pudo guardar la lectura de ${creatorId}: ${errorLogText(error)}`);
  }
}

function sendAccount(account: Account): SendAccount {
  return {
    creatorId: account.creatorId,
    accountId: account.id,
    handle: account.identityHandle,
    userId: account.identityUserId,
    label: account.label,
  };
}

export async function listOnlineFansView(userId: string, input: { creatorId: string }): Promise<{ fans: OnlineFan[]; reason: string | null; notices: string[]; cap: number; send: { enabled: boolean; reason: string | null } }> {
  const kit = bound();
  const access = await kit.accessFor(userId);
  if (input.creatorId !== "all" && !canSeeOnlineFans(access, input.creatorId)) {
    throw new WorkspaceAccessError("No tienes acceso para operar la sesión de esa creadora.");
  }
  if (input.creatorId === "all" && access.role !== "owner" && !access.perms.includes("mensajes")) {
    return { fans: [], reason: "Sin datos", notices: [], cap: ONLINE_FAN_CAP, send: { enabled: false, reason: "Sin datos" } };
  }
  const sessions = await kit.sessions();
  const accounts = await sessions.listAccounts();
  const known = accounts.flatMap((account) => account.creatorId ? [account.creatorId] : []);
  const wanted = visibleOnlineCreatorIds(access, input.creatorId, known);
  if (wanted.length === 0) return { fans: [], reason: "Sin datos", notices: [], cap: ONLINE_FAN_CAP, send: { enabled: false, reason: "Sin datos" } };
  await noteStaleOnlineSends(await kit.sql(), Date.now());
  if (input.creatorId === "all") {
    const reads = [];
    for (const creatorId of wanted) {
      const account = accounts.find((item) => item.creatorId === creatorId);
      if (!account || signedReadsBlocked(account)) {
        reads.push({ creatorId, fans: [], reason: SESSION_EXPIRED_LABEL, status: 401 });
        continue;
      }
      const read = await sessions.readOnlineFans(account.id);
      console.info(`[fanlink:online] cuenta=${creatorId} fans=${read.fans.length} motivo=${read.reason ?? "ok"} status=${read.status ?? "sin"}`);
      await recordOnlineWhales(await kit.sql(), creatorId, read);
      reads.push({ creatorId, fans: read.fans, reason: read.reason, status: read.status });
    }
    const merged = mergeOnlineAccounts(reads);
    const reason = merged.fans.length === 0
      ? merged.notices[0] ?? reads.find((read) => read.reason)?.reason ?? "Nadie en línea"
      : null;
    return { fans: merged.fans, reason, notices: merged.notices, cap: ONLINE_FAN_CAP, send: { enabled: false, reason: "Elige una cuenta" } };
  }
  const account = accounts.find((item) => item.creatorId === input.creatorId);
  if (!account) return { fans: [], reason: "Sin datos", notices: [], cap: ONLINE_FAN_CAP, send: { enabled: false, reason: "Sin datos" } };
  const gate = onlineBroadcastGate(process.env, {
    creatorId: account.creatorId,
    accountId: account.id,
    handle: account.identityHandle,
    userId: account.identityUserId,
    label: account.label,
  });
  const send = { enabled: gate.allowed, reason: gate.allowed ? null : gate.reason };
  if (signedReadsBlocked(account)) {
    return { fans: [], reason: SESSION_EXPIRED_LABEL, notices: [`${input.creatorId}: ${SESSION_EXPIRED_LABEL}`], cap: ONLINE_FAN_CAP, send };
  }
  const read = await sessions.readOnlineFans(account.id);
  console.info(`[fanlink:online] cuenta=${input.creatorId} fans=${read.fans.length} motivo=${read.reason ?? "ok"} status=${read.status ?? "sin"}`);
  const notices = read.status === 401 || read.reason === SESSION_EXPIRED_LABEL
    ? [`${input.creatorId}: ${SESSION_EXPIRED_LABEL}`]
    : [];
  // Lo ya leído sirve al dashboard (fans online): no pide nada más a OnlyFans.
  if (onlineCountUsable(read)) {
    await saveSnapshot(await kit.sql(), { creatorId: input.creatorId, metric: "online", takenAt: new Date(), value: read.fans.length }).catch(() => undefined);
  }
  await recordOnlineWhales(await kit.sql(), input.creatorId, read);
  return { fans: read.fans, reason: read.reason, notices, cap: ONLINE_FAN_CAP, send };
}

export async function readVisibleFanSpendView(userId: string, input: { creatorId: string; fanIds: string[]; cardIds?: string[] }): Promise<{ byFan: Record<string, number | null>; retryAfterMs: number; blocked: boolean }> {
  const kit = bound();
  const access = await kit.accessFor(userId);
  if (!canReadFanSpend(access.role, access.perms)) {
    throw new WorkspaceAccessError("No tienes permiso para leer los chats.");
  }
  const creatorId = parseCreatorId(input.creatorId);
  assertCreatorAccess(access, creatorId);
  const fanIds = [...new Set(input.fanIds.filter((id) => /^\d{1,20}$/.test(id)))].slice(0, 10);
  const sessions = await kit.sessions();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account || fanIds.length === 0) return { byFan: {}, retryAfterMs: 0, blocked: false };
  const epoch = sessions.sessionGeneration(account.id);
  const blocked = blockedVisibleSpend(
    accountPause(account.id)?.until ?? null,
    spendReadsBlocked(account) || signedReadsBlocked(account),
    Date.now(),
  );
  if (blocked) return blocked;
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { byFan: {}, retryAfterMs: 0, blocked: false };
  }
  const auth = sessionForApi(state, Date.now());
  if ("reason" in auth) return { byFan: {}, retryAfterMs: 0, blocked: false };
  const rules = await loadSignRules(fetch, Date.now());
  const sql = await kit.sql();
  const known = await sql.query<{ fan_key: string; spent_cents: number | null }>(
    "select fan_key, spent_cents from of_chat_thread where creator_id = $1 and fan_key = any($2)",
    [creatorId, fanIds],
  ).catch(() => [] as Array<{ fan_key: string; spent_cents: number | null }>);
  const knownSpend = new Map(known.map((row) => [row.fan_key, row.spent_cents]));
  return withAccountApiChat(account.id, async () => runVisibleFanSpend({
    accountId: account.id,
    creatorId,
    fanIds,
    cardIds: input.cardIds,
    knownSpend,
    auth,
    rules,
    fetch: netFetchOf(sessions, account.id, "api2-lectura"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    sql,
    log: (line) => console.info(line),
    onSessionRejected: () => sessions.noteApiSessionRejected(account.id, epoch),
    onBlock: (reason) => noteAccountBlock(account.id, reason),
  }));
}

export async function markChatOpenedView(userId: string, input: { creatorId: string; threadKey: string }): Promise<{ marked: boolean }> {
  const kit = bound();
  const access = await kit.accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  const creatorId = parseCreatorId(input.creatorId);
  assertCreatorAccess(access, creatorId);
  const sessions = await kit.sessions();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { marked: false };
  if (markOpenRejected(account.identityState, accountPause(account.id) != null)) return { marked: false };
  const fields = sendAccount(account);
  if (!markReadGate(process.env.FANLINK_CHAT_MARK_READ, process.env.FANLINK_SEND_ALLOW_ACCOUNTS, fields).allowed) {
    return { marked: false };
  }
  const epoch = sessions.sessionGeneration(account.id);
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { marked: false };
  }
  const auth = sessionForApi(state, Date.now());
  if ("reason" in auth) return { marked: false };
  const rules = await loadSignRules(fetch, Date.now());
  const result = await markOpenedChat({
    accountId: account.id,
    creatorId,
    threadKey: input.threadKey,
    flag: process.env.FANLINK_CHAT_MARK_READ,
    allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
    account: fields,
    sql: await kit.sql(),
    fetch: netFetchOf(sessions, account.id, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    rules,
    auth,
    log: (line) => console.info(line),
    onSessionRejected: () => sessions.noteApiSessionRejected(account.id, epoch),
  });
  return { marked: result.status != null && result.status >= 200 && result.status < 300 };
}

export type MarkChatsReadReply = {
  ok: boolean;
  /** Cuántos chats quedaron leídos en OnlyFans. */
  marked: number;
  /** Texto para el chatter, sencillo y sin datos técnicos. Null si todo fue bien. */
  reason: string | null;
};

const MARK_READ_OFF = "Marcar como leído no está activo en esta cuenta.";
const MARK_ALL_OFF = "Marcar todo como leído no está activo para esta cuenta.";

/** Sesión firmada de la cuenta para escribir marcas de lectura, o el texto que se le enseña al chatter. */
async function markReadSession(userId: string, creatorIdRaw: string): Promise<{
  creatorId: string;
  account: Account;
  sessions: SessionManager;
  auth: { cookie: string; userId: string; xBc: string };
  rules: Awaited<ReturnType<typeof loadSignRules>>;
  epoch: number;
} | { reason: string }> {
  const kit = bound();
  const access = await kit.accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  const creatorId = parseCreatorId(creatorIdRaw);
  assertCreatorAccess(access, creatorId);
  const sessions = await kit.sessions();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { reason: "Esta cuenta no está conectada." };
  if (markOpenRejected(account.identityState, accountPause(account.id) != null)) {
    return { reason: "La cuenta está en pausa un momento. Inténtalo en unos minutos." };
  }
  const epoch = sessions.sessionGeneration(account.id);
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { reason: "Sesión caducada, reconecta la cuenta." };
  }
  const auth = sessionForApi(state, Date.now());
  if ("reason" in auth) return { reason: "Sesión caducada, reconecta la cuenta." };
  const rules = await loadSignRules(fetch, Date.now());
  return { creatorId, account, sessions, auth, rules, epoch };
}

/**
 * «Marcar todo como leído» de una creadora. Escritura real en OnlyFans: `POST /api2/v2/chats/mark-as-read` sin cuerpo.
 * Apagada salvo FANLINK_CHAT_MARK_READ=true y la cuenta en FANLINK_MARK_ALL_READ_ACCOUNTS. Sin probar contra OnlyFans.
 */
export async function markAllChatsReadView(userId: string, input: { creatorId: string }): Promise<MarkChatsReadReply> {
  const kit = bound();
  const creatorId = parseCreatorId(input.creatorId);
  if (!markAllReadGate(process.env.FANLINK_CHAT_MARK_READ, process.env.FANLINK_MARK_ALL_READ_ACCOUNTS, creatorId).allowed) {
    // Permisos antes que el aviso: quien no puede escribir recibe el error de siempre.
    const access = await kit.accessFor(userId);
    if (access.role !== "owner" && !access.perms.includes("mensajes")) throw new WorkspaceAccessError("No tienes permiso para escribir.");
    assertCreatorAccess(access, creatorId);
    return { ok: false, marked: 0, reason: MARK_ALL_OFF };
  }
  const ready = await markReadSession(userId, input.creatorId);
  if ("reason" in ready) return { ok: false, marked: 0, reason: ready.reason };
  const result = await markAllChatsRead({
    accountId: ready.account.id,
    creatorId: ready.creatorId,
    flag: process.env.FANLINK_CHAT_MARK_READ,
    allowlist: process.env.FANLINK_MARK_ALL_READ_ACCOUNTS,
    sql: await kit.sql(),
    fetch: netFetchOf(ready.sessions, ready.account.id, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    rules: ready.rules,
    auth: ready.auth,
    log: (line) => console.info(line),
    onSessionRejected: () => ready.sessions.noteApiSessionRejected(ready.account.id, ready.epoch),
  });
  if (result.done) return { ok: true, marked: result.cleared, reason: null };
  if (result.status === 429) return { ok: false, marked: 0, reason: "OnlyFans pide esperar un poco. Inténtalo en unos minutos." };
  if (result.status === 401) return { ok: false, marked: 0, reason: "Sesión caducada, reconecta la cuenta." };
  return { ok: false, marked: 0, reason: "No se pudo marcar todo como leído. Inténtalo otra vez." };
}

/** Marca como leídos los chats elegidos de una creadora, de uno en uno por la ruta de abrir un chat. Máximo `MARK_SELECTION_MAX` por llamada; el cliente manda tandas de ese tamaño (`markInBatches`). */
export async function markChatsReadView(userId: string, input: { creatorId: string; threadKeys: string[] }): Promise<MarkChatsReadReply> {
  const kit = bound();
  const creatorId = parseCreatorId(input.creatorId);
  // Marcar una selección también es una escritura en bloque: mismo permiso que «marcar todo» (flag + cuenta en la lista) y además la puerta de siempre de abrir un chat.
  const allowed = markAllReadGate(process.env.FANLINK_CHAT_MARK_READ, process.env.FANLINK_MARK_ALL_READ_ACCOUNTS, creatorId).allowed
    && markReadGate(process.env.FANLINK_CHAT_MARK_READ, process.env.FANLINK_SEND_ALLOW_ACCOUNTS).allowed;
  if (!allowed) {
    const access = await kit.accessFor(userId);
    if (access.role !== "owner" && !access.perms.includes("mensajes")) throw new WorkspaceAccessError("No tienes permiso para escribir.");
    assertCreatorAccess(access, creatorId);
    return { ok: false, marked: 0, reason: MARK_READ_OFF };
  }
  const keys = (Array.isArray(input.threadKeys) ? input.threadKeys : []).filter((key): key is string => typeof key === "string").slice(0, MARK_SELECTION_MAX * 2);
  if (keys.length === 0) return { ok: true, marked: 0, reason: null };
  const ready = await markReadSession(userId, input.creatorId);
  if ("reason" in ready) return { ok: false, marked: 0, reason: ready.reason };
  const sql = await kit.sql();
  const fields = sendAccount(ready.account);
  const result = await markChatsSelection({
    threadKeys: keys,
    paused: () => accountPause(ready.account.id) != null,
    mark: (threadKey) => markOpenedChat({
      accountId: ready.account.id,
      creatorId: ready.creatorId,
      threadKey,
      flag: process.env.FANLINK_CHAT_MARK_READ,
      allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
      account: fields,
      sql,
      fetch: netFetchOf(ready.sessions, ready.account.id, "api2-envio"),
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      rules: ready.rules,
      auth: ready.auth,
      log: (line) => console.info(line),
      onSessionRejected: () => ready.sessions.noteApiSessionRejected(ready.account.id, ready.epoch),
    }),
  });
  const rest = result.failed + (result.stoppedBy ? result.skipped : 0);
  if (rest === 0) return { ok: true, marked: result.marked, reason: null };
  const reason = result.stoppedBy === "limit"
    ? `Se marcaron ${result.marked} chats; esta tanda admite hasta ${MARK_SELECTION_MAX}. Manda el resto en otra tanda.`
    : result.stoppedBy === "pause"
      ? "OnlyFans pide esperar un poco. Los demás chats quedaron sin marcar."
      : "Algunos chats no se pudieron marcar. Inténtalo otra vez.";
  return { ok: false, marked: result.marked, reason };
}

export type ChatSearchHit = {
  creatorId: string;
  threadKey: string;
  fanKey: string | null;
  fanHandle: string | null;
  fanName: string | null;
  lastMessageAt: string | null;
  excerpt: string | null;
  unread: number | null;
  avatarUrl: string | null;
  online: boolean | null;
  lastSeenAt: string | null;
  spentCents: number | null;
};

/**
 * Búsqueda remota de la lista, solo lectura, en la sesión de esa creadora.
 * Ruta confirmada en el JS público de OnlyFans. No está probada en una cuenta real.
 */
export async function searchChatsView(userId: string, input: { creatorId: string; query: string }): Promise<{
  ok: boolean;
  hits: ChatSearchHit[];
  reason: string | null;
  hasMore: boolean;
  /**
   * Contrato (seguimiento #37): por qué solo viene una parte, o null. Valores: `yielded`, `time_limit`, `superseded`,
   * `rate_limited`, `session_rejected`, `signature_rejected`, `unavailable`, `page_limit`. El texto para el chatter
   * ya va en `reason`, en lenguaje sencillo; el frontend puede ignorar este campo.
   */
  partialReason: ChatSearchPartialReason | null;
  untested: true;
}> {
  const kit = bound();
  const access = await kit.accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para leer los chats.");
  }
  const creatorId = parseCreatorId(input.creatorId);
  assertCreatorAccess(access, creatorId);
  const sessions = await kit.sessions();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { ok: false, hits: [], reason: "Sin datos", hasMore: false, partialReason: null, untested: true };
  if (signedReadsBlocked(account)) {
    return { ok: false, hits: [], reason: SESSION_EXPIRED_LABEL, hasMore: false, partialReason: null, untested: true };
  }
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, hits: [], reason: "No se pudo leer.", hasMore: false, partialReason: null, untested: true };
  }
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  // Seguimiento #37: si este chatter lanza otra búsqueda en esta cuenta, esta deja de pedir páginas.
  const search = startAccountChatSearch(account.id, userId);
  const read = await withAccountApiChat(account.id, () => fetchSignedChatSearch(state, {
    fetch: netFetchOf(sessions, account.id, "api2-lectura"),
    now: () => Date.now(),
    accountId: account.id,
    sleep,
    usersGap: () => awaitAccountGap(account.id, () => Date.now(), sleep, REQUEST_GAP_MS),
    // Seguimiento #37: la búsqueda va entera en un solo trabajo de la cola; antes de CADA petición (páginas,
    // /users/list y fichas) mira si hay un envío esperando y, si lo hay, suelta el turno y devuelve lo reunido.
    shouldYield: () => accountApiYieldWaiting(account.id),
    shouldAbort: () => search.superseded(),
  }, { query: input.query, offset: 0 }));
  if (read.sessionRejected) {
    const epoch = sessions.sessionGeneration(account.id);
    sessions.noteApiSessionRejected(account.id, epoch);
    if (read.threads.length === 0) {
      return { ok: false, hits: [], reason: read.reason ?? SESSION_EXPIRED_LABEL, hasMore: false, partialReason: null, untested: true };
    }
  }
  if (read.retryAfterMs > 0) {
    noteAccountBlock(account.id, "429");
    if (read.threads.length === 0) {
      return { ok: false, hits: [], reason: read.reason, hasMore: false, partialReason: null, untested: true };
    }
  }
  if (read.reason && read.threads.length === 0) {
    return { ok: false, hits: [], reason: read.reason, hasMore: false, partialReason: null, untested: true };
  }
  if (read.threads.length > 0) {
    await saveChatRead(await kit.sql(), creatorId, {
      threads: read.threads,
      messages: [],
      reason: null,
      jsonPaths: [],
      list: "head",
    });
  }
  const hits = read.threads.map((thread) => ({
    creatorId,
    threadKey: thread.threadKey,
    fanKey: thread.fanKey,
    fanHandle: thread.fanHandle,
    fanName: thread.fanName,
    lastMessageAt: thread.lastMessageAt,
    excerpt: thread.excerpt,
    unread: thread.unread,
    avatarUrl: thread.avatarUrl,
    online: thread.online,
    lastSeenAt: thread.lastSeenAt ?? null,
    spentCents: thread.spentCents,
  }));
  const partial = read.threads.length > 0 && (Boolean(read.reason) || read.hasMore);
  const partialReason = partial ? read.partialReason ?? (read.reason ? "unavailable" : "page_limit") : null;
  return {
    ok: true,
    hits,
    // El texto de siempre «Hay más resultados en OnlyFans.» ahora lleva el motivo en lenguaje sencillo.
    reason: partial ? chatSearchPartialNote(partialReason) : null,
    hasMore: read.hasMore || Boolean(read.reason && read.threads.length > 0),
    partialReason,
    untested: true,
  };
}


/** Offset de OnlyFans por creadora para el scroll de la lista (en memoria; se pierde al reiniciar). */
const chatListOffsets = new Map<string, number>();
/** Un scroll a la vez por creadora: dos chatters seguidos no leen la misma página ni se pisan el offset. */
const chatScrollQueue = new Map<string, Promise<unknown>>();
const CHAT_SCROLL_MAX_PAGES = 3;

type ChatScrollResult = { ok: boolean; added: number; done: boolean; reason: string | null };

/** Para tests: olvida el offset y la cola del scroll. */
export function resetChatScrollState(): void {
  chatListOffsets.clear();
  chatScrollQueue.clear();
}

/**
 * CDF-51: al bajar la lista, pide a OnlyFans la página siguiente por offset (API firmada, prioridad de
 * usuario, con el hueco de la cuenta). Sin tope de conversaciones. Si una página solo trae hilos ya
 * guardados, sigue hasta CHAT_SCROLL_MAX_PAGES en la misma llamada. Sin probar contra OnlyFans.
 *
 * La primera vez por creadora no se salta a ciegas hasta el tope de la lectura de fondo: si esa lectura
 * se cortó antes, faltarían hilos intermedios. Se comprueba la última página que el fondo debía leer:
 * si todos sus hilos ya están guardados, el fondo llegó hasta ahí y se sigue desde ese tope; si falta
 * alguno, se recorre la lista desde el principio hasta el tope (solo esa vez).
 */
export function loadMoreChatsSignedView(userId: string, input: { creatorId: string }): Promise<ChatScrollResult> {
  const key = parseCreatorId(input.creatorId);
  const previous = chatScrollQueue.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => loadMoreChats(userId, input));
  const tail = run.catch(() => undefined);
  chatScrollQueue.set(key, tail);
  void tail.then(() => {
    if (chatScrollQueue.get(key) === tail) chatScrollQueue.delete(key);
  });
  return run;
}

async function loadMoreChats(userId: string, input: { creatorId: string }): Promise<ChatScrollResult> {
  const kit = bound();
  const access = await kit.accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para leer los chats.");
  }
  const creatorId = parseCreatorId(input.creatorId);
  assertCreatorAccess(access, creatorId);
  const sessions = await kit.sessions();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { ok: false, added: 0, done: false, reason: "Sin datos" };
  if (signedReadsBlocked(account)) return { ok: false, added: 0, done: false, reason: SESSION_EXPIRED_LABEL };
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, added: 0, done: false, reason: "No se pudo leer." };
  }
  const sql = await kit.sql();
  const knownRows = await sql.query<{ thread_key: string }>("select thread_key from of_chat_thread where creator_id = $1", [creatorId]);
  const known = new Set(knownRows.map((row) => row.thread_key));
  const net = netFetchOf(sessions, account.id, "api2-lectura");
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  let added = 0;

  /** Lee una página y guarda sus hilos. `stop` trae la respuesta final si la lectura no sirve. */
  const readPage = async (at: number): Promise<{ stop: ChatScrollResult } | { read: Awaited<ReturnType<typeof fetchSignedChatListPage>>; fresh: number }> => {
    const read = await withAccountApiChat(account.id, async () => {
      await awaitAccountGap(account.id, () => Date.now(), sleep, REQUEST_GAP_MS);
      return fetchSignedChatListPage(state, { fetch: net, now: () => Date.now() }, { offset: at });
    });
    if (read.sessionRejected) {
      sessions.noteApiSessionRejected(account.id, sessions.sessionGeneration(account.id));
      return { stop: { ok: false, added, done: false, reason: read.reason ?? SESSION_EXPIRED_LABEL } };
    }
    if (read.retryAfterMs > 0) {
      noteAccountBlock(account.id, "429");
      return { stop: { ok: false, added, done: false, reason: read.reason } };
    }
    if (read.reason) return { stop: { ok: false, added, done: false, reason: read.reason } };
    if (read.threads.length > 0) {
      // Sin mensajes: el extracto llega en el hilo y no se disparan avisos de mensajes viejos.
      await saveChatRead(sql, creatorId, { threads: read.threads, messages: [], reason: null, jsonPaths: [], list: "head" });
    }
    const fresh = read.threads.filter((thread) => !known.has(thread.threadKey));
    for (const thread of fresh) known.add(thread.threadKey);
    added += fresh.length;
    return { read, fresh: fresh.length };
  };

  let offset = chatListOffsets.get(creatorId);
  let maxPages = CHAT_SCROLL_MAX_PAGES;
  if (offset === undefined) {
    const backgroundPages = Math.max(1, Math.ceil(backgroundChatListCap() / CHAT_LIST_PAGE));
    const lastBackground = (backgroundPages - 1) * CHAT_LIST_PAGE;
    const probe = await readPage(lastBackground);
    if ("stop" in probe) return probe.stop;
    const complete = probe.read.threads.length > 0 && probe.fresh === 0;
    if (complete) {
      offset = probe.read.nextOffset > lastBackground ? probe.read.nextOffset : lastBackground + CHAT_LIST_PAGE;
      chatListOffsets.set(creatorId, offset);
      if (!probe.read.hasMore) return { ok: true, added, done: true, reason: null };
    } else {
      // El fondo no llegó al tope: se recorre desde el principio para no saltar hilos intermedios.
      offset = 0;
      maxPages += backgroundPages;
    }
  }
  for (let pages = 0; pages < maxPages; pages += 1) {
    const page = await readPage(offset);
    if ("stop" in page) return page.stop;
    const { read } = page;
    offset = read.nextOffset > offset ? read.nextOffset : offset + CHAT_LIST_PAGE;
    chatListOffsets.set(creatorId, offset);
    if (!read.hasMore) return { ok: true, added, done: true, reason: null };
    if (page.fresh > 0) break;
  }
  return { ok: true, added, done: false, reason: null };
}
