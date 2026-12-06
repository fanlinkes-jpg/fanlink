import { EARNINGS_GET_TIMEOUT_MS, earningsDaysFromEnv, readSignedEarnings, resolveSignedEarnings, saveSignedEarnings, shouldReadSignedEarnings, signedEarningsLogLine, signedEarningsWarning } from "../../server/of-sessions/sync/earnings-signed.ts";
import { creatorReadLogLine } from "../../server/of-sessions/sync/read-log.ts";
import { noteOfListsFailure, ofListsRunning, signedGet, syncOfUserLists } from "../../server/of-sessions/sync/of-user-lists.ts";
import { bootNativeIdentity } from "../../server/of-sessions/sessions/native-identity-boot.ts";
import { refreshFanLists } from "../../server/of-sessions/campaigns/fan-lists-store.ts";
import { gatedUnsendWriter, massUnsendGate } from "../../server/of-sessions/campaigns/mass-unsend.ts";
import path from "node:path";
import { loadMessageDashboard } from "../../server/of-sessions/metrics/message-dashboard.ts";
import { normalizeMessageQuery, type MessageDashboardView } from "./message-dashboard.ts";
import { normalizeReportPrefs, REPORT_PREF_KEY, type ReportPrefs } from "./creator-report.ts";
import { saveStatValues } from "../../server/of-sessions/metrics/stats-store.ts";
import { archivedBillingInScope, assertCreatorAccess, assertOwnerForce, canManageOfSessions, canOperateCreator, canSeeAgencyEarnings, creatorIdsForChats, hasPerm, seesAllCreators, WorkspaceAccessError } from "@/lib/access-policy";
import { DEV_USER_ID, authConfigured } from "@/lib/auth/verify.server";
import { dbSource, getSql, pgliteDataDir, setQueryObserver } from "@/lib/db";
import { listDeletedCreators, readPausedCreatorIds, readWorkspaceState, removeAccountFiles, removeFromAccountsFile } from "../../server/of-sessions/store/account-cleanup.mjs";
import {
  afterDropCommitRows,
  backupCreatorAccount,
  confirmCreatorName,
  creatorNameFromState,
  deleteCreatorRows,
  setCreatorStatusInWorkspace,
} from "../../server/of-sessions/store/account-lifecycle.ts";
import { CreatorPausedError, isPausedAccount, isPausedCreator, rememberAccountPause, setPausedCreators } from "../../server/of-sessions/store/creator-pause.ts";
import { ensureStaff } from "@/lib/workspace-store";
import { readFailing } from "@/lib/creator-metrics";
import { beginCreatorLogin } from "../../server/of-sessions/connect.ts";
import { readWhenFree, waitUntilAccountIdle } from "../../server/of-sessions/sync/read-queue.ts";
import { messages, publicSyncReason } from "../../server/of-sessions/messages.ts";
import { syncStatusOf } from "./sync-status.ts";
import { parseCreatorId } from "../../server/of-sessions/types.ts";
import { assertNoCredentials } from "../../server/of-sessions/credentials.ts";
import { loadCrmSessionConfig } from "../../server/of-sessions/config.ts";
import { onlyFansSite } from "../../server/of-sessions/sessions/onlyfans.ts";
import { createPlaywrightFactory } from "../../server/of-sessions/sessions/browser-factory.ts";
import type { SessionManager } from "../../server/of-sessions/sessions/session-manager.ts";
import { netFetchForCreatorOf } from "../../server/of-sessions/net/account-net.ts";
import {
  attachProcessShutdown,
  BrowserSupervisor,
  signedKeepAliveFromContext,
  supervisorEnabled,
} from "../../server/of-sessions/sessions/browser-supervisor.ts";
import { showSiteHome } from "../../server/of-sessions/sessions/live-home.ts";
import { logProxyCountryNotice } from "../../server/of-sessions/sessions/proxy-geo.ts";
import { newArmedPage } from "../../server/of-sessions/sessions/page-fingerprint.ts";
import { createSessionRuntime } from "../../server/of-sessions/runtime.ts";
import { AccountStore } from "../../server/of-sessions/store/account-store.ts";
import { DbAccountStore } from "../../server/of-sessions/store/db-account-store.ts";
import { createMirroringStore } from "../../server/of-sessions/store/mirroring-store.ts";
import type { Account } from "../../server/of-sessions/types.ts";
import type { CollectedChats } from "../../server/of-sessions/sync/collect-chats.ts";
import type { CreatorChatList, CreatorReadList, CreatorReadView, CreatorSessionView } from "./of-sessions.ts";
import { proxyLabel, readAccountProxy } from "../../server/of-sessions/proxy.ts";
import { assignFreeProxy, saveAccountProxyExclusive } from "../../server/of-sessions/proxy-pool.ts";
import { readCreatorAvatar } from "../../server/of-sessions/sync/creator-avatar-cache.ts";
import { syncAssignments } from "../../server/of-sessions/metrics/assignments.ts";
import { dashboardViewFor } from "../../server/of-sessions/metrics/dashboard.ts";
import { apiListStep, passApiListAccounts, shouldReadApiList } from "../../server/of-sessions/sync/api-list-cycle.ts";
import { passNotificationAccounts } from "../../server/of-sessions/sync/notification-cycle.ts";
import type { NotificationPace } from "../../server/of-sessions/sync/api-list-pace.ts";
import { accountSessionNotices, deriveConnectedFromLastRead, SESSION_EXPIRED_LABEL, signedReadsBlocked } from "../../server/of-sessions/sync/session-link.ts";
import { accountPause, blockKind, listAccountPauses, noteAccountBlock } from "../../server/of-sessions/sync/backoff.ts";
import { presentTeamMetrics } from "../../server/of-sessions/metrics/present-team.ts";
import { persistAttributions, readAttributions, readMassLaunches } from "../../server/of-sessions/metrics/attribution-store.ts";
import { attributeSales, noticeSales, type TeamSale } from "../../server/of-sessions/metrics/team.ts";
import { creatorIdsForReads } from "@/lib/dashboard-config";
import { assertChatFanCardThreadLimit, chatFanCardsFrom, type ChatFanCard } from "@/lib/chat-fan-cards";
import { deliverFanAlerts } from "../../server/of-sessions/notify/deliver.ts";
import { chatIntervalMinFromEnv } from "../../server/of-sessions/sync/chats.ts";
import { chatIntervalMinutes, inboxIsOpen, activeThreadWatches } from "../../server/of-sessions/sync/live.ts";
import { openWatchContext, runInboxWatch } from "../../server/of-sessions/sync/inbox-watch.ts";
import { pickAccountWatch } from "../../server/of-sessions/sync/watch-plan.ts";
import { ensureHistoryThread, listChatCounters, listChatMeta, listChats, listOpenHistory, listPendingOutbounds, listRecentMatches, listThreadHistory, markChatList, markHistory, markOutboundAwaiting, noteHistoryCursor, readOpenGap, recordOutbound, storedTopBelow, saveChatRead, saveFanCards, storedMessageSignatures, threadHasStoredMessages, writeOpenGap } from "../../server/of-sessions/sync/chat-store.ts";
import { historyAdvance, historyCandidates, historyLoopEnabled, historyPerMinute, listPageDone, nextHistoryThread } from "../../server/of-sessions/sync/history.ts";
import { captureChatListPage } from "../../server/of-sessions/sync/history-scroll.ts";
import { openWorkPage } from "../../server/of-sessions/sessions/work-page.ts";
import { type VaultFile } from "../../server/of-sessions/sync/vault-listen.ts";
import { readChatVaultView as readVaultPage, vaultReadAccessError, type VaultPageResult, type VaultReadDeps, type VaultReadPurpose } from "../../server/of-sessions/sync/vault-read.ts";
import { fetchSignedOnlineFans } from "../../server/of-sessions/sync/online-fans.ts";
import { fetchOlderChatPage, sessionForApi, signedHeaders } from "../../server/of-sessions/sync/of-chat-api.ts";
import { OPEN_THREAD_ALERT_MAX_AGE_MS, openThreadMaxPages, openThreadPriority, openThreadRefreshEnabled, refreshOpenThread, validOpenThreadKey } from "../../server/of-sessions/sync/open-thread-refresh.ts";
import { deliverPpvPost, ppvDryRun, SEND_POST_TIMEOUT_MS } from "../../server/of-sessions/send/ppv-api.ts";
import { readSessionMediaBytes as readUnsentMediaBytes } from "../../server/of-sessions/sync/media-bytes.ts";
import { keepUnsentThumbs } from "../../server/of-sessions/sync/unsend-media.ts";
import { chatMessageExists, hasUnsendAttempt, markChatMessageUnsent, normalizeMessageActionRequest, patchChatMessageFlags, readReportReasons, writeMessageAction, type MessageActionRequest, type MessageActionResult } from "../../server/of-sessions/sync/message-actions.ts";
import { fetchNotificationList } from "../../server/of-sessions/sync/of-notifications-api.ts";
import { applyDirectoryAvatars, avatarsFromUserMap, directoryAvatarReport, hashFanId, noticeIdsMissingAvatar, noticeTabFresh, ofListType, usersListPath, type NotificationTab } from "@/lib/notifications";
import { accountApiBusy, accountApiUrgentWaiting, awaitAccountGap, REQUEST_GAP_MS, withAccountApi, withAccountApiChat, withAccountApiChatBulk, withAccountApiSend, withAccountApiUi } from "../../server/of-sessions/sync/api-list-pace.ts";
import { timedServerFn } from "../../server/of-sessions/sync/server-fn-log.ts";
import { chatViewMemo, isChatWrite, invalidateChatViews } from "../../server/of-sessions/sync/chat-view-cache.ts";
import { createShortMemo } from "../../server/of-sessions/sync/short-memo.ts";
import { errorLogText, logMark } from "../../server/of-sessions/live/log-safe.ts";
import { accountBudget, IDLE_REFRESH_TICK_MS_DEFAULT, remainingDailyPages, runIdleRefreshTick } from "../../server/of-sessions/sync/idle-refresh.ts";
import { idleListGet, idleRefreshEnv, refreshIdleSpend, refreshIdleVault } from "../../server/of-sessions/sync/idle-refresh-run.ts";
import { claimFirstSync, releaseFirstSync, shouldKickCreatorRead } from "./first-sync.ts";
import { createPhaseTimer, type PhaseTimer } from "../../server/of-sessions/sync/phase-timer.ts";
import { bindSignedViews, listOnlineFansView, loadMoreChatsSignedView, markChatOpenedView, readVisibleFanSpendView, searchChatsView } from "../../server/of-sessions/sync/signed-views.ts";

export { listOnlineFansView, markChatOpenedView, readVisibleFanSpendView, searchChatsView };
export { timedServerFn };
import { loadSignRules, startSignRulesWarmer } from "../../server/of-sessions/sync/of-sign.ts";
import { prepareVaultSend } from "../../server/of-sessions/sync/vault-store.ts";
import { canSeeOnlineFans, cancelOnlineBroadcast, deliverTextReplyPost, emptyOnlineBroadcast, onlineBroadcastGate, refuseOnlineBroadcast, sendOnlineBroadcast, type OnlineBroadcastResult } from "../../server/of-sessions/send/online-broadcast.ts";
import { claimOnlineOutbound, finishOnlineOutbound, noteStaleOnlineSends, resolveStaleOnlineSend } from "../../server/of-sessions/send/online-claim.ts";
import { fetchOfLists, normalizeFanListsRequest, writeFanList } from "../../server/of-sessions/sync/fan-lists-api.ts";
import { chatPageUrl } from "../../server/of-sessions/sync/chats.ts";
import { sendPace } from "../../server/of-sessions/send/gate.ts";
import { chatSendGate, publicSendReason, sendFlagEnabled, type SendAccount } from "../../server/of-sessions/send/gate.ts";
import { loadMediaReleaseForms, RELEASE_FORMS_GET_TIMEOUT_MS, type ReleaseFormsLoad } from "../../server/of-sessions/send/release-forms.ts";
import { consentAcceptedFor, consentAutoEnabled, rememberConsentRequired } from "../../server/of-sessions/sync/consent-facts.ts";
import type { SendChatHooks } from "../../server/of-sessions/send/chat-message.ts";
import { composeChat } from "../../server/of-sessions/send/compose.ts";
import { liveViewGate } from "../../server/of-sessions/live/desk.ts";
import { isPlaceholderHandle } from "./creator-handle.ts";
import { issueLiveTicket } from "../../server/of-sessions/live/tickets.ts";
import { liveViewSectionAccess, parseDeskPage } from "../../server/of-sessions/live/sections.ts";
import { listFanProfiles, saveFanProfile } from "../../server/of-sessions/sync/fan-profile.ts";
import { listFanFlags, saveFanFlag, type FanFlagPatch } from "../../server/of-sessions/sync/fan-flags.ts";
import { listFanNotes, saveFanNote } from "../../server/of-sessions/sync/fan-note.ts";
import { intervalMinFromEnv, startSyncLoop, type ScheduleAccount } from "../../server/of-sessions/sync/schedule.ts";
import { startCutLoop } from "../../server/of-sessions/sync/cut-loop.ts";
import { cutHoursFromEnv, lastCut, nextCut, onlineSnapshotMinFromEnv } from "@/lib/dashboard-cuts";
import { lastFinishedCut, loadInsightData, noteCut, saveSnapshot } from "../../server/of-sessions/metrics/insights-store.ts";
import { buildInsightsView, insightSince, normalizeInsightRequest, type DashboardInsightsView, type InsightRequest } from "../../server/of-sessions/metrics/insights-view.ts";
import { accountOnAllowlist, allowTokens } from "../../server/of-sessions/send/gate.ts";
import { onlineCountUsable, recordOnlineWhales } from "../../server/of-sessions/sync/signed-views.ts";
import { notificationSyncState, saveNotificationRead } from "../../server/of-sessions/sync/notification-store.ts";
import {
  listCreatorReads,
  listSyncMeta,
  readChatIntervalMin,
  readSyncIntervalMin,
  saveCreatorRead,
  writeChatIntervalMin,
  writeSyncIntervalMin,
} from "../../server/of-sessions/sync/store.ts";

export { sendChatMessageView, rejectedChatSend } from "../../server/of-sessions/send/chat-message.ts";

const globalRef = globalThis as typeof globalThis & {
  __ofSessionManager__?: Promise<SessionManager>;
  __ofBrowserSupervisor__?: BrowserSupervisor;
  __ofShutdownAttached__?: boolean;
  __ofSyncLoop__?: { stop: () => void };
  __ofChatLoop__?: { stop: () => void };
  __ofNotificationLoop__?: boolean;
  __ofApiList__?: boolean;
  __ofIdleRefresh__?: boolean;
};

export function ensureSyncScheduler(): void {
  if (process.execArgv.includes("--test")) return;
  if (process.env.FANLINK_SYNC_ENABLED === "false" && !supervisorEnabled()) return;
  void getOfSessionManager();
}

/**
 * Gestor de sesiones de OnlyFans del proceso. Con FANLINK_BROWSER_SUPERVISOR
 * (defecto en el contenedor) reabre los perfiles persistentes después de las
 * migraciones. Sin esa variable (el Mac) no lanza Chrome al arrancar.
 * El alta interrumpida se marca como cerrada para no dejar el indicador en "entrando".
 */
export function getOfSessionManager(): Promise<SessionManager> {
  globalRef.__ofSessionManager__ ??= createManager().catch((error: unknown) => {
    globalRef.__ofSessionManager__ = undefined;
    throw error;
  });
  return globalRef.__ofSessionManager__;
}

async function createManager(): Promise<SessionManager> {
  const config = loadCrmSessionConfig();
  // Antes de sync, sonda y peticiones internas: el UA real de Chrome (identidad nativa).
  await bootNativeIdentity(config.dataDir).catch(() => "pendiente" as const);
  const sql = await getSql();
  const file = new AccountStore(path.join(config.dataDir, "accounts.json"));
  const db = new DbAccountStore(sql);
  let sessions: SessionManager | null = null;
  const runtime = await createSessionRuntime({
    config,
    site: onlyFansSite,
    store: createMirroringStore(file, db),
    browserFactory: createPlaywrightFactory(),
    onSessionStored: (accountId) => {
      if (sessions) void kickFirstSync(sessions, accountId);
      const supervisor = globalRef.__ofBrowserSupervisor__;
      if (supervisor) void supervisor.resume(accountId);
    },
  });
  sessions = runtime.sessions;
  await runtime.sessions.recoverInterruptedLogins();
  await withPausedFlag(await sessions.listAccounts());
  logProxyCountryNotice("arranque", null, null);
  const supervisor = bootBrowserSupervisor(runtime.sessions);
  attachFanlinkShutdown(runtime.sessions, supervisor);
  bootSyncLoop(runtime.sessions);
  bootChatLoop(runtime.sessions);
  bootApiListLoop(runtime.sessions);
  bootHistoryLoop(runtime.sessions);
  bootNotificationLoop(runtime.sessions);
  bootIdleRefreshLoop(runtime.sessions);
  return runtime.sessions;
}

function bootBrowserSupervisor(sessions: SessionManager): BrowserSupervisor | null {
  if (!supervisorEnabled()) {
    console.info("[fanlink:navegador] supervisor=apagado");
    return null;
  }
  if (process.execArgv.includes("--test")) return null;
  const supervisor = new BrowserSupervisor({
    listAccounts: async () => withPausedFlag(await sessions.listAccounts()),
    hasProxy: (accountId) => sessions.hasAccountProxy(accountId),
    markProxyMissing: (accountId) => sessions.markProxyMissing(accountId),
    clearProxyMissing: (accountId) => sessions.clearProxyMissing(accountId),
    markStopped: (accountId) => sessions.markSupervisorStopped(accountId),
    clearStopped: (accountId) => sessions.clearSupervisorStopped(accountId),
    leaseAlwaysOn: (accountId) => sessions.leaseAlwaysOn(accountId),
    markLoginRequired: async (accountId) => {
      await sessions.markLoginRequired(accountId);
    },
    confirmLoginRequired: (accountId) => sessions.confirmLoginRequired(accountId),
    reviveIfApiAccepts: (accountId) => sessions.reviveIfApiAccepts(accountId),
    keepAlive: async (accountId, context) => {
      // El ping va dentro de Chrome, que ya usa el proxy de la cuenta. Solo se registra la salida.
      await sessions.noteBrowserRoute(accountId, "supervisor");
      return signedKeepAliveFromContext(context);
    },
    showHome: async (_accountId, context) => {
      // Navegar la pestaña visible solo si se pide: con sesiones migradas, la web
      // en el Chrome del servidor daba 401 y la cuenta acababa marcada caída.
      const navigate = process.env.FANLINK_SUPERVISOR_OPEN_HOME === "true";
      const shown = await showSiteHome(context, onlyFansSite.probeUrl, { navigate });
      return `${shown.result} cerradas=${shown.closed}${shown.status != null ? ` status=${shown.status}` : ""}${shown.detail ? ` detalle=${shown.detail}` : ""}`;
    },
    isLoginUrl: (url) => onlyFansSite.isLoginUrl(url),
    isChallengeUrl: (url) => onlyFansSite.isInconclusiveUrl?.(url) ?? url.includes("/challenge"),
    log: (message) => console.info(message),
  });
  sessions.setYieldHandler((accountId) => supervisor.yield(accountId));
  globalRef.__ofBrowserSupervisor__ = supervisor;
  void supervisor.start();
  console.info("[fanlink:navegador] supervisor=encendido");
  return supervisor;
}

function attachFanlinkShutdown(sessions: SessionManager, supervisor: BrowserSupervisor | null): void {
  if (globalRef.__ofShutdownAttached__) return;
  globalRef.__ofShutdownAttached__ = true;
  attachProcessShutdown({
    stopSupervisor: supervisor ? () => supervisor.stop() : undefined,
    closeSessions: () => sessions.close(),
  });
}

async function kickFirstSync(sessions: SessionManager, accountId: string): Promise<void> {
  if (process.env.FANLINK_SYNC_ENABLED === "false") return;
  if (!claimFirstSync(accountId)) return;
  try {
  const account = (await sessions.listAccounts()).find((item) => item.id === accountId);
  const creatorId = account?.creatorId ?? "-";
  if (!account?.creatorId) {
    console.info(`[fanlink:sync] creator=${creatorId} estado=sin-cuenta`);
    return;
  }
  const creator = account.creatorId;
  const now = Date.now();
  const sql = await getSql();
  const flagged = (await withPausedFlag([account]))[0];
  const paused = Boolean(flagged?.paused) || accountPause(accountId, now) != null;
  const prior = await listCreatorReads(sql, [creator]);
  const intervalMin = await readSyncIntervalMin(sql, intervalMinFromEnv(process.env.FANLINK_SYNC_INTERVAL_MIN));
  if (!shouldKickCreatorRead({
    paused,
    lastAttemptAt: prior[0]?.lastAttemptAt ?? null,
    now,
    intervalMs: intervalMin * 60_000,
  })) {
    console.info(`[fanlink:sync] creator=${creator} estado=${paused ? "pausa" : "reciente"}`);
    return;
  }
  console.info(`[fanlink:sync] creator=${creator} estado=primera-lectura`);
  // Sin withAccountApi alrededor: readCreatorChats ya encola su lectura firmada en la cuenta (readThroughPace, de fondo).
  // Si la encolara quien la llama, la de dentro esperaría a la de fuera para siempre.
  {
    const onWait = (ms: number) => console.info(`[fanlink:sync] creator=${creator} estado=espera-turno ms=${ms}`);
    try {
      const epoch = sessions.sessionGeneration(accountId);
      const read = await readWhenFree(() => sessions.readsBusy(accountId), () => sessions.readCreatorChats(accountId), { onWait });
      if (read.loginRequired) await sessions.markLoginRequired(accountId, { readEpoch: epoch });
      if (!read.alreadyRunning) {
        const events = await saveChatRead(await getSql(), creator, read);
        await deliverFanAlerts(await getSql(), events);
      }
      const blocked = blockKind(0, read.reason ?? "");
      if (blocked) noteAccountBlock(accountId, blocked);
      console.info(`[fanlink:sync] creator=${creator} estado=${read.reason ? "error" : "ok"}`);
    } catch (error) {
      const text = errorLogText(error);
      console.info(`[fanlink:sync] creator=${creator} estado=error motivo=${text}`);
    }
    try {
      const epoch = sessions.sessionGeneration(accountId);
      const read = await readWhenFree(() => sessions.readsBusy(accountId), () => sessions.readCreatorData(accountId, true, txCursorOf(prior[0])), { onWait });
      if (read.alreadyRunning) {
        logCreatorRead(creator, read);
        return;
      }
      if (read.loginRequired) await sessions.markLoginRequired(accountId, { readEpoch: epoch });
      const blockedRead = blockKind(0, read.reason ?? "");
      if (blockedRead) noteAccountBlock(accountId, blockedRead);
      const firstSql = await getSql();
      await saveCreatorRead(firstSql, creator, read);
      await saveReadSnapshots(firstSql, creator, read);
      await syncAssignments(firstSql, creator);
      // Tras un login la primera lectura también pide los ingresos firmados (Jose seguía en «sin datos (ingresos)» hasta el corte).
      if (!blockedRead && !read.loginRequired) await syncEarningsSignedQuietly(sessions, firstSql, accountId, creator, read);
      await refreshListsQuietly(firstSql, creator);
      await logCreatorReadFromStore(firstSql, creator, read);
    } catch (error) {
      const text = errorLogText(error);
      logCreatorRead(creator, { reason: text, fans: [], earnings: [], transactions: [] });
      console.info(`[fanlink:sync] creator=${creator} estado=error motivo=${text}`);
    }
  }
  } finally {
    releaseFirstSync(accountId);
  }
}

function bootSyncLoop(sessions: SessionManager): void {
  if (process.env.FANLINK_SYNC_ENABLED === "false") return;
  if (process.execArgv.includes("--test")) return;
  if (globalRef.__ofSyncLoop__) return;
  const cutHours = cutHoursFromEnv(process.env.FANLINK_DASHBOARD_CUTS);
  if (cutHours) {
    globalRef.__ofSyncLoop__ = bootDashboardCuts(sessions, cutHours);
    return;
  }
  globalRef.__ofSyncLoop__ = startSyncLoop({
    intervalMin: async () => readSyncIntervalMin(await getSql(), intervalMinFromEnv(process.env.FANLINK_SYNC_INTERVAL_MIN)),
    inProgressIds: () => new Set(sessions.readingIds()),
    accounts: () => scheduleAccounts(sessions),
    sync: async (accountId) => {
      const account = (await sessions.listAccounts()).find((item) => item.id === accountId);
      const creatorId = account?.creatorId ?? accountId;
      const prior = account?.creatorId ? await listCreatorReads(await getSql(), [account.creatorId]) : [];
      const read = await sessions.readCreatorData(accountId, true, txCursorOf(prior[0]));
      if (read.alreadyRunning) {
        logCreatorRead(creatorId, read);
        return;
      }
      if (read.loginRequired) await sessions.markLoginRequired(accountId);
      const blocked = blockKind(0, read.reason ?? "");
      if (blocked) noteAccountBlock(accountId, blocked);
      if (!account?.creatorId) {
        logCreatorRead(creatorId, read);
        return;
      }
      const sql = await getSql();
      await saveCreatorRead(sql, account.creatorId, read);
      await saveReadSnapshots(sql, account.creatorId, read);
      await syncAssignments(sql, account.creatorId);
      if (!blocked && !read.loginRequired) await syncEarningsSignedQuietly(sessions, sql, accountId, account.creatorId, read);
      await logCreatorReadFromStore(sql, account.creatorId, read);
    },
  });
}

/** Allowlist de lecturas del dashboard. Sin `FANLINK_READ_ALLOW_ACCOUNTS`, la misma del envío. Vacía: no se lee nada. */
function readAllowlist(): string | undefined {
  const own = process.env.FANLINK_READ_ALLOW_ACCOUNTS;
  return own && own.trim() ? own : process.env.FANLINK_SEND_ALLOW_ACCOUNTS;
}

/**
 * Dashboard por cortes (00:00, 08:00 y 16:00 Europe/Madrid, `FANLINK_DASHBOARD_CUTS`): en cada corte se lee
 * una cuenta de la allowlist cada vez (estadísticas, fans y fans online), con margen entre cuentas y
 * respetando la pausa por 429. Entre cortes no se pide nada salvo que `FANLINK_ONLINE_SNAPSHOT_MIN` lo active.
 */
/**
 * Lee por completo las listas reales de OnlyFans (activos, caducados, Renew On, Renew Off y Following). Solo GET.
 * Cada página pasa por la cola de la cuenta por separado, así un chat o un envío se cuela entre página y página.
 * Se apaga con FANLINK_OF_LISTS_SYNC=false. Si falla, no tumba la lectura.
 */
async function syncOfListsQuietly(sessions: SessionManager, sql: Awaited<ReturnType<typeof getSql>>, accountId: string, creatorId: string): Promise<void> {
  if (process.env.FANLINK_OF_LISTS_SYNC === "false") return;
  if (ofListsRunning(creatorId)) return;
  try {
    const state = await sessions.readStorageState(accountId);
    const deps = {
      fetch: sessions.netFetch(accountId, "api2-lectura"),
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      minGapMs: REQUEST_GAP_MS,
      accountId,
    };
    const inner = signedGet(state, deps);
    await syncOfUserLists(sql, creatorId, (path) => withAccountApi(accountId, () => inner(path), "background"), new Date(), (line) => console.info(line));
  } catch (error) {
    const text = errorLogText(error);
    console.info(`[fanlink:listas-of] creator=${creatorId} estado=error motivo=${text}`);
    // Antes fallaba en silencio: ahora el motivo queda guardado y lo ve la dueña en Funciones → Listas.
    await noteOfListsFailure(sql, creatorId, `No se pudo leer: ${text}`).catch(() => undefined);
  }
}

/**
 * Ingresos por la API firmada cuando la lectura pasiva no los capturó (un GET, por la cola de la cuenta, sin reintentos).
 * Solo escribe con un 200 reconocible; con 401/403/429/5xx, tiempo agotado o forma desconocida no toca lo guardado.
 * Se apaga con FANLINK_EARNINGS_SIGNED=false. No depende de FANLINK_OF_STATS_PAGES. Si falla, no tumba la lectura.
 * Ruta y query: sin probar contra OnlyFans (ver earnings-signed.ts).
 */
async function syncEarningsSignedQuietly(
  sessions: SessionManager,
  sql: Awaited<ReturnType<typeof getSql>>,
  accountId: string,
  creatorId: string,
  read: { earnings: readonly unknown[]; loginRequired?: boolean; alreadyRunning?: boolean },
): Promise<void> {
  if (!shouldReadSignedEarnings(read)) return;
  try {
    if (accountPause(accountId)) return;
    const deleted = await listDeletedCreators((text: string, params?: unknown[]) => sql.query(text, params));
    if (deleted.some((row) => row.creatorId === creatorId)) return;
    const account = (await sessions.listAccounts()).find((item) => item.id === accountId);
    if (!account || account.creatorId !== creatorId) return;
    const state = await sessions.readStorageState(accountId);
    const rawFetch = sessions.netFetch(accountId, "api2-lectura");
    const deps = {
      fetch: ((input: Parameters<typeof rawFetch>[0], init?: Parameters<typeof rawFetch>[1]) =>
        rawFetch(input, { ...init, signal: AbortSignal.timeout(EARNINGS_GET_TIMEOUT_MS) })) as typeof rawFetch,
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      minGapMs: REQUEST_GAP_MS,
      accountId,
    };
    const inner = signedGet(state, deps);
    const raw = await readSignedEarnings({
      get: (path) => withAccountApi(accountId, () => inner(path), "background"),
      now: new Date(),
      days: earningsDaysFromEnv(process.env.FANLINK_EARNINGS_DAYS),
    });
    // Vacío con ventas en la ventana → changed, no se escribe. La cuenta pudo borrarse mientras esperaba: saveSignedEarnings lo vuelve a comprobar.
    const result = await resolveSignedEarnings(sql, creatorId, raw);
    const saved = result.outcome === "ok" || result.outcome === "empty" ? await saveSignedEarnings(sql, creatorId, result) : null;
    console.info(signedEarningsLogLine(creatorId, result, saved));
    const warning = signedEarningsWarning(creatorId, result);
    if (warning) console.warn(warning);
    if (result.rateLimited) noteAccountBlock(accountId, "429");
  } catch (error) {
    console.info(`[fanlink:ingresos-firmados] creator=${creatorId} estado=error motivo=${errorLogText(error)}`);
  }
}

/**
 * Lee las listas de OnlyFans de la creadora en segundo plano y recalcula sus listas de fans al terminar.
 * Lo lanza «Actualizar» de Funciones → Listas (solo la dueña). Si ya hay una lectura en marcha no lanza otra.
 */
export async function kickOfListsRead(creatorId: string): Promise<{ started: boolean; reason: string | null }> {
  if (process.env.FANLINK_OF_LISTS_SYNC === "false") return { started: false, reason: "La lectura de listas está apagada (FANLINK_OF_LISTS_SYNC=false)." };
  if (ofListsRunning(creatorId)) return { started: false, reason: null };
  const sql = await getSql();
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) {
    await noteOfListsFailure(sql, creatorId, "No hay sesión de OnlyFans guardada para esta creadora.");
    return { started: false, reason: "No hay sesión de OnlyFans guardada para esta creadora." };
  }
  const flagged = (await withPausedFlag([account]))[0];
  if (flagged?.paused) {
    await noteOfListsFailure(sql, creatorId, "La creadora está desactivada.");
    return { started: false, reason: "La creadora está desactivada." };
  }
  if (accountPause(account.id)) {
    await noteOfListsFailure(sql, creatorId, "La cuenta está en pausa por OnlyFans (429); se reintenta en el próximo corte.");
    return { started: false, reason: "La cuenta está en pausa por OnlyFans." };
  }
  void (async () => {
    await syncOfListsQuietly(sessions, sql, account.id, creatorId);
    await refreshListsQuietly(sql, creatorId);
  })();
  return { started: true, reason: null };
}

/** Tras cada lectura buena (los cortes de 00:00, 08:00 y 16:00 y la sincronización manual) se recalculan las listas de fans. Si falla, no tumba la lectura. */
async function refreshListsQuietly(sql: Awaited<ReturnType<typeof getSql>>, creatorId: string): Promise<void> {
  try {
    await refreshFanLists(sql, creatorId);
  } catch (error) {
    const text = errorLogText(error);
    console.info(`[fanlink:listas] creator=${creatorId} estado=error motivo=${text}`);
  }
}

function bootDashboardCuts(sessions: SessionManager, hours: number[]): { stop: () => void } {
  const onlineMin = onlineSnapshotMinFromEnv(process.env.FANLINK_ONLINE_SNAPSHOT_MIN);
  const lastOnline = new Map<string, string>();
  const allow = readAllowlist();
  console.info(`[fanlink:corte] cortes=${hours.join(",")} online_min=${onlineMin} allowlist=${allowTokens(allow).length > 0 ? "sí" : "vacía (no se lee nada)"}`);
  const readOnline = async (accountId: string, creatorId: string) => {
    const read = await sessions.readOnlineFans(accountId);
    lastOnline.set(accountId, new Date().toISOString());
    if (onlineCountUsable(read)) {
      await saveSnapshot(await getSql(), { creatorId, metric: "online", takenAt: new Date(), value: read.fans.length });
    }
    await recordOnlineWhales(await getSql(), creatorId, read);
    console.info(`[fanlink:corte] online cuenta=${creatorId} fans=${read.fans.length} motivo=${read.reason ?? "ok"}`);
  };
  return startCutLoop({
    hours,
    onlineMin,
    accounts: async () => {
      const [base, accounts] = await Promise.all([scheduleAccounts(sessions), sessions.listAccounts()]);
      return base.map((row) => {
        const account = accounts.find((item) => item.id === row.accountId);
        return {
          ...row,
          allowed: account ? accountOnAllowlist(allow, { creatorId: account.creatorId, accountId: account.id, handle: account.identityHandle, userId: account.identityUserId, label: account.label }) : false,
          paused: accountPause(row.accountId) != null || row.paused === true,
          lastOnlineAt: lastOnline.get(row.accountId) ?? null,
        };
      });
    },
    firstCut: async () => (await lastFinishedCut(await getSql())) == null,
    cutStarted: async (cutAt) => noteCut(await getSql(), cutAt, false, 0),
    cutFinished: async (cutAt, read) => noteCut(await getSql(), cutAt, true, read),
    sync: async (row) => {
      try {
        const prior = await listCreatorReads(await getSql(), [row.creatorId]);
        const read = await sessions.readCreatorData(row.accountId, true, txCursorOf(prior[0]));
        if (read.alreadyRunning) {
          logCreatorRead(row.creatorId, read);
          return;
        }
        if (read.loginRequired) await sessions.markLoginRequired(row.accountId);
        const blocked = blockKind(0, read.reason ?? "");
        if (blocked) noteAccountBlock(row.accountId, blocked);
        const sql = await getSql();
        await saveCreatorRead(sql, row.creatorId, read);
        await saveReadSnapshots(sql, row.creatorId, read);
        await syncAssignments(sql, row.creatorId);
        if (!blocked && !read.loginRequired) await syncEarningsSignedQuietly(sessions, sql, row.accountId, row.creatorId, read);
        if (!blocked && !read.loginRequired) await syncOfListsQuietly(sessions, sql, row.accountId, row.creatorId);
        await refreshListsQuietly(sql, row.creatorId);
        // El log va después de confirmFansFromLists: si las listas confirman los fans, no debe quedar «sin datos (fans)».
        await logCreatorReadFromStore(sql, row.creatorId, read);
        if (blocked || read.loginRequired) return;
        await readOnline(row.accountId, row.creatorId).catch(() => undefined);
      } catch (error) {
        const text = errorLogText(error);
        logCreatorRead(row.creatorId, { reason: text, fans: [], earnings: [], transactions: [] });
        throw error;
      }
    },
    online: async (row) => readOnline(row.accountId, row.creatorId),
  });
}

const threadRef = { key: "chat" };
const userRef = { id: null as string | null };
let watchLoop: Promise<void> | null = null;

export function kickInboxWatch(): void {
  if (watchLoop || process.execArgv.includes("--test")) return;
  watchLoop = runInboxWatch({
    stopped: () => false,
    target: () => {
      const picked = pickAccountWatch(activeThreadWatches());
      if (!picked) return null;
      const accountId = accountForCreator(picked.creatorId);
      if (!accountId) return null;
      userRef.id = creatorUsers.get(picked.creatorId) ?? null;
      return {
        accountId,
        creatorId: picked.creatorId,
        threads: picked.threads,
        watchers: picked.watchers,
        chatsUrl: onlyFansSite.chatsUrl ?? "https://onlyfans.com/my/chats",
        siteId: onlyFansSite.id,
      };
    },
    open: async (accountId) => {
      const sessions = await getOfSessionManager();
      return new Promise((resolve, reject) => {
        let finish: () => void = () => undefined;
        const closed = new Promise<void>((done) => {
          finish = done;
        });
        void sessions.holdWatch(accountId, async (context) => {
          const session = await openWatchContext(context, () => threadRef.key, () => userRef.id);
          resolve({
            goto: (url) => session.goto(url),
            listen: (handlers) => session.listen(handlers),
            close: async () => {
              await session.close();
              finish();
            },
          });
          await closed;
        }).then((ran) => {
          if (!ran) reject(new Error("perfil ocupado"));
        }).catch(reject);
      });
    },
    save: async (creatorId, messages) => {
      await saveChatRead(await getSql(), creatorId, { threads: [], messages, reason: null, jsonPaths: [] });
      console.info(`[fanlink:chat] mensajes creator=${creatorId} nuevos=${messages.length}`);
    },
    saveThreads: async (creatorId, threads) => {
      await saveChatRead(await getSql(), creatorId, { threads, messages: [], reason: null, jsonPaths: [] });
      console.info(`[fanlink:chat] lista creator=${creatorId} hilos=${threads.length}`);
    },
    saveUsers: async (creatorId, users) => {
      await saveFanCards(await getSql(), creatorId, users);
    },
    onNavigate: (threadKey) => {
      threadRef.key = threadKey ?? "";
    },
    onBlock: (accountId, reason) => {
      const delay = noteAccountBlock(accountId, reason);
      console.info(`[fanlink:chat] escucha pausada cuenta=${accountId} motivo=${reason} espera=${delay}`);
      return delay;
    },
    pullList: async (accountId, openThreadKeys) => {
      const sessions = await getOfSessionManager();
      const account = (await sessions.listAccounts()).find((item) => item.id === accountId);
      if (!account || !shouldReadApiList(account, false)) return false;
      const pause = accountPause(accountId);
      if (pause) return { ok: false, waitMs: Math.max(200, pause.until - Date.now()) };
      const read = await sessions.readPacedChats(accountId, "all", openThreadKeys, "chat");
      if (read.reason?.includes("espera el ritmo")) return true;
      return finishApiRead(account, read);
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }).finally(() => {
    watchLoop = null;
  });
}

function accountForCreator(creatorId: string): string | null {
  const cached = creatorAccounts.get(creatorId);
  return cached ?? null;
}

const creatorAccounts = new Map<string, string>();
const notificationPace = new Map<string, NotificationPace>();
const creatorUsers = new Map<string, string | null>();

export async function rememberCreatorAccounts(): Promise<void> {
  const accounts = await (await getOfSessionManager()).listAccounts();
  creatorAccounts.clear();
  creatorUsers.clear();
  for (const account of accounts) {
    if (account.creatorId) {
      creatorAccounts.set(account.creatorId, account.id);
      creatorUsers.set(account.creatorId, account.identityUserId);
    }
  }
}


function bootIdleRefreshLoop(sessions: SessionManager): void {
  if (!idleRefreshEnv().enabled) return;
  if (process.execArgv.includes("--test")) return;
  if (globalRef.__ofIdleRefresh__) return;
  globalRef.__ofIdleRefresh__ = true;
  const startedAt = Date.now();
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  void (async () => {
    await sleep(30_000);
    while (true) {
      try {
        const cfg = idleRefreshEnv();
        if (!cfg.enabled) {
          await sleep(IDLE_REFRESH_TICK_MS_DEFAULT);
          continue;
        }
        for (const account of await sessions.listAccounts()) {
          if (!account.creatorId || account.identityState === "mismatch" || signedReadsBlocked(account)) continue;
          const accountId = account.id;
          const creatorId = account.creatorId;
          await runIdleRefreshTick({
            accountId,
            now: Date.now(),
            startedAt,
            enabled: cfg.enabled,
            idleMs: cfg.idleMs,
            dailyLimit: cfg.dailyLimit,
            gapMs: cfg.gapMs,
            jitterMs: cfg.jitterMs,
            urgentWaiting: () => accountApiUrgentWaiting(accountId),
            busy: () => accountApiBusy(accountId),
            paused: () => accountPause(accountId) != null,
            refresh: {
              spend: () => idleRefreshSpend(sessions, accountId, creatorId, cfg.dailyLimit, sleep),
              lists: () => idleRefreshLists(sessions, accountId, creatorId, cfg, sleep),
              vault: () => idleRefreshVaultPage(sessions, accountId, creatorId, cfg.dailyLimit, sleep),
              history: () => idleRefreshHistory(sessions, account, sleep),
            },
            sleep,
            log: (line) => console.info(`${line} cuenta=${logMark(accountId)}`),
          });
        }
      } catch (error) {
        const text = errorLogText(error);
        console.info(`[fanlink:reposo] estado=error motivo=${text}`);
      }
      await sleep(IDLE_REFRESH_TICK_MS_DEFAULT);
    }
  })();
}

/** Lo que hace el reposo cuando OnlyFans corta: la misma pausa y el mismo 401 que el resto de lecturas. */
function idleBlockHandlers(sessions: SessionManager, accountId: string): { onRateLimit: (reason: "429" | "400") => void; onSessionRejected: () => Promise<void>; paused: () => boolean } {
  const epoch = sessions.sessionGeneration(accountId);
  return {
    paused: () => accountPause(accountId) != null,
    onRateLimit: (reason) => { noteAccountBlock(accountId, reason); },
    onSessionRejected: () => sessions.noteApiSessionRejected(accountId, epoch),
  };
}

async function idleRefreshSpend(sessions: SessionManager, accountId: string, creatorId: string, dailyLimit: number, sleep: (ms: number) => Promise<void>): Promise<number> {
  const state = await sessions.readStorageState(accountId);
  const get = signedGet(state, { fetch: sessions.netFetch(accountId, "api2-lectura"), now: () => Date.now(), sleep, minGapMs: REQUEST_GAP_MS, accountId });
  return refreshIdleSpend({
    ...idleBlockHandlers(sessions, accountId),
    accountId,
    creatorId,
    sql: await getSql(),
    now: Date.now(),
    cap: Math.min(10, dailyLimit),
    request: async (path) => {
      const page = await withAccountApi(accountId, () => {
        // Si la pausa llega mientras esta petición espera la cola, no sale el GET.
        if (accountPause(accountId) != null) return Promise.resolve({ ok: false, status: 0, body: null, reason: "pausa", stop: true });
        return get(path);
      }, "background");
      return {
        ok: page.ok,
        status: page.status ?? 0,
        body: page.body,
        retryAfterMs: page.status === 429 ? 15_000 : 0,
        sessionRejected: page.status === 401,
      };
    },
  });
}

async function idleRefreshLists(sessions: SessionManager, accountId: string, creatorId: string, cfg: ReturnType<typeof idleRefreshEnv>, sleep: (ms: number) => Promise<void>): Promise<number> {
  const sql = await getSql();
  const state = await sessions.readStorageState(accountId);
  const inner = signedGet(state, { fetch: sessions.netFetch(accountId, "api2-lectura"), now: () => Date.now(), sleep, minGapMs: REQUEST_GAP_MS, accountId });
  const pages = { count: 0 };
  const cap = remainingCap(accountId, cfg.dailyLimit);
  const get = idleListGet({
    ...idleBlockHandlers(sessions, accountId),
    accountId,
    get: inner,
    urgentWaiting: () => accountApiUrgentWaiting(accountId),
    cap,
    pages,
  });
  await syncOfUserLists(sql, creatorId, get, new Date(), (line) => console.info(line));
  return pages.count;
}

async function idleRefreshVaultPage(sessions: SessionManager, accountId: string, creatorId: string, dailyLimit: number, sleep: (ms: number) => Promise<void>): Promise<number> {
  return refreshIdleVault({
    ...idleBlockHandlers(sessions, accountId),
    creatorId,
    accountId,
    state: await sessions.readStorageState(accountId),
    fetch: sessions.netFetch(accountId, "api2-lectura"),
    sql: await getSql(),
    now: () => Date.now(),
    sleep,
    cap: Math.min(3, dailyLimit),
  });
}

async function idleRefreshHistory(sessions: SessionManager, account: Account, sleep: (ms: number) => Promise<void>): Promise<number> {
  if (!account.creatorId) return 0;
  // El histórico se enciende con FANLINK_HISTORY_ENABLED; apagado, el reposo tampoco lo recorre. Y no con la cuenta en pausa.
  if (!historyLoopEnabled(process.env.FANLINK_HISTORY_ENABLED) || accountPause(account.id)) return 0;
  const open = await listOpenHistory(await getSql(), account.creatorId);
  const next = open.find((item) => !item.done);
  if (!next) return 0;
  if (accountApiUrgentWaiting(account.id) || accountApiBusy(account.id)) return 0;
  const got = await pullOlder(sessions, account.id, account.creatorId, next.threadKey, account.identityUserId, { yieldIfBusy: true, priority: "background" });
  if (got.status === "saved" || got.status === "done" || got.status === "empty") return 1;
  return 0;
}

function remainingCap(accountId: string, dailyLimit: number): number {
  return Math.max(1, remainingDailyPages(accountBudget(accountId), Date.now(), dailyLimit));
}


function bootHistoryLoop(sessions: SessionManager): void {
  if (!historyLoopEnabled(process.env.FANLINK_HISTORY_ENABLED)) return;
  if (process.execArgv.includes("--test")) return;
  const recent: number[] = [];
  const skipUntil = new Map<string, number>();
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  void (async () => {
    await sleep(20_000);
    while (true) {
      try {
        const accounts = await sessions.listAccounts();
        let stepped = false;
        for (const account of accounts) {
          if (!account.creatorId || account.identityState === "mismatch" || signedReadsBlocked(account)) continue;
          if (accountApiBusy(account.id)) continue;
          const open = await listOpenHistory(await getSql(), account.creatorId);
          const waiting = historyCandidates(open).filter((item) => (skipUntil.get(`${account.creatorId}:${item.threadKey}`) ?? 0) <= Date.now());
          const next = nextHistoryThread(waiting);
          if (!next) continue;
          const pace = sendPace(recent, Date.now(), historyPerMinute(process.env.FANLINK_HISTORY_PER_MINUTE));
          if (pace.waitMs > 0) await sleep(Math.min(pace.waitMs, 60_000));
          const got = await pullOlder(sessions, account.id, account.creatorId, next.threadKey, account.identityUserId, { yieldIfBusy: true, priority: "background" });
          if (got.status === "empty") skipUntil.set(`${account.creatorId}:${next.threadKey}`, Date.now() + 10 * 60_000);
          if (got.status === "wait") skipUntil.set(`${account.creatorId}:${next.threadKey}`, Date.now() + got.retryAfterMs);
          recent.push(Date.now());
          stepped = true;
          await sleep(2_000 + Math.floor(Math.random() * 3_000));
        }
        if (!stepped) await sleep(30_000);
      } catch (error) {
        console.info(`[fanlink:chat] historico ${errorLogText(error, 120)}`);
        await sleep(15_000);
      }
    }
  })();
}

async function pullOlder(sessions: SessionManager, accountId: string, creatorId: string, threadKey: string, accountUserId: string | null, options?: { yieldIfBusy?: boolean; priority?: "ui" | "background" }): Promise<{ status: "saved" | "empty" | "busy" | "done" | "wait"; hasMore: boolean; retryAfterMs: number }> {
  const sql = await getSql();
  await ensureHistoryThread(sql, creatorId, threadKey);
  await noteHistoryCursor(sql, creatorId);
  const open = await listOpenHistory(sql, creatorId);
  const known = open.find((item) => item.threadKey === threadKey) ?? null;
  if (known?.done) return { status: "done", hasMore: false, retryAfterMs: 0 };
  if (!known) {
    const stored = await listThreadHistory(sql, creatorId, threadKey);
    if (stored.done) return { status: "done", hasMore: false, retryAfterMs: 0 };
  }
  if (options?.yieldIfBusy && accountApiBusy(accountId)) return { status: "busy", hasMore: true, retryAfterMs: 0 };
  const cursor = known && known.stored > 0 ? known.cursor : null;
  let state;
  // Generación de la sesión ANTES de leer: un 401 de una lectura vieja no tumba un login nuevo (como en el resto de lecturas).
  const epoch = sessions.sessionGeneration(accountId);
  try {
    state = await sessions.readStorageState(accountId);
  } catch {
    return { status: "busy", hasMore: true, retryAfterMs: 0 };
  }
  const page = await withAccountApi(accountId, () => fetchOlderChatPage(state, {
    fetch: sessions.netFetch(accountId, "api2-lectura"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    minGapMs: REQUEST_GAP_MS,
    accountId,
  }, {
    threadKey,
    fanKey: null,
    accountUserId: accountUserId ?? "",
    oldestMessageId: cursor,
  }), options?.priority ?? "chat");
  if (page.retryAfterMs > 0) {
    noteAccountBlock(accountId, "429");
    return { status: "wait", hasMore: true, retryAfterMs: page.retryAfterMs };
  }
  if (page.status === 401) await sessions.noteApiSessionRejected(accountId, epoch);
  if (page.status != null && page.status !== 200) return { status: "empty", hasMore: true, retryAfterMs: 0 };
  const step = historyAdvance({ previousCursor: cursor, incoming: page.messages, hasMore: page.hasMore });
  if (page.messages.length > 0) {
    await saveChatRead(sql, creatorId, { threads: [], messages: page.messages, reason: null, jsonPaths: [], alerts: false });
  }
  await markHistory(sql, creatorId, threadKey, step.cursor, step.done);
  return { status: step.done ? "done" : "saved", hasMore: !step.done, retryAfterMs: 0 };
}

async function finishApiRead(account: Account, read: CollectedChats): Promise<boolean | { ok: false; waitMs: number }> {
  const step = apiListStep(account, {
    threadCount: read.threads.length,
    messageCount: read.messages.length,
    reason: read.reason,
    sessionRejected: read.sessionRejected === true,
    signatureRejected: read.signatureRejected === true,
    retryAfterMs: read.retryAfterMs ?? 0,
  });
  if (step.save && account.creatorId) await saveChatRead(await getSql(), account.creatorId, read);
  if (step.backoff) {
    const existing = accountPause(account.id);
    const delay = existing ? Math.max(200, existing.until - Date.now()) : noteAccountBlock(account.id, read.signatureRejected ? "400" : "429");
    console.info(`${step.line} espera=${delay}`);
    return { ok: false, waitMs: delay };
  }
  console.info(step.line);
  return step.save;
}

function bootApiListLoop(sessions: SessionManager): void {
  if (process.env.FANLINK_SYNC_ENABLED === "false") return;
  if (process.execArgv.includes("--test")) return;
  if (globalRef.__ofApiList__) return;
  globalRef.__ofApiList__ = true;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const skipNoted = new Set<string>();
  void (async () => {
    await sleep(5_000);
    while (true) {
      try {
        const listed = await sessions.listAccounts();
        const ready = await applyDerivedConnections(sessions, listed);
        await passApiListAccounts(sessions, ready, skipNoted, async (account, read) => {
          await finishApiRead(account, read);
        });
      } catch (error) {
        const text = errorLogText(error, 120);
        console.info(`[fanlink:chat] api lista creator=- account=-: ${text}`);
      }
      await sleep(15_000);
    }
  })();
}

function bootChatLoop(sessions: SessionManager): void {
  if (process.env.FANLINK_SYNC_ENABLED === "false") return;
  if (process.execArgv.includes("--test")) return;
  if (globalRef.__ofChatLoop__) return;
  // La regla de firma se renueva sola antes de caducar: ningún envío paga la descarga.
  startSignRulesWarmer(fetch);
  globalRef.__ofChatLoop__ = startSyncLoop({
    intervalMin: async () => chatIntervalMinutes(
      await readChatIntervalMin(await getSql(), chatIntervalMinFromEnv(process.env.FANLINK_CHAT_SYNC_MIN)),
      inboxIsOpen(),
    ),
    inProgressIds: () => new Set(sessions.readingIds()),
    accounts: () => chatScheduleAccounts(sessions),
    marginMinMs: 8_000,
    marginMaxMs: 25_000,
    sync: async (accountId) => {
      const read = await sessions.readCreatorChats(accountId);
      if (read.alreadyRunning) return;
      if (read.loginRequired) await sessions.markLoginRequired(accountId);
      const blockedChat = blockKind(0, read.reason ?? "");
      if (blockedChat) noteAccountBlock(accountId, blockedChat);
      const account = (await sessions.listAccounts()).find((item) => item.id === accountId);
      if (!account?.creatorId) return;
      const sql = await getSql();
      const events = await saveChatRead(sql, account.creatorId, read);
      await deliverFanAlerts(sql, events);
    },
  });
}

function bootNotificationLoop(sessions: SessionManager): void {
  if (process.env.FANLINK_SYNC_ENABLED === "false") return;
  if (process.execArgv.includes("--test")) return;
  if (globalRef.__ofNotificationLoop__) return;
  globalRef.__ofNotificationLoop__ = true;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const skipNoted = new Set<string>();
  void (async () => {
    await sleep(5_000);
    while (true) {
      try {
        await passNotificationAccounts({
          accounts: await withPausedFlag(await sessions.listAccounts()),
          noted: skipNoted,
          pace: notificationPace,
          now: () => Date.now(),
          read: (account) => sessions.readNotificationsDirect(account.id),
          finish: async (account, read) => {
            if (!account.creatorId) return;
            await saveNotificationRead(await getSql(), account.creatorId, read);
          },
          onBlock: (accountId, reason) => noteAccountBlock(accountId, reason),
        });
      } catch {
        console.info("[fanlink:notif] creator=- ruta=lista n=0 motivo=no se pudo leer status=");
      }
      await sleep(15_000);
    }
  })();
}

async function withPausedFlag<T extends { id?: string; creatorId?: string | null }>(accounts: T[]): Promise<Array<T & { paused: boolean }>> {
  const sql = await getSql();
  const paused = await readPausedCreatorIds((text: string, params?: unknown[]) => sql.query(text, params));
  setPausedCreators(paused, accounts.map((account) => ({
    id: typeof account.id === "string" ? account.id : "",
    creatorId: account.creatorId,
  })).filter((account) => account.id));
  return accounts.map((account) => ({
    ...account,
    paused: Boolean(account.creatorId && paused.has(account.creatorId)),
  }));
}

async function assertCreatorNotPaused(creatorId: string): Promise<void> {
  const sql = await getSql();
  const paused = await readPausedCreatorIds((text: string, params?: unknown[]) => sql.query(text, params));
  if (paused.has(creatorId) || isPausedCreator(creatorId)) throw new CreatorPausedError();
}

function clipBillingToDeletedAt<T extends { occurredAt?: string; day?: string; at?: string; takenAt?: string; capturedAt?: string; soldAt?: string }>(
  rows: T[],
  deletedAt: string | undefined,
): T[] {
  if (!deletedAt) return rows;
  const end = Date.parse(deletedAt);
  if (!Number.isFinite(end)) return rows;
  return rows.filter((row) => {
    const raw = row.occurredAt ?? row.at ?? row.takenAt ?? row.capturedAt ?? row.soldAt ?? (row.day ? `${row.day}T23:59:59.999` : null);
    if (!raw) return true;
    const at = Date.parse(raw);
    return !Number.isFinite(at) || at <= end;
  });
}

async function archivedBillingCreators(
  access: { role: "owner" | "member"; creatorIds: string[]; perms?: readonly string[] },
  sql: Awaited<ReturnType<typeof getSql>>,
): Promise<Array<{ creatorId: string; name: string; deletedAt: string }>> {
  const rows = await listDeletedCreators((text: string, params?: unknown[]) => sql.query(text, params));
  return archivedBillingInScope(access, rows);
}

function clipReadsToDeletedAt<T extends { creatorId: string; earnings?: Array<{ day: string }>; transactions?: Array<{ occurredAt: string }> }>(
  reads: T[],
  until: Map<string, string>,
): T[] {
  return reads.map((read) => {
    const deletedAt = until.get(read.creatorId);
    if (!deletedAt) return read;
    return {
      ...read,
      earnings: read.earnings ? clipBillingToDeletedAt(read.earnings, deletedAt) : read.earnings,
      transactions: read.transactions ? clipBillingToDeletedAt(read.transactions, deletedAt) : read.transactions,
    };
  });
}


async function chatScheduleAccounts(sessions: SessionManager): Promise<ScheduleAccount[]> {
  const [accounts, meta] = await Promise.all([sessions.listAccounts().then(withPausedFlag), listChatMeta(await getSql())]);
  const byCreator = new Map(meta.map((row) => [row.creatorId, row]));
  const intervalMs = (await readChatIntervalMin(await getSql(), chatIntervalMinFromEnv(process.env.FANLINK_CHAT_SYNC_MIN))) * 60_000;
  return accounts.flatMap((account) => {
    if (!account.creatorId) return [];
    const state = byCreator.get(account.creatorId);
    const pause = accountPause(account.id);
    return [
      {
        accountId: account.id,
        creatorId: account.creatorId,
        status: account.status,
        identityState: account.identityState,
        hasStorageState: account.hasStorageState,
        sessionRejected: account.sessionRejected,
        connection: account.connection,
        paused: account.paused,
        consecutiveFailures: state?.consecutiveFailures ?? 0,
        lastAttemptAt: pause ? new Date(pause.until - intervalMs).toISOString() : state?.lastAttemptAt ?? null,
      },
    ];
  });
}

async function scheduleAccounts(sessions: SessionManager): Promise<ScheduleAccount[]> {
  const [accounts, meta] = await Promise.all([sessions.listAccounts().then(withPausedFlag), listSyncMeta(await getSql())]);
  const byCreator = new Map(meta.map((row) => [row.creatorId, row]));
  const intervalMs = (await readSyncIntervalMin(await getSql(), intervalMinFromEnv(process.env.FANLINK_SYNC_INTERVAL_MIN))) * 60_000;
  return accounts.flatMap((account) => {
    if (!account.creatorId) return [];
    const state = byCreator.get(account.creatorId);
    const pause = accountPause(account.id);
    return [
      {
        accountId: account.id,
        creatorId: account.creatorId,
        status: account.status,
        identityState: account.identityState,
        hasStorageState: account.hasStorageState,
        sessionRejected: account.sessionRejected,
        connection: account.connection,
        paused: account.paused,
        consecutiveFailures: state?.consecutiveFailures ?? 0,
        lastAttemptAt: pause ? new Date(pause.until - intervalMs).toISOString() : state?.lastAttemptAt ?? null,
      },
    ];
  });
}

async function creatorHandle(creatorId: string): Promise<string> {
  const sql = await getSql();
  const rows = await sql<{ state: { creators?: Array<{ id: string; handle?: string }> } | string }>`
    select state from workspace_state where id = 1
  `;
  const raw = rows[0]?.state;
  if (!raw) return "";
  const state = typeof raw === "string" ? (JSON.parse(raw) as { creators?: Array<{ id: string; handle?: string }> }) : raw;
  const creator = state.creators?.find((item) => item.id === creatorId);
  // El «@nueva» de relleno no es un username de OnlyFans: comparar contra él daría un «mismatch» falso.
  return typeof creator?.handle === "string" && !isPlaceholderHandle(creator.handle) ? creator.handle : "";
}

/** Quien es y qué puede ver, recordado unos segundos: cada llamada del servidor repetía 4-6 consultas. 0 lo apaga. */
function accessMemoMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.FANLINK_ACCESS_MEMO_MS?.trim();
  const value = raw ? Number(raw) : NaN;
  if (Number.isFinite(value) && value >= 0) return Math.min(10_000, Math.floor(value));
  return process.execArgv.includes("--test") ? 0 : 3_000;
}
const accessMemo = createShortMemo<Awaited<ReturnType<typeof ensureStaff>>>({ ttlMs: accessMemoMs(), maxEntries: 200 });
const STAFF_WRITE = /^\s*(insert\s+into|update|delete\s+from)\s+(staff_profile|creator_grant)\b/i;
// Cualquier escritura de este proceso en la bandeja o en los permisos deja viejo lo recordado.
// El `update staff_profile set last_seen_at` de ensureStaff no cambia permisos: no cuenta.
setQueryObserver((text) => {
  if (isChatWrite(text)) invalidateChatViews();
  if (STAFF_WRITE.test(text) && !/set\s+last_seen_at\s*=/i.test(text)) accessMemo.invalidate();
});

async function accessFor(userId: string) {
  const sql = await getSql();
  const devMode = !authConfigured && userId === DEV_USER_ID;
  return accessMemo.get(`${userId}:${devMode ? "dev" : ""}`, () => ensureStaff(sql, userId, devMode));
}

bindSignedViews({ accessFor, sessions: getOfSessionManager, sql: getSql });

function assertCreatorOperator(userIdAccess: Awaited<ReturnType<typeof accessFor>>, creatorId: string): void {
  if (!canOperateCreator(userIdAccess, creatorId, "equipo")) {
    throw new WorkspaceAccessError("No tienes acceso para operar la sesión de esa creadora.");
  }
}

export async function listCreatorSessionViews(userId: string): Promise<CreatorSessionView[]> {
  const access = await accessFor(userId);
  const sessions = await getOfSessionManager();
  const accounts = await sessions.listAccounts();
  const config = loadCrmSessionConfig();
  const views = accounts.flatMap((account) => {
    const view = toView(account);
    if (!view) return [];
    if (access.role !== "owner" && !access.creatorIds.includes(view.creatorId)) return [];
    return [view];
  });
  return Promise.all(views.map(async (view) => {
    const avatarUrl = await readCreatorAvatar(config.dataDir, view.accountId, Date.now());
    if (access.role !== "owner" || !config.sessionKey) return { ...view, avatarUrl };
    const stored = await readAccountProxy(path.join(config.dataDir, "proxies", `${view.accountId}.bin`), config.sessionKey);
    return { ...view, avatarUrl, proxyLabel: proxyLabel(stored) };
  }));
}

async function creatorName(creatorId: string): Promise<string> {
  const sql = await getSql();
  const rows = await sql<{ state: { creators?: Array<{ id: string; name?: string; nick?: string }> } | string }>`
    select state from workspace_state where id = 1
  `;
  const raw = rows[0]?.state;
  if (!raw) return "";
  const state = typeof raw === "string" ? (JSON.parse(raw) as { creators?: Array<{ id: string; name?: string; nick?: string }> }) : raw;
  const creator = state.creators?.find((item) => item.id === creatorId);
  const name = typeof creator?.name === "string" ? creator.name : typeof creator?.nick === "string" ? creator.nick : "";
  return name.trim();
}

function sessionLabel(label: string | undefined, fromWorkspace: string): string {
  const value = (label ?? "").trim() || fromWorkspace || "Creadora";
  return value.slice(0, 80);
}

export async function setCreatorProxy(userId: string, creatorId: string, input: unknown, label?: string): Promise<CreatorSessionView> {
  const access = await accessFor(userId);
  if (access.role !== "owner") throw new WorkspaceAccessError("Solo la dueña guarda el proxy.");
  const id = parseCreatorId(creatorId);
  const sessions = await getOfSessionManager();
  const account = await sessions.ensureAccount(sessionLabel(label, await creatorName(id)), id);
  const config = loadCrmSessionConfig();
  if (!config.sessionKey) throw new Error("Falta FANLINK_SESSION_KEY.");
  const stored = await saveAccountProxyExclusive({
    dataDir: config.dataDir,
    key: config.sessionKey,
    accountId: account.id,
    proxy: input,
  });
  if (stored) logProxyCountryNotice("asignado", stored, account.id);
  const view = toView(account);
  if (!view) throw new Error("La sesión no está ligada a una creadora");
  return { ...view, proxyLabel: proxyLabel(stored) };
}


export async function ensureCreatorOfSession(userId: string, creatorId: string, label?: string): Promise<CreatorSessionView> {
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) throw new WorkspaceAccessError("Solo la dueña o un admin pueden conectar OnlyFans.");
  const id = parseCreatorId(creatorId);
  const sessions = await getOfSessionManager();
  const account = await sessions.ensureAccount(sessionLabel(label, await creatorName(id)), id);
  const view = toView(account);
  if (!view) throw new Error("La sesión no está ligada a una creadora");
  const config = loadCrmSessionConfig();
  const stored = config.sessionKey
    ? await readAccountProxy(path.join(config.dataDir, "proxies", `${account.id}.bin`), config.sessionKey)
    : null;
  return { ...view, proxyLabel: proxyLabel(stored) };
}

export async function assignCreatorDedicatedProxy(userId: string, creatorId: string, label?: string): Promise<CreatorSessionView> {
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) throw new WorkspaceAccessError("Solo la dueña o un admin pueden conectar OnlyFans.");
  const id = parseCreatorId(creatorId);
  const sessions = await getOfSessionManager();
  const account = await sessions.ensureAccount(sessionLabel(label, await creatorName(id)), id);
  const config = loadCrmSessionConfig();
  if (!config.sessionKey) throw new Error("Falta FANLINK_SESSION_KEY.");
  const { proxy, created } = await assignFreeProxy({
    dataDir: config.dataDir,
    key: config.sessionKey,
    accountId: account.id,
  });
  if (created) logProxyCountryNotice("asignado", proxy, account.id);
  const view = toView(account);
  if (!view) throw new Error("La sesión no está ligada a una creadora");
  return { ...view, proxyLabel: proxyLabel(proxy) };
}

export async function connectCreator(userId: string, input: unknown): Promise<CreatorSessionView> {
  assertNoCredentials(input);
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) throw new WorkspaceAccessError("Solo la dueña o un admin pueden conectar OnlyFans.");
  const creatorId = parseCreatorId(
    input && typeof input === "object" && "creatorId" in input ? (input as { creatorId: unknown }).creatorId : undefined,
  );
  assertCreatorOperator(access, creatorId);
  await assertCreatorNotPaused(creatorId);
  const sessions = await getOfSessionManager();
  const account = await beginCreatorLogin(sessions, input);
  const view = toView(account);
  if (!view) throw new Error("La sesión no está ligada a una creadora");
  return view;
}

export async function inspectCreatorSession(userId: string, creatorId: string): Promise<CreatorSessionView> {
  assertCreatorOperator(await accessFor(userId), parseCreatorId(creatorId));
  const sessions = await getOfSessionManager();
  const accounts = await sessions.listAccounts();
  const account = accounts.find((item) => item.creatorId === creatorId);
  if (!account) throw new Error("No hay sesión guardada para comprobar.");
  const view = toView(await sessions.inspectConnection(account.id, await creatorHandle(creatorId)));
  if (!view) throw new Error("La sesión no está ligada a una creadora");
  return view;
}

export async function listCreatorReadViews(
  userId: string,
  requested: "dashboard" | "chat" | undefined = "dashboard",
): Promise<CreatorReadList> {
  const access = await accessFor(userId);
  const sessions = await getOfSessionManager();
  const accounts = await sessions.listAccounts();
  const creatorIds = creatorIdsForReads(access, accounts, requested);
  const sql = await getSql();
  const rows = await listCreatorReads(sql, creatorIds);
  const running = new Set((await getOfSessionManager()).readingIds());
  return {
    role: access.role,
    intervalMin: await readSyncIntervalMin(sql, intervalMinFromEnv(process.env.FANLINK_SYNC_INTERVAL_MIN)),
    chatIntervalMin: await readChatIntervalMin(sql, chatIntervalMinFromEnv(process.env.FANLINK_CHAT_SYNC_MIN)),
    runningCreatorIds: visibleRunning(accounts, new Set(creatorIds), running),
    creators: rows.map((row) => presentRead(canSeeAgencyEarnings(access), row, readFlagsOf(accounts, row.creatorId))),
  };
}

/** Fichas de los hilos pedidos. Sin lista, no carga todos los fans. */
export async function listChatFanCardViews(
  userId: string,
  threads?: ReadonlyArray<{ creatorId: string; fanKey: string }>,
): Promise<{ fans: ChatFanCard[] }> {
  assertChatFanCardThreadLimit(threads?.length ?? 0);
  const wanted = (threads ?? []).filter((thread) => thread.creatorId && thread.fanKey);
  if (wanted.length === 0) return { fans: [] };
  const access = await accessFor(userId);
  const accounts = await (await getOfSessionManager()).listAccounts();
  const allIds = accounts.flatMap((account) => (account.creatorId ? [account.creatorId] : []));
  const allowed = creatorIdsForChats(access, allIds);
  const creatorIds = allowed.filter((id) => wanted.some((thread) => thread.creatorId === id));
  if (creatorIds.length === 0) return { fans: [] };
  const rows = await listCreatorReads(await getSql(), creatorIds);
  return { fans: chatFanCardsFrom(rows, creatorIds, wanted) };
}

export async function setSyncIntervalView(
  userId: string,
  minutes: number,
  chatMinutes?: number,
): Promise<{ intervalMin: number; chatIntervalMin: number }> {
  const access = await accessFor(userId);
  if (access.role !== "owner") {
    throw new WorkspaceAccessError("Solo la dueña cambia cada cuánto se sincroniza.");
  }
  const sql = await getSql();
  const intervalMin = await writeSyncIntervalMin(sql, minutes);
  const chatIntervalMin =
    chatMinutes == null
      ? await readChatIntervalMin(sql, chatIntervalMinFromEnv(process.env.FANLINK_CHAT_SYNC_MIN))
      : await writeChatIntervalMin(sql, chatMinutes);
  return { intervalMin, chatIntervalMin };
}

/** Solo los contadores de no leídos (columna de creadoras y menú): sin hilos completos ni mensajes. */
export async function listChatCounterViews(userId: string): Promise<{ threads: Array<{ creatorId: string; unread: number }>; ofChatUnread: Array<{ creatorId: string; count: number }> }> {
  const access = await accessFor(userId);
  const sessions = await getOfSessionManager();
  const accounts = await sessions.listAccounts();
  const creatorIds = creatorIdsForChats(
    access,
    accounts.flatMap((account) => (account.creatorId ? [account.creatorId] : [])),
  );
  const sql = await getSql();
  const [threads, ofChatUnread] = await Promise.all([
    listChatCounters(sql, creatorIds),
    ofChatUnreadFor(sql, creatorIds),
  ]);
  return { threads, ofChatUnread };
}

export async function listCreatorChatViews(userId: string, open: { creatorId: string; threadKey: string } | null = null): Promise<CreatorChatList> {
  const access = await accessFor(userId);
  // Lo mismo para quien ve lo mismo (mismas cuentas y mismo hilo abierto): una sola carga a la vez y unos segundos de reuso.
  const scope = JSON.stringify([access.role, [...access.perms].sort(), [...access.creatorIds].sort(), open?.creatorId ?? "", open?.threadKey ?? ""]);
  return chatViewMemo.get(scope, () => buildCreatorChatViews(access, open)) as Promise<CreatorChatList>;
}

async function buildCreatorChatViews(access: Awaited<ReturnType<typeof accessFor>>, open: { creatorId: string; threadKey: string } | null): Promise<CreatorChatList> {
  const sessions = await getOfSessionManager();
  const accounts = await applyDerivedConnections(sessions, await sessions.listAccounts());
  const creatorIds = creatorIdsForChats(
    access,
    accounts.flatMap((account) => (account.creatorId ? [account.creatorId] : [])),
  );
  const sql = await getSql();
  // Resumen acotado: el historial va por readThreadHistory y el hilo abierto por `open`.
  const stored = await listChats(sql, creatorIds, { messages: "digest", open });
  const running = new Set(sessions.readingIds());
  const [pending, profiles, flags, ofChatUnread, notes] = await Promise.all([
    pendingWithMatches(sql, creatorIds),
    listFanProfiles(sql, creatorIds),
    listFanFlags(sql, creatorIds),
    ofChatUnreadFor(sql, creatorIds),
    listFanNotes(sql, creatorIds),
  ]);
  return {
    runningCreatorIds: visibleRunning(accounts, null, running),
    threads: stored.threads.map((thread) => ({
      creatorId: thread.creatorId,
      threadKey: thread.threadKey,
      fanKey: thread.fanKey,
      fanHandle: thread.fanHandle,
      fanName: thread.fanName,
      lastMessageAt: thread.lastMessageAt,
      excerpt: thread.excerpt,
      unread: thread.unread,
      lastFromFan: thread.lastFromFan,
      spentCents: thread.spentCents,
      subscribesCents: thread.subscribesCents,
      tipsCents: thread.tipsCents,
      postsCents: thread.postsCents,
      messagesCents: thread.messagesCents,
      avatarUrl: thread.avatarUrl,
      online: thread.online,
      lastSeenAt: thread.lastSeenAt ?? null,
      subPriceCents: thread.subPriceCents,
      subExpiresAt: thread.subExpiresAt,
      subStartedAt: thread.subStartedAt ?? null,
      subMonths: thread.subMonths ?? null,
      renewAuto: thread.renewAuto,
      lists: thread.lists ?? null,
    })),
    messages: stored.messages.map((message) => ({
      creatorId: message.creatorId,
      threadKey: message.threadKey,
      messageKey: message.messageKey,
      fanKey: message.fanKey,
      fromFan: message.fromFan,
      body: message.body,
      sentAt: message.sentAt,
      priceCents: message.priceCents,
      purchased: message.purchased,
      authorId: message.authorId,
      authorName: message.authorName,
      seen: message.seen,
      automatic: message.automatic,
      mediaCount: message.mediaCount ?? null,
      mediaSeconds: message.mediaSeconds ?? null,
      mediaPreview: message.mediaPreview ?? null,
      media: message.media ?? null,
      liked: message.liked ?? null,
      pinned: message.pinned ?? null,
      bookmarked: message.bookmarked ?? null,
      unsended: message.unsended === true,
      unsendedByName: message.unsendedByName ?? null,
      unsendedAt: message.unsendedAt ?? null,
      replyBody: message.replyBody ?? null,
      eventKind: message.eventKind ?? null,
      eventCents: message.eventCents ?? null,
    })),
    meta: stored.meta.map((item) => ({
      creatorId: item.creatorId,
      syncedAt: item.syncedAt,
      status: item.status,
      reason: publicSyncReason(item.reason),
    })),
    pending: pending,
    profiles,
    flags,
    ofChatUnread,
    notes,
    accounts: accounts.flatMap((account) => account.creatorId && creatorIds.includes(account.creatorId) ? [{
      creatorId: account.creatorId,
      sessionRejected: account.sessionRejected,
      connection: account.connection,
      hasStorageState: account.hasStorageState,
      loginInProgress: account.loginInProgress,
      status: account.status,
    }] : []),
    sessionNotices: accountSessionNotices(
      accounts.flatMap((account) => account.creatorId ? [account] : []),
      creatorIds,
    ),
  };
}

async function pendingWithMatches(sql: Awaited<ReturnType<typeof getSql>>, creatorIds: string[]) {
  const pending = await listPendingOutbounds(sql, creatorIds);
  const matched = await listRecentMatches(sql, creatorIds);
  return [
    ...pending.map((item) => ({ ...item, matchedMessageKey: null as string | null })),
    ...matched.map((item) => ({
      id: item.id,
      creatorId: item.creatorId,
      threadKey: item.threadKey,
      body: "",
      scheduledAt: null,
      authorName: null,
      authorId: null,
      priceCents: null,
      vault: [],
      status: "pending" as const,
      stale: false,
      errorReason: null,
      dedupeKey: null,
      matchedMessageKey: item.matchedMessageKey,
      createdAt: null,
      claimedAt: null,
    })),
  ];
}

async function applyDerivedConnections(sessions: SessionManager, accounts: readonly Account[]): Promise<Account[]> {
  let ok = new Set<string>();
  try {
    const meta = await listChatMeta(await getSql());
    ok = new Set(meta.filter((row) => row.status === "ok").map((row) => row.creatorId));
  } catch {
    return [...accounts];
  }
  const next: Account[] = [];
  for (const account of accounts) {
    if (account.creatorId && ok.has(account.creatorId) && deriveConnectedFromLastRead(account, true)) {
      next.push(await sessions.recordSignedRead(account.id, 200));
    } else {
      next.push(account);
    }
  }
  return next;
}

export async function syncCreatorChatView(userId: string, creatorId: string): Promise<void> {
  const access = await accessFor(userId);
  assertOwnerForce(access);
  const id = parseCreatorId(creatorId);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === id);
  if (!account) throw new Error("No hay sesión guardada para sincronizar.");
  await assertCreatorNotPaused(id);
  const read = await sessions.readCreatorChats(account.id, "ui");
  if (read.loginRequired) await sessions.markLoginRequired(account.id);
  if (!read.alreadyRunning) {
    const sql = await getSql();
    const events = await saveChatRead(sql, id, read);
    await deliverFanAlerts(sql, events);
  }
}

export async function syncCreatorReadView(userId: string, creatorId: string): Promise<CreatorReadView> {
  const access = await accessFor(userId);
  assertOwnerForce(access);
  const id = parseCreatorId(creatorId);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === id);
  if (!account) throw new Error("No hay sesión guardada para sincronizar.");
  await assertCreatorNotPaused(id);
  const sql = await getSql();
  const prior = await listCreatorReads(sql, [id]);
  const read = await sessions.readCreatorData(account.id, true, txCursorOf(prior[0]));
  if (read.loginRequired) await sessions.markLoginRequired(account.id);
  if (read.alreadyRunning) {
    logCreatorRead(id, read);
  } else {
    await saveCreatorRead(sql, id, read);
    await saveReadSnapshots(sql, id, read);
    await syncAssignments(sql, id);
    if (!read.loginRequired) await syncEarningsSignedQuietly(sessions, sql, account.id, id, read);
    await refreshListsQuietly(sql, id);
    // La lectura completa de listas puede tardar minutos (1,5 s por página): va en segundo plano y el panel enseña el progreso.
    // El log de resultado se escribe al terminar, con el estado final tras confirmFansFromLists.
    if (!read.loginRequired) {
      void syncOfListsQuietly(sessions, sql, account.id, id)
        .then(async () => {
          await refreshListsQuietly(sql, id);
          await logCreatorReadFromStore(sql, id, read);
        })
        .catch((error: unknown) => {
          console.info(`[fanlink:lectura] cuenta=${id} resultado=sin-estado motivo=${errorLogText(error)}`);
        });
    } else {
      await logCreatorReadFromStore(sql, id, read);
    }
  }
  const [stored] = await listCreatorReads(sql, [id]);
  if (!stored) {
    return {
      creatorId: id,
      earningsSyncedAt: null,
      fansSyncedAt: null,
      lastReason: publicSyncReason(read.reason),
      lastAttemptAt: null,
      consecutiveFailures: 0,
      lastStatus: read.alreadyRunning ? "idle" : "error",
      earnings: canSeeAgencyEarnings(access) ? [] : null,
      fans: [],
      transactions: canSeeAgencyEarnings(access) ? [] : null,
    };
  }
  return presentRead(canSeeAgencyEarnings(access), stored);
}

/** `owner`: la dueña o quien tenga el permiso de cifras de agencia (Admin, Supervisor). */
type ReadFlags = { paused: boolean; unavailable: boolean; waiting: boolean };

/** Pausa (cuenta, creadora o espera por límite) y sesión no disponible de la cuenta de una creadora. */
function readFlagsOf(
  accounts: Array<{ id: string; creatorId: string | null; status: string; connection: string }>,
  creatorId: string,
): ReadFlags {
  const account = accounts.find((item) => item.creatorId === creatorId);
  if (!account) return { paused: isPausedCreator(creatorId), unavailable: false, waiting: false };
  const manual = isPausedAccount(account.id) || isPausedCreator(creatorId);
  const waiting = listAccountPauses().some((pause) => pause.accountId === account.id);
  return {
    paused: manual || waiting,
    unavailable: account.connection === "login_required" || account.status === "expired",
    // La espera por límite sigue contando como fallo («Parcial»); la pausa manual no.
    waiting: waiting && !manual,
  };
}

function presentRead(owner: boolean, row: Awaited<ReturnType<typeof listCreatorReads>>[number], flags?: ReadFlags): CreatorReadView {
  return {
    creatorId: row.creatorId,
    earningsSyncedAt: owner ? row.earningsSyncedAt : null,
    fansSyncedAt: row.fansSyncedAt,
    lastReason: publicSyncReason(row.lastReason),
    chatSyncedAt: row.chatSyncedAt ?? null,
    chatStatus: row.chatStatus ?? "idle",
    chatReason: publicSyncReason(row.chatReason ?? null),
    lastAttemptAt: row.lastAttemptAt,
    consecutiveFailures: row.consecutiveFailures,
    lastStatus: row.lastStatus,
    ...(flags ? { paused: flags.paused, unavailable: flags.unavailable, waiting: flags.waiting } : {}),
    earnings: owner
      ? row.earnings.map((item) => ({
          day: item.day,
          kind: item.kind,
          amountCents: item.amountCents,
          currency: item.currency,
          syncedAt: item.syncedAt || null,
        }))
      : null,
    fans: row.fans.map((item) => ({
      fanKey: item.fanKey,
      ofUserId: item.ofUserId,
      handle: item.handle,
      displayName: item.displayName,
      subscribedAt: item.subscribedAt,
      status: item.status,
      spentCents: item.spentCents,
      renewAuto: item.renewAuto,
      expiresAt: item.expiresAt,
    })),
    transactions: owner
      ? row.transactions.map((item) => ({
          txKey: item.txKey,
          occurredAt: item.occurredAt,
          grossCents: item.grossCents,
          netCents: item.netCents,
          kind: item.kind,
          fanKey: item.fanKey,
          currency: item.currency,
        }))
      : null,
  };
}

function visibleRunning(
  accounts: Array<{ id: string; creatorId: string | null }>,
  allowed: Set<string> | null,
  running: Set<string>,
): string[] {
  return accounts.flatMap((account) => {
    if (!account.creatorId || !running.has(account.id)) return [];
    if (allowed && !allowed.has(account.creatorId)) return [];
    return [account.creatorId];
  });
}

export async function listDashboardView(userId: string): Promise<{
  role: "owner" | "member";
  dayGrossCents: number | null;
  monthGrossCents: number | null;
  dayGrossPartial: boolean;
  monthGrossPartial: boolean;
  activeFans: number | null;
  alerts: Array<{ kind: "session" | "sync" | "whale" | "drop" | "proxy"; text: string }>;
}> {
  const access = await accessFor(userId);
  const accounts = await (await getOfSessionManager()).listAccounts();
  const sql = await getSql();
  const archived = await archivedBillingCreators(access, sql);
  const ids = [...new Set([...creatorIdsForReads(access, accounts, "dashboard"), ...archived.map((row) => row.creatorId)])];
  const until = new Map(archived.map((row) => [row.creatorId, row.deletedAt]));
  const reads = clipReadsToDeletedAt(await listCreatorReads(sql, ids), until);
  return dashboardViewFor({
    access,
    accounts: accounts.map((account) => ({
      ...account,
      paused: isPausedAccount(account.id) || isPausedCreator(account.creatorId),
    })),
    reads,
    pauses: listAccountPauses(),
    now: new Date(),
    archivedCreatorIds: archived.map((row) => row.creatorId),
  });
}

/**
 * Atribución de ventas sobre todo el histórico, guardada en of_sale_attribution (se escribe una vez por venta).
 * La usan Equipo y el Dashboard.
 */
async function refreshAttributions(sql: Awaited<ReturnType<typeof getSql>>) {
  const sales = await sql.query<{ tx_key: string; creator_id: string; fan_key: string | null; kind: string; occurred_at: Date | string; gross_cents: number | string }>(
    "select tx_key, creator_id, fan_key, kind, occurred_at, gross_cents from of_transaction where kind in ('tip', 'subscription', 'renewal')",
  );
  const messages = await sql.query<{
    message_key: string;
    creator_id: string;
    thread_key: string;
    fan_key: string | null;
    sent_at: Date | string;
    from_fan: boolean | string;
    price_cents: number | string | null;
    purchased: boolean | string | null;
    author_id: string | null;
    author_name: string | null;
    mass_id: string | null;
  }>("select message_key, creator_id, thread_key, fan_key, sent_at, from_fan, price_cents, purchased, author_id, author_name, mass_id from of_chat_message");
  const names = await sql.query<{ user_id: string; display_name: string }>("select user_id, display_name from staff_profile");
  const nameOf = new Map(names.map((row) => [row.user_id, row.display_name]));
  const asIso = (value: Date | string) => (value instanceof Date ? value.toISOString() : String(value));
  const flag = (value: boolean | string | null) => value === true || value === "t" || value === "true";
  const allMessages = messages.map((row) => ({
    key: row.message_key,
    creatorId: row.creator_id,
    threadKey: row.thread_key,
    fanKey: row.fan_key,
    at: asIso(row.sent_at),
    fromFan: flag(row.from_fan),
    priceCents: row.price_cents == null ? null : Number(row.price_cents),
    purchased: row.purchased == null ? null : flag(row.purchased),
    authorId: row.author_id,
    authorName: row.author_name,
    massId: row.mass_id,
  }));
  // La atribución se calcula sobre todo el histórico y se guarda; después cada persona lee solo lo suyo.
  const allSales: TeamSale[] = [
    ...sales.map((row) => ({
      key: `tx:${row.creator_id}:${row.tx_key}`,
      creatorId: row.creator_id,
      fanKey: row.fan_key,
      at: asIso(row.occurred_at),
      grossCents: Number(row.gross_cents),
      kind: (row.kind === "tip" ? "tip" : row.kind === "renewal" ? "renewal" : "subscription") as "tip" | "renewal" | "subscription",
    })),
    ...allMessages
      .filter((row) => !row.fromFan && row.purchased === true && row.priceCents != null && row.priceCents > 0)
      .map((row) => ({
        key: `ppv:${row.creatorId}:${row.key}`,
        creatorId: row.creatorId,
        fanKey: row.fanKey,
        at: row.at,
        grossCents: row.priceCents ?? 0,
        kind: "ppv" as const,
        messageKey: row.key,
      })),
  ];
  // Ventas que solo constan en las notificaciones de compra (PPV, propinas, suscripciones): sin duplicar.
  const notices = await sql.query<{ notification_key: string; creator_id: string; fan_key: string | null; kind: string; amount_cents: number | string | null; occurred_at: Date | string | null }>(
    `select notification_key, creator_id, fan_key, kind, amount_cents, occurred_at from of_notification
      where amount_cents > 0 and occurred_at is not null and kind in ('ppv', 'tip', 'subscription', 'renewal')`,
  ).catch(() => []);
  allSales.push(...noticeSales(
    notices.flatMap((row) => row.occurred_at == null ? [] : [{
      key: row.notification_key,
      creatorId: row.creator_id,
      fanKey: row.fan_key,
      at: asIso(row.occurred_at),
      grossCents: Number(row.amount_cents),
      kind: row.kind as "ppv" | "tip" | "subscription" | "renewal",
    }]),
    allMessages,
    allSales,
  ));
  const launches = await readMassLaunches(sql);
  await persistAttributions(sql, attributeSales({ messages: allMessages, sales: allSales, launches }));
  return { allMessages, allSales, launches, nameOf };
}

let attributionRefreshedAt = 0;

/** Dashboard (CDF-20). Solo lee la base: las lecturas de OnlyFans salen en los cortes. */
/**
 * Dashboard de mensajes. Dueña, Admin y Supervisor (permiso «estadisticas») ven todos los mensajes directos
 * de sus creadoras; el chatter solo los que envió él y solo de las creadoras asignadas. Solo lee.
 */
export async function getMessageDashboardView(userId: string, input: Record<string, unknown> | null): Promise<MessageDashboardView> {
  const access = await accessFor(userId);
  if (!canSeeAgencyEarnings(access) && !hasPerm(access, "analitica")) throw new WorkspaceAccessError("No tienes acceso a los informes.");
  const now = new Date();
  const query = normalizeMessageQuery(input, now);
  const accounts = await (await getOfSessionManager()).listAccounts();
  const ids = creatorIdsForReads(access, accounts, "dashboard");
  const sql = await getSql();
  const stateRows = await sql.query<{ state: unknown }>("select state from workspace_state where id = 1");
  const raw = stateRows[0]?.state;
  const state = (typeof raw === "string" ? JSON.parse(raw) : raw) as { creators?: Array<{ id?: string; name?: string }> } | null;
  const known = new Map((state?.creators ?? []).flatMap((creator) => (creator.id ? [[creator.id, creator] as const] : [])));
  const config = loadCrmSessionConfig();
  const creators = await Promise.all(ids.map(async (id) => {
    const account = accounts.find((item) => item.creatorId === id);
    return {
      id,
      name: known.get(id)?.name?.trim() || account?.label || id,
      avatar: account ? await readCreatorAvatar(config.dataDir, account.id, Date.now()) : null,
    };
  }));
  return loadMessageDashboard(sql, { creators, selfId: userId, agency: canSeeAgencyEarnings(access) }, query, now);
}

/** Preferencias por usuario en `user_preference`: solo las suyas, sin datos de nadie más. */
export async function readCreatorReportPrefs(userId: string): Promise<ReportPrefs> {
  const sql = await getSql();
  const rows = await sql.query<{ value: unknown }>("select value from user_preference where user_id = $1 and pref_key = $2", [userId, REPORT_PREF_KEY]).catch(() => []);
  const raw = rows[0]?.value;
  return normalizeReportPrefs(typeof raw === "string" ? JSON.parse(raw) : raw);
}

export async function writeCreatorReportPrefs(userId: string, input: unknown): Promise<ReportPrefs> {
  const prefs = normalizeReportPrefs(input);
  const sql = await getSql();
  await sql.query(
    `insert into user_preference (user_id, pref_key, value, updated_at) values ($1, $2, $3::jsonb, now())
     on conflict (user_id, pref_key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    [userId, REPORT_PREF_KEY, JSON.stringify(prefs)],
  );
  return prefs;
}

export async function getDashboardInsightsView(userId: string, request: InsightRequest | null): Promise<DashboardInsightsView> {
  const access = await accessFor(userId);
  const now = new Date();
  const hours = cutHoursFromEnv(process.env.FANLINK_DASHBOARD_CUTS);
  const cutAt = hours ? lastCut(now, hours) : now;
  const query = normalizeInsightRequest(request, now);
  const accounts = await (await getOfSessionManager()).listAccounts();
  const sql = await getSql();
  const archived = await archivedBillingCreators(access, sql);
  const ids = [...new Set([...creatorIdsForReads(access, accounts, "dashboard"), ...archived.map((row) => row.creatorId)])];
  const until = new Map(archived.map((row) => [row.creatorId, row.deletedAt]));
  if (Date.now() - attributionRefreshedAt > 10 * 60_000) {
    attributionRefreshedAt = Date.now();
    await refreshAttributions(sql).catch((error: unknown) => console.info(`[fanlink:dashboard] atribución sin actualizar: ${errorLogText(error)}`));
  }
  const stateRows = await sql.query<{ state: unknown }>("select state from workspace_state where id = 1");
  const raw = stateRows[0]?.state;
  const state = (typeof raw === "string" ? JSON.parse(raw) : raw) as { creators?: Array<{ id?: string; name?: string; tag?: string }> } | null;
  const known = new Map((state?.creators ?? []).flatMap((creator) => (creator.id ? [[creator.id, creator] as const] : [])));
  const archivedNames = new Map(archived.map((row) => [row.creatorId, row]));
  const creators = ids.map((id) => {
    const record = known.get(id);
    const account = accounts.find((item) => item.creatorId === id);
    const archivedRow = archivedNames.get(id);
    return { id, name: record?.name?.trim() || archivedRow?.name?.trim() || account?.label || id, tag: record?.tag?.trim() || null };
  });
  const loaded = await loadInsightData(sql, creators, insightSince(query));
  const data = {
    ...loaded,
    transactions: loaded.transactions.filter((row) => {
      const end = until.get(row.creatorId);
      return !end || !Number.isFinite(Date.parse(row.at)) || Date.parse(row.at) <= Date.parse(end);
    }),
    earnings: loaded.earnings.filter((row) => {
      const end = until.get(row.creatorId);
      if (!end) return true;
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(end));
      return row.day <= day;
    }),
    snapshots: (loaded.snapshots ?? []).filter((row) => {
      const end = until.get(row.creatorId);
      return !end || !Number.isFinite(Date.parse(row.takenAt)) || Date.parse(row.takenAt) <= Date.parse(end);
    }),
    attributions: (loaded.attributions ?? []).filter((row) => {
      const end = until.get(row.creatorId);
      return !end || !Number.isFinite(Date.parse(row.at)) || Date.parse(row.at) <= Date.parse(end);
    }),
    statValues: (loaded.statValues ?? []).filter((row) => {
      const end = until.get(row.creatorId);
      if (!end) return true;
      const at = Date.parse(row.capturedAt || `${row.endDay}T23:59:59.999`);
      return !Number.isFinite(at) || at <= Date.parse(end);
    }),
  };
  const syncRows = ids.length === 0 ? [] : await sql.query<{ creator_id: string; earnings_synced_at: Date | string | null; fans_synced_at: Date | string | null; last_status: string | null }>(
    "select creator_id, earnings_synced_at, fans_synced_at, last_status from of_sync_state where creator_id = any($1::text[])",
    [ids],
  );
  // Mismas reglas que la agencia en Analítica: una cuenta que falla de verdad y no trae datos del rango deja la cifra «Parcial».
  // Las archivadas y las pausadas a mano no cuentan como fallo; la espera por límite sí.
  const archivedIds = new Set(archived.map((row) => row.creatorId));
  const failingCreatorIds = ids.filter((id) => {
    const flags = readFlagsOf(accounts, id);
    return readFailing({
      archived: archivedIds.has(id),
      paused: flags.paused,
      unavailable: flags.unavailable,
      waiting: flags.waiting,
      lastStatus: syncRows.find((row) => row.creator_id === id)?.last_status ?? null,
    });
  });
  const asIso = (value: Date | string | null) => (value == null ? null : new Date(value).toISOString());
  const lastReads = new Map(syncRows.map((row) => {
    const values = [asIso(row.earnings_synced_at), asIso(row.fans_synced_at)].filter((item): item is string => item != null).sort();
    return [row.creator_id, values.at(-1) ?? null] as const;
  }));
  const lastReadAt = [...lastReads.values()].filter((item): item is string => item != null).sort().at(-1) ?? null;
  const view = buildInsightsView({
    access,
    data: { ...data, failingCreatorIds },
    query,
    cutAt,
    now,
    lastReads,
    updated: {
      // Sin corte guardado no se finge uno: el panel avisa.
      cutAt: hours ? await lastFinishedCut(sql) : null,
      lastReadAt,
      nextCutAt: hours ? nextCut(now, hours).toISOString() : null,
      cutsEnabled: hours != null,
      hours: hours ?? [],
    },
  });
  // Alertas de sesión y lectura, al momento (no piden nada a OnlyFans).
  const storedReads = await listCreatorReads(sql, ids);
  const live = dashboardViewFor({
    access,
    accounts: accounts.map((account) => ({ ...account, paused: readFlagsOf(accounts, account.creatorId ?? "").paused })),
    reads: storedReads,
    pauses: listAccountPauses(),
    now,
    archivedCreatorIds: [...archivedIds],
  });
  const allow = readAllowlist();
  const sources = creators.map((creator) => {
    const read = storedReads.find((item) => item.creatorId === creator.id);
    const account = accounts.find((item) => item.creatorId === creator.id);
    const readAllowed = hours && account
      ? accountOnAllowlist(allow, { creatorId: account.creatorId, accountId: account.id, handle: account.identityHandle, userId: account.identityUserId, label: account.label })
      : null;
    return {
      creatorId: creator.id,
      name: creator.name,
      ...syncStatusOf({
        earningsSyncedAt: read?.earningsSyncedAt ?? null,
        fansSyncedAt: read?.fansSyncedAt ?? null,
        chatSyncedAt: read?.chatSyncedAt ?? null,
        chatStatus: read?.chatStatus ?? null,
        chatReason: read?.chatReason ?? null,
        lastStatus: read?.lastStatus ?? null,
        lastReason: publicSyncReason(read?.lastReason ?? null),
        readAllowed,
        earningsFallback: data.salesFromNotificationCreatorIds?.includes(creator.id) ? "notificaciones" : null,
        fansFallback: data.fansFromChatsCreatorIds?.includes(creator.id) ? "chats" : null,
      }),
    };
  });
  const extra = live.alerts
    .filter((alert) => alert.kind === "session" || alert.kind === "sync" || alert.kind === "proxy")
    .map((alert) => ({
      kind: alert.kind,
      level: alert.kind === "session" || alert.kind === "proxy" ? ("alta" as const) : ("media" as const),
      text: alert.text,
      action: canOperateCreator(access, accounts.find((account) => alert.text.startsWith(`${account.label}:`))?.creatorId ?? "", "equipo")
        ? { label: alert.kind === "proxy" ? "Revisar proxy" : "Reconectar", href: "/administrar?tab=creadoras" }
        : null,
    }));
  return { ...view, sources, alerts: [...extra, ...view.alerts] };
}

export async function listTeamMetricViews(userId: string): Promise<Array<{
  userId: string;
  name: string;
  grossCents: number | null;
  ppvSent: number | null;
  ppvBought: number | null;
  firstReplyMinutes: number | null;
  threads: number | null;
}>> {
  const access = await accessFor(userId);
  const sql = await getSql();
  const { allMessages, allSales, launches, nameOf } = await refreshAttributions(sql);
  const inScope = (creatorId: string) => seesAllCreators(access) || access.creatorIds.includes(creatorId);
  const scopedSales = allSales.filter((row) => inScope(row.creatorId));
  return presentTeamMetrics(
    access,
    allMessages.filter((row) => inScope(row.creatorId)),
    scopedSales,
    nameOf,
    { launches, attributions: await readAttributions(sql, [...new Set(scopedSales.map((row) => row.creatorId))]) },
  );
}

export async function saveFanNoteView(
  userId: string,
  input: { creatorId: string; fanKey: string; body: string },
): Promise<{ ok: true }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  if (!input.fanKey.trim()) throw new WorkspaceAccessError("Sin datos del fan.");
  await saveFanNote(await getSql(), { ...input, updatedBy: access.userId });
  return { ok: true };
}

export async function saveFanProfileView(
  userId: string,
  input: {
    creatorId: string;
    fanKey: string;
    nickname: string | null;
    birthday: string | null;
    timezone: string | null;
    source: string | null;
    salaryCents: number | null;
    lastPayDate: string | null;
  },
): Promise<{ ok: true }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  if (!input.fanKey.trim()) throw new WorkspaceAccessError("Sin datos del fan.");
  await saveFanProfile(await getSql(), { ...input, updatedBy: access.userId });
  return { ok: true };
}

/** Favorito, avisos y fijado: solo del CRM, compartidos por el equipo. No llama a OnlyFans. */
export async function saveFanFlagView(
  userId: string,
  input: { creatorId: string; fanKey: string; patch: FanFlagPatch },
) {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  if (access.role !== "owner" && !access.creatorIds.includes(input.creatorId)) {
    throw new WorkspaceAccessError("Esa cuenta no es tuya.");
  }
  if (!input.fanKey.trim() || !input.creatorId.trim()) throw new WorkspaceAccessError("Sin datos del fan.");
  const patch: FanFlagPatch = {};
  if (typeof input.patch.favorite === "boolean") patch.favorite = input.patch.favorite;
  if (typeof input.patch.muted === "boolean") patch.muted = input.patch.muted;
  if (typeof input.patch.pinned === "boolean") patch.pinned = input.patch.pinned;
  return saveFanFlag(await getSql(), { creatorId: input.creatorId, fanKey: input.fanKey, patch, updatedBy: access.userId });
}

export async function recordChatOutboundView(
  userId: string,
  input: { creatorId: string; fanKey: string | null; threadKey: string | null; body: string; priceCents: number | null; ofMessageKey: string | null; scheduledAt?: string | null },
): Promise<{ ok: true; sent: false; id: string }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  const body = input.body.replace(/\s+/g, " ").trim();
  if (!body) throw new WorkspaceAccessError("Escribe un mensaje.");
  const id = crypto.randomUUID();
  await recordOutbound(await getSql(), {
    id,
    creatorId: input.creatorId,
    threadKey: input.threadKey,
    fanKey: input.fanKey,
    authorId: access.userId,
    body,
    priceCents: input.priceCents,
    createdAt: new Date().toISOString(),
    ofMessageKey: input.ofMessageKey,
    scheduledAt: input.scheduledAt ?? null,
  });
  return { ok: true, sent: false, id };
}

export async function discardChatOutboundView(userId: string, input: { clientId: string }): Promise<{ ok: true }> {
  const access = await accessFor(userId);
  const { discardOutboundView } = await import("../../server/of-sessions/send/chat-message.ts");
  return discardOutboundView(input, {
    sql: await getSql(),
    access: {
      userId: access.userId,
      role: access.role,
      perms: access.perms,
      creatorIds: access.creatorIds,
    },
  });
}

export async function resolveOnlineOutboundView(userId: string, input: { id: string; outcome: "sent" | "error" }): Promise<{ ok: boolean }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  const sql = await getSql();
  const rows = await sql.query<{ creator_id: string }>("select creator_id from of_chat_outbound where id = $1", [input.id]);
  const creatorId = rows[0]?.creator_id;
  if (!creatorId || !canSeeOnlineFans(access, creatorId)) {
    throw new WorkspaceAccessError("No tienes acceso para operar la sesión de esa creadora.");
  }
  await noteStaleOnlineSends(sql, Date.now());
  return { ok: await resolveStaleOnlineSend(sql, input.id, input.outcome) };
}

export async function reviewChatOutboundView(userId: string, input: { clientId: string }): Promise<{ ok: true }> {
  const access = await accessFor(userId);
  const { reviewAwaitingView } = await import("../../server/of-sessions/send/chat-message.ts");
  return reviewAwaitingView(input, {
    sql: await getSql(),
    access: {
      userId: access.userId,
      role: access.role,
      perms: access.perms,
      creatorIds: access.creatorIds,
    },
  });
}

function cleanTagHandle(value: string | null | undefined): string | null {
  const handle = value?.replace(/^@/, "").trim() ?? "";
  return /^[A-Za-z0-9._]{2,40}$/.test(handle) ? handle : null;
}

export async function chatSendAccessView(userId: string): Promise<{ creatorIds: string[] }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) return { creatorIds: [] };
  const sessions = await getOfSessionManager();
  const accounts = await sessions.listAccounts();
  return {
    creatorIds: creatorIdsForChats(access, accounts.flatMap((account) => {
      const allowed = chatSendGate(process.env.FANLINK_ENABLE_SEND, process.env.FANLINK_SEND_ALLOW_ACCOUNTS, sendAccount(account)).allowed;
      return allowed && account.creatorId ? [account.creatorId] : [];
    })),
  };
}

/**
 * Lector de las etiquetas (release forms) de los medios de la bóveda. Solo con FANLINK_PPV_RELEASE_FORMS=true;
 * sin la variable devuelve undefined y el envío sale como hasta ahora. Una lectura por lote, por la cola de envío
 * de la cuenta. Sin probar contra OnlyFans.
 */
function releaseFormsLoader(
  sessions: Awaited<ReturnType<typeof getOfSessionManager>>,
  accountId: string,
  rules: Awaited<ReturnType<typeof loadSignRules>>,
  auth: Exclude<ReturnType<typeof sessionForApi>, { reason: string }>,
): ((mediaIds: readonly string[]) => Promise<ReleaseFormsLoad>) | undefined {
  if (!sendFlagEnabled(process.env.FANLINK_PPV_RELEASE_FORMS)) return undefined;
  return async (mediaIds) => {
    const loaded = await loadMediaReleaseForms(mediaIds, (path) => withAccountApiSend(accountId, async () => {
      await awaitAccountGap(accountId, () => Date.now(), (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
      const response = await sessions.netFetch(accountId, "api2-lectura")(`https://onlyfans.com${path}`, {
        method: "GET",
        headers: signedHeaders(rules, path, auth, Date.now()),
        signal: AbortSignal.timeout(RELEASE_FORMS_GET_TIMEOUT_MS),
      });
      if (response.status === 429) {
        const retry = Number(response.headers.get("retry-after"));
        return { status: 429, json: null, retryAfterMs: Number.isFinite(retry) && retry > 0 ? retry * 1000 : 1_500 };
      }
      return { status: response.status, json: response.ok ? await response.json().catch(() => null) : null, retryAfterMs: 0 };
    }));
    if (!loaded.ok) console.info(`[fanlink:send] etiquetas no leídas cuenta=${accountId} medios=${mediaIds.length} ${loaded.detail ?? ""}`.trim());
    return loaded;
  };
}

export async function resolveChatSendHooks(
  userId: string,
  input: { creatorId: string; fanKey: string | null; threadKey: string | null; body: string; priceCents: number | null; vaultItemIds?: string[]; previewIds?: string[]; tagHandle?: string | null; replyToMessageId?: string | null },
): Promise<SendChatHooks> {
  const access = await accessFor(userId);
  const sessions = await getOfSessionManager();
  const accounts = await sessions.listAccounts();
  const known = accounts.flatMap((item) => item.creatorId ? [item.creatorId] : []);
  const account = accounts.find((item) => item.creatorId === input.creatorId) ?? null;
  await assertCreatorNotPaused(input.creatorId);
  const vaultPieces: SendChatHooks["vaultPieces"] = [];
  return {
    sql: await getSql(),
    access: { userId: access.userId, role: access.role, perms: access.perms, creatorIds: creatorIdsForChats(access, known) },
    account: account ? {
      id: account.id,
      creatorId: account.creatorId,
      identityHandle: account.identityHandle,
      identityUserId: account.identityUserId,
      identityState: account.identityState,
      label: account.label,
    } : null,
    env: process.env,
    vaultPieces,
    postPpv: async (posted) => {
      if (!account?.creatorId) return { messageId: null, reason: "Envío real desactivado", dryRun: false };
      let state;
      try {
        state = await sessions.readStorageState(account.id);
      } catch {
        return { messageId: null, reason: "OnlyFans pide iniciar sesión: pulsa Reconectar", dryRun: false };
      }
      const auth = sessionForApi(state, Date.now());
      if ("reason" in auth) return { messageId: null, reason: auth.reason, dryRun: false };
      const rules = await loadSignRules(fetch, Date.now());
      return deliverPpvPost({
        ...posted,
        // Como el cliente oficial: isConsentAccepted en cada envío con medios si users/me dice needConsent
        // (lo que ya lee la cola de notificaciones) o si la cuenta está en FANLINK_CONSENT_ACCEPTED_ACCOUNTS. Sin probar contra OnlyFans.
        consentAccepted: consentAcceptedFor(process.env, sendAccount(account)),
        // Etiquetas de los medios (GET en lote como el cliente web), solo con FANLINK_PPV_RELEASE_FORMS=true. Sin probar contra OnlyFans.
        loadReleaseForms: releaseFormsLoader(sessions, account.id, rules, auth),
        // Rechazo «Consent not accepted» sin la marca: un reintento con ella y la cuenta queda como needConsent. Sin probar contra OnlyFans.
        onConsentRequired: consentAutoEnabled(process.env) ? () => rememberConsentRequired(account.id) : undefined,
        dryRun: ppvDryRun(process.env),
        request: (path, payload) => withAccountApiSend(account.id, async () => {
          await awaitAccountGap(account.id, () => Date.now(), (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
          const response = await sessions.netFetch(account.id, "api2-envio")(`https://onlyfans.com${path}`, {
            method: "POST",
            headers: { ...signedHeaders(rules, path, auth, Date.now()), "content-type": "application/json" },
            body: JSON.stringify(payload),
            // Si OnlyFans no contesta, el turno de envío no se queda ocupado: «Pendiente de confirmar», sin reintento.
            signal: AbortSignal.timeout(SEND_POST_TIMEOUT_MS),
          });
          if (response.status === 429) {
            const retry = Number(response.headers.get("retry-after"));
            return { status: 429, json: null, retryAfterMs: Number.isFinite(retry) && retry > 0 ? retry * 1000 : 1_500 };
          }
          const json = response.ok ? await response.json().catch(() => null) : null;
          // El cuerpo del rechazo va al log ya limpio (reject-body.ts); las cabeceras no se leen.
          const errorText = response.status >= 400 ? (await response.text().catch(() => "")).slice(0, 8_000) : undefined;
          return { status: response.status, json, retryAfterMs: 0, errorText };
        }),
      });
    },
    postSigned: async (posted) => {
      if (!account?.creatorId) return { messageId: null, reason: "Envío real desactivado", dryRun: false };
      let state;
      try {
        state = await sessions.readStorageState(account.id);
      } catch {
        return { messageId: null, reason: "OnlyFans pide iniciar sesión: pulsa Reconectar", dryRun: false };
      }
      const auth = sessionForApi(state, Date.now());
      if ("reason" in auth) return { messageId: null, reason: auth.reason, dryRun: false };
      const rules = await loadSignRules(fetch, Date.now());
      return deliverTextReplyPost({
        ...posted,
        dryRun: ppvDryRun(process.env),
        request: (path, payload) => withAccountApiSend(account.id, async () => {
          await awaitAccountGap(account.id, () => Date.now(), (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
          const response = await sessions.netFetch(account.id, "api2-envio")(`https://onlyfans.com${path}`, {
            method: "POST",
            headers: { ...signedHeaders(rules, path, auth, Date.now()), "content-type": "application/json" },
            body: JSON.stringify(payload),
            // Si OnlyFans no contesta, el turno de envío no se queda ocupado: «Pendiente de confirmar», sin reintento.
            signal: AbortSignal.timeout(SEND_POST_TIMEOUT_MS),
          });
          if (response.status === 429) {
            const retry = Number(response.headers.get("retry-after"));
            return { status: 429, json: null, retryAfterMs: Number.isFinite(retry) && retry > 0 ? retry * 1000 : 1_500 };
          }
          const json = response.ok ? await response.json().catch(() => null) : null;
          // El cuerpo del rechazo va al log ya limpio (reject-body.ts); las cabeceras no se leen.
          const errorText = response.status >= 400 ? (await response.text().catch(() => "")).slice(0, 8_000) : undefined;
          return { status: response.status, json, retryAfterMs: 0, errorText };
        }),
      });
    },
    open: () => {
      if (!account) return Promise.resolve({ messageId: null, reason: "Envío real desactivado" });
      return sessions.withSession(account.id, (context) => composeChat(context, {
        chatsUrl: onlyFansSite.chatsUrl ?? "https://onlyfans.com/my/chats",
        siteId: onlyFansSite.id,
        threadKey: input.threadKey ?? "",
        fanKey: input.fanKey,
        accountUserId: account.identityUserId,
        body: input.body,
        priceCents: input.priceCents,
        vaultPieces,
        tagHandle: cleanTagHandle(input.tagHandle),
        typeDelayMs: null,
      }));
    },
  };
}

export async function readChatVaultView(
  userId: string,
  input: { creatorId: string; threadKey: string; listId?: string; offset?: number; refresh?: boolean; purpose?: VaultReadPurpose },
  deps?: Partial<VaultReadDeps>,
): Promise<VaultPageResult> {
  const own = deps?.access ? null : await accessFor(userId);
  const access = deps?.access ?? own;
  if (!access) throw new WorkspaceAccessError("No tienes permiso para escribir.");
  const denied = vaultReadAccessError(access, input.purpose ?? "chat");
  if (denied) throw new WorkspaceAccessError(denied);
  // En producción `own` trae las cuentas asignadas. Los tests enchufan su propio acceso.
  if (own) assertCreatorAccess(own, input.creatorId);
  await assertCreatorNotPaused(input.creatorId);
  const vaultSessions = deps?.sessions ?? await getOfSessionManager();
  return readVaultPage(input, {
    fetch: deps?.fetch ?? await netFetchForCreatorOf(vaultSessions, input.creatorId, "boveda"),
    now: deps?.now ?? (() => Date.now()),
    sql: deps?.sql ?? await getSql(),
    sessions: vaultSessions,
    access,
    openBrowser: deps?.openBrowser,
    // Precarga de fondo del resto de la bóveda tras la primera página. FANLINK_VAULT_PREFETCH=false la apaga.
    prefetch: deps?.prefetch ?? process.env.FANLINK_VAULT_PREFETCH !== "false",
  });
}

export async function cancelOnlineBroadcastView(
  userId: string,
  input: { creatorId: string; batchId: string },
): Promise<{ cancelled: boolean }> {
  const access = await accessFor(userId);
  if (!canSeeOnlineFans(access, input.creatorId)) {
    throw new WorkspaceAccessError("No tienes acceso para operar la sesión de esa creadora.");
  }
  return { cancelled: cancelOnlineBroadcast(input.batchId, access.userId, input.creatorId) };
}

export async function broadcastOnlineFansView(
  userId: string,
  input: { creatorId: string; fanKeys: string[]; text: string; priceCents: number | null; vaultItemIds?: string[]; batchId: string },
): Promise<OnlineBroadcastResult> {
  const access = await accessFor(userId);
  if (!canSeeOnlineFans(access, input.creatorId)) {
    throw new WorkspaceAccessError("No tienes acceso para operar la sesión de esa creadora.");
  }
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return emptyOnlineBroadcast("Sin datos");
  try {
    await assertCreatorNotPaused(input.creatorId);
  } catch (error) {
    if (error instanceof CreatorPausedError) return emptyOnlineBroadcast(error.message);
    throw error;
  }
  if (signedReadsBlocked(account)) return emptyOnlineBroadcast(SESSION_EXPIRED_LABEL);
  const fields = {
    creatorId: account.creatorId,
    accountId: account.id,
    handle: account.identityHandle,
    userId: account.identityUserId,
    label: account.label,
  };
  const blocked = refuseOnlineBroadcast({
    env: process.env,
    account: fields,
    text: input.text,
    priceCents: input.priceCents,
    vaultReason: null,
  });
  if (blocked) return emptyOnlineBroadcast(blocked);
  const vaultIds = (input.vaultItemIds ?? []).map((item) => item.trim()).filter(Boolean);
  const planned = await prepareVaultSend(await getSql(), input.creatorId, vaultIds);
  if (!planned.ok) return emptyOnlineBroadcast(planned.reason);
  const mediaIds: number[] = [];
  for (const piece of planned.pieces) {
    if (!/^[0-9]{1,18}$/.test(piece.id)) return emptyOnlineBroadcast("Sin datos");
    mediaIds.push(Number(piece.id));
  }
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return emptyOnlineBroadcast("No se pudo leer.");
  }
  const auth = sessionForApi(state, Date.now());
  if ("reason" in auth) return emptyOnlineBroadcast("No se pudo leer.");
  let rules;
  try {
    rules = await loadSignRules(fetch, Date.now());
  } catch {
    return emptyOnlineBroadcast("No se pudo leer.");
  }
  const fresh = await withAccountApiChat(account.id, () => fetchSignedOnlineFans(state, { fetch: sessions.netFetch(account.id, "api2-lectura"), now: () => Date.now(), rules }));
  if (fresh.fans.length === 0 && fresh.reason && fresh.reason !== "Nadie en línea") {
    return emptyOnlineBroadcast(fresh.reason);
  }
  // Etiquetas de los medios: una sola lectura para todo el envío (no una por fan). Sin etiquetas, rf* va vacío.
  let releaseForms: ReleaseFormsLoad = { ok: true, forms: [] };
  const loadForms = releaseFormsLoader(sessions, account.id, rules, auth);
  if (loadForms && mediaIds.length > 0) {
    releaseForms = await loadForms(mediaIds.map(String));
    if (!releaseForms.ok) return emptyOnlineBroadcast(releaseForms.reason);
  }
  const sql = await getSql();
  const body = input.text.replace(/\s+/g, " ").trim();
  const batchId = input.batchId.trim();
  return sendOnlineBroadcast({
    releaseForms: releaseForms.forms,
    consentAccepted: consentAcceptedFor(process.env, fields),
    onConsentRequired: consentAutoEnabled(process.env) ? () => rememberConsentRequired(account.id) : undefined,
    env: process.env,
    account: fields,
    userId: access.userId,
    batchId,
    auth,
    rules,
    requested: input.fanKeys,
    online: fresh.fans,
    text: body,
    mediaIds,
    priceCents: input.priceCents,
    vaultReason: null,
    fetch: sessions.netFetch(account.id, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
    claim: (fanKey) => sql.isolate((pinned) => claimOnlineOutbound(pinned, {
      batchId,
      creatorId: input.creatorId,
      fanKey,
      authorId: access.userId,
      body,
      priceCents: input.priceCents,
      mediaIds,
      nowMs: Date.now(),
    })),
    finish: (id, status, messageId, why) => finishOnlineOutbound(sql, id, status, messageId, why),
  });
}

export type FanListsMenuResult = { ok: boolean; reason: string | null; lists: Array<{ id: string; name: string }>; wrote?: boolean };

/**
 * Menú ⋮ del chat: solo «Añadir o quitar de listas» sale a OnlyFans, por la API firmada y las rutas del catálogo.
 * Leer las listas no escribe. Añadir o quitar pasa por el gate de envío y el allowlist de la cuenta.
 * Descuento, restringir, bloquear y denunciar siguen como «Próximamente»: no hay ruta confirmada.
 */
export async function runFanChatMenuView(userId: string, input: { creatorId: string; fanKey: string; request: unknown }): Promise<FanListsMenuResult> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  await assertCreatorNotPaused(input.creatorId);
  const request = normalizeFanListsRequest(input.request);
  if (!request) return { ok: false, reason: "Próximamente", lists: [] };
  const fanId = input.fanKey.trim();
  if (!/^\d{1,18}$/.test(fanId)) return { ok: false, reason: "Este chat no tiene el id del fan en OnlyFans.", lists: [] };
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, reason: "Sin cuenta de OnlyFans para este chat.", lists: [] };
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, reason: "La sesión de OnlyFans no está lista.", lists: [] };
  }
  const deps = {
    fetch: sessions.netFetch(account.id, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    minGapMs: 1_500,
    accountId: account.id,
  };
  if (request.action === "lists") return withAccountApiChat(account.id, () => fetchOfLists(state, deps));
  const wrote = await withAccountApiChat(account.id, () => writeFanList({
    flag: process.env.FANLINK_ENABLE_SEND,
    allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
    account: sendAccount(account),
    state,
    deps,
    listId: request.listId,
    fanId,
    add: request.add,
  }));
  return { ok: wrote.ok, reason: wrote.reason, lists: [], wrote: wrote.wrote };
}

export type ChatMessageActionView = {
  ok: boolean;
  reason: string | null;
  wrote: boolean;
  action: "like" | "unlike" | "hide" | "pin" | "unpin" | "bookmark" | "unbookmark" | "report" | "unsend" | null;
  liked?: boolean;
  hidden?: boolean;
  pinned?: boolean;
  bookmarked?: boolean;
  unsended?: boolean;
  unsendedByName?: string | null;
  unsendedAt?: string | null;
};

/**
 * Menú ⋮ de un mensaje. Las rutas salen por la API firmada, con el mismo gate
 * que el envío 1:1. Reportar exige el payload de confirmación.
 */
export async function runChatMessageActionView(
  userId: string,
  input: { creatorId: string; threadKey: string; request: unknown },
): Promise<ChatMessageActionView> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  await assertCreatorNotPaused(input.creatorId);
  const request = normalizeMessageActionRequest(input.request);
  if (!request) {
    const row = input.request && typeof input.request === "object" && !Array.isArray(input.request)
      ? input.request as Record<string, unknown>
      : null;
    const action = typeof row?.action === "string" ? row.action : null;
    const reason = action === "like" || action === "unlike" || action === "unsend" || action === "hide"
      || action === "pin" || action === "unpin" || action === "bookmark" || action === "unbookmark" || action === "report"
      ? "Ese mensaje o ese fan no son válidos."
      : "Esa acción no es válida.";
    return { ok: false, reason, wrote: false, action: null };
  }
  const sql = await getSql();
  const stored = await chatMessageExists(sql, input.creatorId, request.messageId);
  if (!stored) return { ok: false, reason: "Sin datos", wrote: false, action: request.action };
  const fanId = request.fanId || (stored.fanKey ?? "");
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, reason: "Sin cuenta de OnlyFans para este chat.", wrote: false, action: request.action };
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, reason: "La sesión de OnlyFans no está lista.", wrote: false, action: request.action };
  }
  const deps = {
    fetch: sessions.netFetch(account.id, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    minGapMs: 1_500,
    accountId: account.id,
  };
  if (request.action === "unsend" && stored.fromFan) {
    return { ok: false, reason: "Solo se puede cancelar un envío propio.", wrote: false, action: request.action };
  }
  if (request.action === "report" && !stored.fromFan) {
    return { ok: false, reason: "Solo se puede reportar un mensaje del fan.", wrote: false, action: request.action };
  }
  const retried = request.action === "unsend" && hasUnsendAttempt(account.id, account.creatorId, request.messageId);
  const wrote = await withAccountApiChat(account.id, () => writeMessageAction({
    flag: process.env.FANLINK_ENABLE_SEND,
    allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
    account: sendAccount(account),
    state,
    deps,
    request: { ...request, fanId },
    retried,
  }));
  if (!wrote.wrote) return { ok: wrote.ok, reason: wrote.reason, wrote: false, action: request.action };
  if (request.action === "like" || request.action === "unlike") {
    const liked = request.action === "like";
    await patchChatMessageFlags(sql, { creatorId: input.creatorId, messageId: request.messageId, liked });
    return { ok: true, reason: null, wrote: true, action: request.action, liked };
  }
  if (request.action === "hide") {
    await patchChatMessageFlags(sql, { creatorId: input.creatorId, messageId: request.messageId, hidden: true });
    return { ok: true, reason: null, wrote: true, action: "hide", hidden: true };
  }
  if (request.action === "pin" || request.action === "unpin") {
    const pinned = request.action === "pin";
    await patchChatMessageFlags(sql, { creatorId: input.creatorId, messageId: request.messageId, pinned }).catch(() => false);
    return { ok: true, reason: null, wrote: true, action: request.action, pinned };
  }
  if (request.action === "bookmark" || request.action === "unbookmark") {
    const bookmarked = request.action === "bookmark";
    await patchChatMessageFlags(sql, { creatorId: input.creatorId, messageId: request.messageId, bookmarked }).catch(() => false);
    return { ok: true, reason: null, wrote: true, action: request.action, bookmarked };
  }
  if (request.action === "unsend") {
    const unsendedAt = new Date().toISOString();
    const unsendedByName = await staffDisplayName(sql, userId);
    await markChatMessageUnsent(sql, {
      creatorId: input.creatorId,
      messageId: request.messageId,
      byId: userId,
      byName: unsendedByName,
      at: unsendedAt,
    });
    // Sin esperar: la miniatura se guarda en segundo plano para que /api/chat-media la siga sirviendo.
    void keepUnsentThumbs(sql, { creatorId: input.creatorId, messageKey: request.messageId }, (target) => readUnsentMediaBytes(input.creatorId, target)).catch(() => 0);
    return { ok: true, reason: null, wrote: true, action: "unsend", unsended: true, unsendedByName, unsendedAt };
  }
  return { ok: wrote.ok, reason: wrote.reason, wrote: wrote.wrote, action: request.action };
}

/**
 * «Anular envío» de un masivo: devuelve con qué anular cada mensaje en OnlyFans (la misma ruta que «Cancelar envío»
 * del chat: DELETE /api2/v2/messages/{id}), o el motivo por el que no. Interruptores: los del masivo (massUnsendGate:
 * FANLINK_ENABLE_SEND, FANLINK_ENABLE_MASS_SEND=true, cuenta en FANLINK_MASS_TEST_ACCOUNTS y FANLINK_MASS_DRY_RUN=false
 * exacto).
 * No llama a OnlyFans hasta que se usa `unsend`. No toca sesiones ni variables.
 */
export async function massUnsendWriter(creatorId: string): Promise<
  | { ok: true; unsend: (request: MessageActionRequest, opts?: { retried?: boolean }) => Promise<MessageActionResult>; markChat: (messageId: string, byId: string, byName: string) => Promise<void> }
  | { ok: false; reason: string }
> {
  try {
    await assertCreatorNotPaused(creatorId);
  } catch (error) {
    if (error instanceof CreatorPausedError) return { ok: false, reason: error.message };
    throw error;
  }
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { ok: false, reason: "Sin cuenta de OnlyFans para esta creadora." };
  // La lista de prueba es account.id (UUID de la sesión), no account.creatorId.
  const massGate = massUnsendGate(account.id, process.env);
  if (!massGate.open) return { ok: false, reason: massGate.reason };
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, reason: "La sesión de OnlyFans no está lista." };
  }
  const deps = messageActionDeps(sessions, account.id);
  const sql = await getSql();
  const guarded = gatedUnsendWriter(account.id, process.env, (request, opts) => withAccountApiChatBulk(account.id, () => writeMessageAction({
    flag: process.env.FANLINK_ENABLE_SEND,
    allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
    account: sendAccount(account),
    state,
    deps,
    request,
    retried: opts?.retried,
  })));
  if (!guarded.unsend) return { ok: false, reason: guarded.closedReason ?? "Anular envío está apagado." };
  return {
    ok: true,
    unsend: guarded.unsend,
    markChat: async (messageId, byId, byName) => {
      await markChatMessageUnsent(sql, { creatorId, messageId, byId, byName, at: new Date().toISOString() });
    },
  };
}

function messageActionDeps(sessions: SessionManager, accountId: string) {
  return {
    fetch: sessions.netFetch(accountId, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    minGapMs: 1_500,
    accountId,
  };
}

export async function listMessageReportReasonsView(
  userId: string,
  input: { creatorId: string; reasonId?: string | null },
): Promise<{ ok: boolean; reason: string | null; reasons: Array<{ id: string; label: string }> }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, reason: "Sin cuenta de OnlyFans para este chat.", reasons: [] };
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, reason: "La sesión de OnlyFans no está lista.", reasons: [] };
  }
  const listed = await withAccountApiChat(account.id, () => readReportReasons({
    flag: process.env.FANLINK_ENABLE_SEND,
    allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
    account: sendAccount(account),
    state,
    deps: messageActionDeps(sessions, account.id),
    reasonId: input.reasonId ?? null,
  }));
  return { ok: listed.ok, reason: listed.reason, reasons: listed.reasons };
}

const noticeTabAt = new Map<string, number>();

/** `chatMessagesCount` guardado de la última lectura buena de /users/me de cada cuenta. */
async function ofChatUnreadFor(sql: Awaited<ReturnType<typeof getSql>>, creatorIds: string[]): Promise<Array<{ creatorId: string; count: number }>> {
  const out: Array<{ creatorId: string; count: number }> = [];
  for (const creatorId of creatorIds) {
    const state = await notificationSyncState(sql, creatorId).catch(() => null);
    if (state?.chatUnread != null) out.push({ creatorId, count: state.chatUnread });
  }
  return out;
}

export async function ensureNotificationTabView(userId: string, input: { creatorId: string; tab: NotificationTab }): Promise<{ ok: boolean; fresh: boolean }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  await assertCreatorNotPaused(input.creatorId);
  const listType = ofListType(input.tab);
  const key = `${input.creatorId}:${listType ?? "all"}`;
  if (noticeTabFresh(noticeTabAt.get(key) ?? null, Date.now())) return { ok: true, fresh: true };
  const synced = await notificationSyncState(await getSql(), input.creatorId).catch(() => null);
  if (synced?.ok) {
    // La UI ya pinta lo guardado (listCreatorNotifications). El refresco de OnlyFans no la bloquea.
    void refreshNoticeTab(input, key, listType).catch(() => undefined);
    return { ok: true, fresh: false };
  }
  return refreshNoticeTab(input, key, listType);
}

async function refreshNoticeTab(input: { creatorId: string; tab: NotificationTab }, key: string, listType: ReturnType<typeof ofListType>): Promise<{ ok: boolean; fresh: boolean }> {
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, fresh: false };
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false, fresh: false };
  }
  const deps = {
    fetch: sessions.netFetch(account.id, "avisos"),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    minGapMs: 1_500,
    accountId: account.id,
  };
  const page = await withAccountApiUi(account.id, () => fetchNotificationList(state, deps, listType));
  if (page.retryAfterMs > 0) {
    noteAccountBlock(account.id, "429");
    return { ok: false, fresh: false };
  }
  let items = page.items;
  const missing = noticeIdsMissingAvatar(items.map((item) => ({ fanKey: item.fanKey ?? null, avatarUrl: item.avatarUrl ?? null })));
  const path = usersListPath(missing);
  if (page.status === 200 && !path) {
    console.info("[fanlink:notif] avatares lote=no");
  }
  if (path && page.status === 200) {
    const auth = sessionForApi(state, Date.now());
    if (!("reason" in auth)) {
      const rules = await loadSignRules(deps.fetch, deps.now());
      const listed = await withAccountApiUi(account.id, async () => {
        await awaitAccountGap(account.id, deps.now, deps.sleep, 1_500);
        const response = await deps.fetch(`https://onlyfans.com${path}`, { headers: signedHeaders(rules, path, auth, deps.now()) });
        if (!response.ok) {
          console.info(`[fanlink:notif] avatares lote=si n=${missing.length} status=${response.status} devueltos=0 con-foto=0 sin-foto=0`);
          return null;
        }
        return response.json() as Promise<unknown>;
      });
      if (listed) {
        const report = directoryAvatarReport(listed);
        console.info(`[fanlink:notif] avatares lote=si n=${missing.length} status=200 devueltos=${report.devueltos} con-foto=${report.conFoto} sin-foto=${report.sinFoto}`);
        items = applyDirectoryAvatars(items, avatarsFromUserMap(listed));
        const withoutPhoto = new Set(report.sinFotoHashes);
        for (const id of missing) {
          if (items.some((item) => item.fanKey === id && item.avatarUrl)) continue;
          const hash = hashFanId(id);
          console.info(`[fanlink:notif] avatar hash=${hash} ${withoutPhoto.has(hash) ? "sin-foto" : "ausente"}`);
        }
      }
    }
  }
  if (page.status === 200) {
    await saveNotificationRead(await getSql(), input.creatorId, {
      captured: true,
      status: 200,
      motivo: "ok",
      reason: null,
      items,
    });
    noticeTabAt.set(key, Date.now());
  }
  return { ok: page.status === 200, fresh: false };
}

export async function loadOlderMessagesView(userId: string, input: { creatorId: string; threadKey: string }): Promise<{ ok: boolean; hasMore: boolean; retryAfterMs: number }> {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, hasMore: false, retryAfterMs: 0 };
  await assertCreatorNotPaused(input.creatorId);
  const got = await pullOlder(sessions, account.id, input.creatorId, input.threadKey, account.identityUserId);
  if (got.status === "busy") return { ok: false, hasMore: true, retryAfterMs: 0 };
  return { ok: true, hasMore: got.hasMore, retryAfterMs: got.retryAfterMs };
}

export async function readThreadHistoryView(userId: string, input: { creatorId: string; threadKey: string }) {
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  if (!access.creatorIds.includes(input.creatorId) && access.role !== "owner") {
    return { done: false, messages: [] };
  }
  return listThreadHistory(await getSql(), input.creatorId, input.threadKey);
}

const openThreadRefreshAt = new Map<string, number>();
const openThreadChangedAt = new Map<string, number>();
const openThreadInflight = new Map<string, ReturnType<typeof refreshOpenThread>>();

/**
 * Al abrir un hilo: GET firmado de la página MÁS RECIENTE de esa conversación
 * (sin cursor) y upsert en la base; si desde lo último guardado llegó más de
 * una página, sigue hacia atrás hasta enlazar (con tope). Trae lo que llegó por
 * OnlyFans, Infloww o automáticos aunque la escucha en vivo no tuviera ese hilo.
 * No toca el histórico antiguo, no borra y no envía. Pasa por el ritmo de la
 * cuenta. FANLINK_OPEN_THREAD_REFRESH=0 lo apaga.
 */
export async function refreshOpenThreadView(userId: string, input: { creatorId: string; threadKey: string; first?: boolean }): Promise<{ ok: boolean; saved: number; retryAfterMs: number; changedAt: number | null; gap: boolean }> {
  // Tiempos por tramos (solo ms y contadores, sin datos): acceso, cola de la cuenta, hueco de 1,5 s, red, base de datos.
  const phases = createPhaseTimer();
  try {
    return await refreshOpenThreadTimed(userId, input, phases);
  } finally {
    console.info(phases.line("refreshOpenThread", input.creatorId, { primera: input.first === true ? "si" : "no" }));
  }
}

async function refreshOpenThreadTimed(userId: string, input: { creatorId: string; threadKey: string; first?: boolean }, phases: PhaseTimer): Promise<{ ok: boolean; saved: number; retryAfterMs: number; changedAt: number | null; gap: boolean }> {
  const access = await phases.wrap("acceso", () => accessFor(userId));
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para leer los chats.");
  }
  assertCreatorAccess(access, input.creatorId);
  const threadKey = input.threadKey.trim().slice(0, 40);
  if (!openThreadRefreshEnabled()) return { ok: true, saved: 0, retryAfterMs: 0, changedAt: null, gap: false };
  if (!validOpenThreadKey(threadKey)) return { ok: false, saved: 0, retryAfterMs: 0, changedAt: null, gap: false };
  const sessions = await getOfSessionManager();
  const account = (await phases.wrap("cuentas", () => sessions.listAccounts())).find((item) => item.creatorId === input.creatorId);
  if (!account || account.identityState === "mismatch" || signedReadsBlocked(account)) return { ok: false, saved: 0, retryAfterMs: 0, changedAt: null, gap: false };
  await assertCreatorNotPaused(input.creatorId);
  const pause = accountPause(account.id);
  if (pause) return { ok: false, saved: 0, retryAfterMs: Math.max(200, pause.until - Date.now()), changedAt: null, gap: false };
  const sql = await getSql();
  const epoch = sessions.sessionGeneration(account.id);
  // Solo la apertura del hilo es de una persona que espera ("ui"). Los refrescos de 45 s y el cierre del hueco van de fondo y ceden.
  const priority = openThreadPriority(input.first);
  const db = <T>(run: () => Promise<T>): Promise<T> => phases.wrap("db", run);
  const got = await refreshOpenThread({ creatorId: input.creatorId, threadKey }, {
    now: () => Date.now(),
    lastAt: openThreadRefreshAt,
    changedAt: openThreadChangedAt,
    maxPages: openThreadMaxPages(input.first),
    fetchPage: async (cursor) => {
      phases.count("paginas");
      const state = await phases.wrap("sesion", () => sessions.readStorageState(account.id));
      const queuedAt = Date.now();
      const page = await withAccountApi(account.id, async () => {
        // cola: lo que esta página esperó detrás de otras lecturas de la misma cuenta.
        phases.add("cola", Date.now() - queuedAt);
        const ranAt = Date.now();
        let slept = 0;
        try {
          return await fetchOlderChatPage(state, {
            fetch: sessions.netFetch(account.id, "api2-lectura"),
            now: () => Date.now(),
            sleep: async (ms) => {
              slept += ms;
              await new Promise((resolve) => setTimeout(resolve, ms));
            },
            minGapMs: REQUEST_GAP_MS,
            accountId: account.id,
          }, {
            threadKey,
            // Igual que la escucha en vivo: el hilo de OnlyFans es el id del fan.
            fanKey: threadKey,
            accountUserId: account.identityUserId ?? "",
            oldestMessageId: cursor,
          });
        } finally {
          // hueco: espera obligada de 1,5 s entre dos GET de la cuenta; red: el resto (sesión, proxy y OnlyFans).
          phases.add("hueco", slept);
          phases.add("red", Date.now() - ranAt - slept);
        }
      }, priority);
      return page;
    },
    inflight: openThreadInflight,
    gap: {
      get: () => db(() => readOpenGap(sql, input.creatorId, threadKey)),
      set: (gap) => db(() => writeOpenGap(sql, input.creatorId, threadKey, gap)),
    },
    stored: (keys) => db(() => storedMessageSignatures(sql, input.creatorId, threadKey, keys)),
    hasStored: () => db(() => threadHasStoredMessages(sql, input.creatorId, threadKey)),
    storedTopBelow: (below) => db(() => storedTopBelow(sql, input.creatorId, threadKey, below)),
    save: (messages, source) => db(async () => {
      // Sin tocar el estado de la lista: un refresco correcto no borra un error previo de sincronización.
      // Las páginas del hueco (historial hacia atrás) no avisan; la reciente, solo si el sent_at es reciente.
      const alertsAfter = new Date(Date.now() - OPEN_THREAD_ALERT_MAX_AGE_MS).toISOString();
      const events = await saveChatRead(sql, input.creatorId, {
        threads: [],
        messages,
        reason: null,
        jsonPaths: [],
        syncState: "keep",
        alerts: source === "recent",
        alertsAfter: source === "recent" ? alertsAfter : undefined,
      });
      if (events.length === 0) return;
      const names = await sql.query<{ fan_name: string | null }>(
        "select fan_name from of_chat_thread where creator_id = $1 and thread_key = $2",
        [input.creatorId, threadKey],
      );
      const fanName = names[0]?.fan_name ?? null;
      await deliverFanAlerts(sql, events.map((event) => ({ ...event, fanName: event.fanName ?? fanName })));
    }),
    onSessionRejected: () => sessions.noteApiSessionRejected(account.id, epoch),
  });
  if (got.status === "wait") noteAccountBlock(account.id, "429");
  console.info(`[fanlink:chat] hilo abierto creator=${input.creatorId} estado=${got.status} nuevos=${got.saved} hueco=${got.gap ? "si" : "no"} prioridad=${priority}`);
  return { ok: got.status === "saved" || got.status === "empty" || got.status === "recent", saved: got.saved, retryAfterMs: got.retryAfterMs, changedAt: got.changedAt, gap: got.gap };
}

export async function loadMoreChatsView(userId: string, input: { creatorId: string }): Promise<{ ok: boolean; added?: number; done?: boolean; reason?: string | null }> {
  // CDF-51: el scroll pide la página siguiente a la API firmada. Con FANLINK_CHAT_SCROLL_BROWSER=1
  // vuelve la captura antigua desde el navegador.
  if (process.env.FANLINK_CHAT_SCROLL_BROWSER !== "1") {
    await assertCreatorNotPaused(input.creatorId);
    return loadMoreChatsSignedView(userId, input);
  }
  const access = await accessFor(userId);
  if (access.role !== "owner" && !access.perms.includes("mensajes")) {
    throw new WorkspaceAccessError("No tienes permiso para escribir.");
  }
  assertCreatorAccess(access, input.creatorId);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false };
  await assertCreatorNotPaused(input.creatorId);
  const sql = await getSql();
  const previous = (await listChats(sql, [input.creatorId], { messages: "none" })).threads.map((thread) => thread.threadKey);
  const ran = await sessions.runQueued(account.id, async (context) => {
    const page = await newArmedPage(context);
    try {
      await page.goto(onlyFansSite.chatsUrl ?? "https://onlyfans.com/my/chats", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
      return await captureChatListPage(page, account.identityUserId);
    } finally {
      await page.close().catch(() => undefined);
    }
  });
  if (!ran.ok) return { ok: false };
  const done = listPageDone(previous, ran.value);
  if (ran.value.length > 0) {
    await saveChatRead(sql, input.creatorId, { threads: ran.value, messages: [], reason: null, jsonPaths: [] });
  }
  await markChatList(sql, input.creatorId, ran.value.at(-1)?.threadKey ?? null, done);
  return { ok: true };
}

/**
 * Pase para ver y manejar, dentro de la ficha Conectar, la pestaña de login
 * que Reconectar abre en el Chrome del servidor. Solo dueña o admin.
 */
export async function openLoginViewTicket(
  userId: string,
  input: { creatorId: string },
): Promise<{ ok: boolean; ticket: string | null; reason: string | null }> {
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) {
    return { ok: false, ticket: null, reason: "Solo la dueña o un admin pueden conectar OnlyFans." };
  }
  const creatorId = parseCreatorId(input.creatorId);
  assertCreatorOperator(access, creatorId);
  try {
    await assertCreatorNotPaused(creatorId);
  } catch (error) {
    if (error instanceof CreatorPausedError) return { ok: false, ticket: null, reason: error.message };
    throw error;
  }
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { ok: false, ticket: null, reason: "Pulsa Reconectar para empezar." };
  if (!sessions.loginRunning(account.id)) {
    return { ok: false, ticket: null, reason: "No hay un inicio de sesión en curso. Pulsa Reconectar." };
  }
  const { issueLoginTicket } = await import("../../server/of-sessions/live/login-view.ts");
  return { ok: true, ticket: issueLoginTicket({ userId, accountId: account.id, creatorId }), reason: null };
}

/** Cancelar del modal de login: cierra el Chrome de ese login. */
export async function cancelCreatorLogin(userId: string, input: { creatorId: string }): Promise<{ ok: boolean }> {
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) throw new WorkspaceAccessError("Solo la dueña o un admin pueden conectar OnlyFans.");
  const creatorId = parseCreatorId(input.creatorId);
  assertCreatorOperator(access, creatorId);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { ok: false };
  return { ok: await sessions.cancelLogin(account.id) };
}

export async function openLiveViewTicket(
  userId: string,
  input: { creatorId: string; section?: string; page?: string | null; threadKey?: string; fanKey?: string | null },
): Promise<{ ok: boolean; ticket: string | null; reason: string | null }> {
  const access = await accessFor(userId);
  const accessSection = liveViewSectionAccess(input.section ?? "chat", access.role);
  if (!accessSection.ok) return { ok: false, ticket: null, reason: accessSection.reason };
  const section = accessSection.section;
  if (!canManageOfSessions(access)) {
    return { ok: false, ticket: null, reason: "Solo la dueña o un admin pueden abrir la vista nativa." };
  }
  const page = input.page == null ? null : parseDeskPage(input.page);
  if (input.page != null && (!page || section !== "notifications")) {
    return { ok: false, ticket: null, reason: "Esa sección no está disponible en Operaciones." };
  }
  const threadKey = (input.threadKey ?? "").trim() || (section === "notifications" ? "notifications" : "inbox");
  try {
    await assertCreatorNotPaused(input.creatorId);
  } catch (error) {
    if (error instanceof CreatorPausedError) return { ok: false, ticket: null, reason: error.message };
    throw error;
  }
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, ticket: null, reason: "Vista en directo desactivada" };
  const gate = liveViewGate(process.env.FANLINK_LIVE_VIEW_ENABLED, account.hasStorageState);
  if (!gate.allowed) return { ok: false, ticket: null, reason: gate.reason };
  const ticket = issueLiveTicket({
    userId,
    accountId: account.id,
    creatorId: input.creatorId,
    threadKey,
    fanKey: input.fanKey ?? null,
    accountUserId: account.identityUserId,
    section,
    page: page?.id ?? null,
  });
  return { ok: true, ticket, reason: null };
}

async function staffDisplayName(sql: Awaited<ReturnType<typeof getSql>>, userId: string): Promise<string> {
  const rows = await sql.query<{ display_name: string | null }>(
    "select display_name from staff_profile where user_id = $1",
    [userId],
  );
  const name = rows[0]?.display_name?.replace(/\s+/g, " ").trim();
  return name || "un empleado";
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

function txCursorOf(row: { txCursor: string | null; txCursorKey: string | null } | undefined) {
  if (!row?.txCursor) return null;
  return { at: row.txCursor, key: row.txCursorKey ?? "" };
}

/** Cifras sueltas que trae la lectura (ranking «top X %» de OnlyFans, en centésimas de %). */
async function saveReadSnapshots(
  sql: Awaited<ReturnType<typeof getSql>>,
  creatorId: string,
  read: { ofRanking?: number | null; reason: string | null; stats?: Array<{ url: string; json: unknown }> },
): Promise<void> {
  await saveStatValues(sql, creatorId, read.stats).catch((error: unknown) => {
    console.info(`[fanlink:estadisticas] cuenta=${creatorId} error=${errorLogText(error, 80, "desconocido")}`);
  });
  if (read.ofRanking == null) return;
  await saveSnapshot(sql, { creatorId, metric: "of_ranking", takenAt: new Date(), value: Math.round(read.ofRanking * 100) }).catch(() => undefined);
}

function logCreatorRead(
  creatorId: string,
  read: {
    reason: string | null;
    status?: "ok" | "error" | "idle" | null;
    fans?: unknown[];
    earnings?: Array<{ kind?: string }>;
    transactions?: Array<{ kind?: string }>;
    alreadyRunning?: boolean;
    ofRanking?: number | null;
  },
): void {
  console.info(creatorReadLogLine(creatorId, read));
}

/** Motivo del log: el de of_sync_state después de confirmFansFromLists, no el de la lectura pasiva. */
async function logCreatorReadFromStore(
  sql: Awaited<ReturnType<typeof getSql>>,
  creatorId: string,
  read: {
    reason: string | null;
    fans?: unknown[];
    earnings?: Array<{ kind?: string }>;
    transactions?: Array<{ kind?: string }>;
    ofRanking?: number | null;
  },
): Promise<void> {
  const [stored] = await listCreatorReads(sql, [creatorId]);
  logCreatorRead(creatorId, stored ? { ...read, reason: stored.lastReason, status: stored.lastStatus } : read);
}

function toView(account: Account): CreatorSessionView | null {
  if (!account.creatorId) return null;
  return {
    creatorId: account.creatorId,
    accountId: account.id,
    label: account.label,
    status: account.status,
    loginInProgress: account.loginInProgress,
    sessionRejected: account.sessionRejected,
    hasStorageState: account.hasStorageState,
    connection: account.connection,
    identityState: account.identityState,
    identityLabel: account.identityLabel,
    identityHandle: account.identityHandle,
    identityName: account.identityName,
    identityUserId: account.identityUserId,
    avatarUrl: null,
    identityCheckedAt: account.identityCheckedAt,
    identityReason: publicSyncReason(account.identityReason),
    readsBlocked: account.identityState === "mismatch",
    lastCheckedAt: account.lastCheckedAt,
    lastError: publicSyncReason(account.lastError),
    proxyLabel: null,
  };
}

function getBrowserSupervisor(): BrowserSupervisor | null {
  return globalRef.__ofBrowserSupervisor__ ?? null;
}

function creatorDisplayName(state: unknown, account: Account | undefined, creatorId: string): string {
  return creatorNameFromState(state, creatorId) || account?.identityName || account?.label || creatorId;
}

export async function setCreatorPausedView(
  userId: string,
  input: { creatorId: string; paused: boolean },
): Promise<{ status: "activa" | "pausa"; version: number }> {
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) {
    throw new WorkspaceAccessError("Solo la dueña o un admin pueden desactivar o reactivar una creadora.");
  }
  const creatorId = parseCreatorId(input.creatorId);
  assertCreatorOperator(access, creatorId);
  const status = input.paused ? "pausa" : "activa";
  const sql = await getSql();
  const result = await setCreatorStatusInWorkspace((text: string, params?: unknown[]) => sql.query(text, params), {
    creatorId,
    status,
    userId: access.userId,
  });
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  rememberAccountPause(account?.id ?? creatorId, creatorId, input.paused);
  const supervisor = getBrowserSupervisor();
  if (account && supervisor) {
    if (input.paused) await supervisor.yield(account.id);
    else {
      await supervisor.clearHalt(account.id);
      await supervisor.reconcile();
    }
  }
  return { status, version: result.version };
}

export async function deleteCreatorAccountView(
  userId: string,
  input: { creatorId: string; confirmName: string },
): Promise<{ ok: true; backupDir: string }> {
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) {
    throw new WorkspaceAccessError("Solo la dueña o un admin pueden borrar una creadora.");
  }
  const creatorId = parseCreatorId(input.creatorId);
  const sql = await getSql();
  const query = (text: string, params?: unknown[]) => sql.query(text, params);
  const workspace = await readWorkspaceState(query);
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  const name = creatorDisplayName(workspace.state, account, creatorId);
  if (!confirmCreatorName(name, input.confirmName ?? "")) {
    throw new WorkspaceAccessError("Escribe el nombre de la creadora para confirmar el borrado.");
  }
  if (!creatorNameFromState(workspace.state, creatorId) && !account) {
    throw new WorkspaceAccessError("No está esa creadora.");
  }
  const config = loadCrmSessionConfig();
  const accountIds = account ? [account.id] : [];
  const backup = await backupCreatorAccount({
    dataDir: config.dataDir,
    kind: dbSource === "pglite" ? "pglite" : "postgres",
    pgliteDir: dbSource === "pglite" ? pgliteDataDir() : null,
    databaseUrl: dbSource === "pglite" ? null : process.env.DATABASE_URL ?? null,
    creatorId,
    accountIds,
    query,
    checkpoint: dbSource === "pglite" ? async () => { await sql.query("checkpoint"); } : undefined,
  });
  try {
    await setCreatorStatusInWorkspace(query, { creatorId, status: "pausa", userId: access.userId });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message !== "No está esa creadora.") throw error;
  }
  rememberAccountPause(account?.id ?? creatorId, creatorId, true);
  if (account) {
    // Esperar FUERA de la cola: si se encola waitUntilAccountIdle, ocupa el turno
    // que las lecturas en curso necesitan y el borrado bloquea hasta 180 s y falla.
    await waitUntilAccountIdle(() => sessions.readsBusy(account.id) || accountApiBusy(account.id));
    const supervisor = getBrowserSupervisor();
    if (supervisor) await supervisor.yield(account.id);
  }
  await afterDropCommitRows({
    account: account ?? null,
    drop: (accountId) => sessions.dropAccount(accountId),
    restore: (item) => sessions.restoreAccount(item),
    commit: () => sql.isolate(async (tx) => {
      const run = (text: string, params?: unknown[]) => tx.query(text, params);
      await run("begin");
      try {
        await deleteCreatorRows(run, { creatorId, accountIds, userId: access.userId, name });
        await run("commit");
      } catch (error) {
        await run("rollback").catch(() => undefined);
        throw error;
      }
    }),
  });
  if (!account) {
    const accountsFile = path.join(config.dataDir, "accounts.json");
    removeFromAccountsFile(accountsFile, accountIds);
  }
  if (accountIds.length > 0) removeAccountFiles(config.dataDir, accountIds);
  return { ok: true as const, backupDir: backup.dir };
}
