import { assertCreatorAccess, WorkspaceAccessError } from "../../../src/lib/access-policy.ts";
import { errorLogText } from "../live/log-safe.ts";
import { ONLINE_FAN_CAP } from "../../../src/lib/online-fan-row.ts";
import { noteStaleOnlineSends } from "../send/online-claim.ts";
import { type SendAccount } from "../send/gate.ts";
import { canSeeOnlineFans, onlineBroadcastGate, visibleOnlineCreatorIds } from "../send/online-broadcast.ts";
import type { SessionManager } from "../sessions/session-manager.ts";
import { accountPause, noteAccountBlock } from "./backoff.ts";
import { awaitAccountGap, REQUEST_GAP_MS, withAccountApiUi } from "./api-list-pace.ts";
import { markOpenedChat, markOpenRejected, markReadGate } from "./mark-read.ts";
import { backgroundChatListCap, CHAT_LIST_PAGE, fetchSignedChatListPage, fetchSignedChatSearch, sessionForApi } from "./of-chat-api.ts";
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
  return withAccountApiUi(account.id, async () => runVisibleFanSpend({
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
  if (!account) return { ok: false, hits: [], reason: "Sin datos", untested: true };
  if (signedReadsBlocked(account)) {
    return { ok: false, hits: [], reason: SESSION_EXPIRED_LABEL, untested: true };
  }
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, hits: [], reason: "No se pudo leer.", untested: true };
  }
  const read = await withAccountApiUi(account.id, () => fetchSignedChatSearch(state, {
    fetch: netFetchOf(sessions, account.id, "api2-lectura"),
    now: () => Date.now(),
    usersGap: () => awaitAccountGap(account.id, () => Date.now(), (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)), REQUEST_GAP_MS),
  }, { query: input.query, offset: 0 }));
  if (read.sessionRejected) {
    const epoch = sessions.sessionGeneration(account.id);
    sessions.noteApiSessionRejected(account.id, epoch);
    return { ok: false, hits: [], reason: read.reason ?? SESSION_EXPIRED_LABEL, untested: true };
  }
  if (read.retryAfterMs > 0) {
    noteAccountBlock(account.id, "429");
    return { ok: false, hits: [], reason: read.reason, untested: true };
  }
  if (read.reason && read.threads.length === 0) {
    return { ok: false, hits: [], reason: read.reason, untested: true };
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
  return { ok: true, hits, reason: null, untested: true };
}


/** Offset de OnlyFans por creadora para el scroll de la lista. Arranca en el tope de la lectura de fondo. */
const chatListOffsets = new Map<string, number>();
const CHAT_SCROLL_MAX_PAGES = 3;

/**
 * CDF-51: al bajar la lista, pide a OnlyFans la página siguiente por offset (API firmada, prioridad de
 * usuario, con el hueco de la cuenta). Sin tope de conversaciones. Si una página solo trae hilos ya
 * guardados, sigue hasta CHAT_SCROLL_MAX_PAGES en la misma llamada. Sin probar contra OnlyFans.
 */
export async function loadMoreChatsSignedView(userId: string, input: { creatorId: string }): Promise<{
  ok: boolean;
  added: number;
  done: boolean;
  reason: string | null;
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
  let offset = chatListOffsets.get(creatorId) ?? Math.max(0, Math.floor(backgroundChatListCap() / CHAT_LIST_PAGE) * CHAT_LIST_PAGE);
  const net = netFetchOf(sessions, account.id, "api2-lectura");
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  let added = 0;
  for (let pages = 0; pages < CHAT_SCROLL_MAX_PAGES; pages += 1) {
    const read = await withAccountApiUi(account.id, async () => {
      await awaitAccountGap(account.id, () => Date.now(), sleep, REQUEST_GAP_MS);
      return fetchSignedChatListPage(state, { fetch: net, now: () => Date.now() }, { offset });
    });
    if (read.sessionRejected) {
      sessions.noteApiSessionRejected(account.id, sessions.sessionGeneration(account.id));
      return { ok: false, added, done: false, reason: read.reason ?? SESSION_EXPIRED_LABEL };
    }
    if (read.retryAfterMs > 0) {
      noteAccountBlock(account.id, "429");
      return { ok: false, added, done: false, reason: read.reason };
    }
    if (read.reason) return { ok: false, added, done: false, reason: read.reason };
    if (read.threads.length > 0) {
      // Sin mensajes: el extracto llega en el hilo y no se disparan avisos de mensajes viejos.
      await saveChatRead(sql, creatorId, { threads: read.threads, messages: [], reason: null, jsonPaths: [], list: "head" });
    }
    const fresh = read.threads.filter((thread) => !known.has(thread.threadKey));
    for (const thread of fresh) known.add(thread.threadKey);
    added += fresh.length;
    offset = read.nextOffset > offset ? read.nextOffset : offset + CHAT_LIST_PAGE;
    chatListOffsets.set(creatorId, offset);
    if (!read.hasMore) return { ok: true, added, done: true, reason: null };
    if (fresh.length > 0) break;
  }
  return { ok: true, added, done: false, reason: null };
}
