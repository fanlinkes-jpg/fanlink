import { createServerFn } from "@tanstack/react-start";
import { authMiddleware, httpStatusMessageMiddleware } from "@/lib/auth/middleware";
import { assertChatFanCardThreadLimit, type ChatFanCard } from "@/lib/chat-fan-cards";
import type { SessionStatus } from "../../server/of-sessions/types.ts";

export type { SessionStatus };
export {
  CONNECTION_LABEL,
  IDENTITY_STATE_LABEL,
  SESSION_STATUS_LABEL,
  sessionActionLabel,
} from "../../server/of-sessions/status.ts";

/** Estado de la sesión de OnlyFans de una creadora. No incluye cookies. */
export type CreatorSessionView = {
  creatorId: string;
  accountId: string;
  label: string;
  status: SessionStatus;
  loginInProgress: boolean;
  sessionRejected: boolean;
  hasStorageState: boolean;
  connection: "not_checked" | "live" | "rejected" | "inconclusive" | "login_required";
  identityState: "unavailable" | "verified" | "mismatch";
  identityLabel: string | null;
  identityHandle: string | null;
  identityName: string | null;
  identityUserId: string | null;
  avatarUrl: string | null;
  identityCheckedAt: string | null;
  identityReason: string | null;
  readsBlocked: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  proxyLabel: string | null;
};

export type ConnectCreatorInput = {
  creatorId: string;
  label: string;
  platform?: string;
};

/**
 * Lista el estado real de cada sesión ligada a una creadora.
 * La entrada del equipo (better-auth) va por authMiddleware; no es la sesión de OnlyFans.
 */
export const listCreatorSessions = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CreatorSessionView[]> => {
    // Playwright y el disco solo se cargan en el servidor.
    const { listCreatorSessionViews, timedServerFn } =
      await import("./of-sessions-runtime.server");
    return timedServerFn("listCreatorSessions", null, () => listCreatorSessionViews(context.userId));
  });

/** Cancelar el login embebido. */
export const cancelLogin = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => ({ creatorId: input.creatorId }))
  .handler(async ({ context, data }) => {
    const { cancelCreatorLogin } = await import("./of-sessions-runtime.server");
    return cancelCreatorLogin(context.userId, data);
  });

/** Pase de la vista embebida del login de OnlyFans (ficha Conectar). */
export const openLoginView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => ({ creatorId: input.creatorId }))
  .handler(async ({ context, data }) => {
    const { openLoginViewTicket } = await import("./of-sessions-runtime.server");
    return openLoginViewTicket(context.userId, data);
  });

/**
 * Abre la ventana visible de Chromium para que la dueña entre en OnlyFans.
 * Rechaza cualquier campo de contraseña o usuario.
 */
export const connectCreatorSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: ConnectCreatorInput) => input)
  .handler(async ({ context, data }): Promise<CreatorSessionView> => {
    const { connectCreator } = await import("./of-sessions-runtime.server");
    return connectCreator(context.userId, data);
  });

export type EarningKind = "total" | "subscription" | "tip" | "message" | "post" | "stream" | "referral";

export type CreatorEarningView = {
  day: string;
  kind: EarningKind;
  amountCents: number;
  currency: string;
  /** Cuándo se guardó la fila: el gráfico cubre solo hasta esa hora. */
  syncedAt?: string | null;
};

export type CreatorFanView = {
  fanKey: string;
  ofUserId: string | null;
  handle: string | null;
  displayName: string | null;
  subscribedAt: string | null;
  status: "active" | "expired";
  spentCents: number | null;
  renewAuto: boolean | null;
  expiresAt: string | null;
};

export type CreatorTransactionView = {
  txKey: string;
  occurredAt: string;
  grossCents: number;
  netCents: number | null;
  kind: "subscription" | "renewal" | "tip" | "message" | "post" | "stream" | "referral";
  fanKey: string | null;
  currency: string;
};

/** Lectura guardada de OnlyFans. `earnings` es null si quien mira no es la dueña. */
export type CreatorReadView = {
  creatorId: string;
  earningsSyncedAt: string | null;
  fansSyncedAt: string | null;
  lastReason: string | null;
  /** Chats: otra fuente que ingresos y fans. */
  chatSyncedAt?: string | null;
  chatStatus?: "idle" | "ok" | "error";
  chatReason?: string | null;
  lastAttemptAt: string | null;
  consecutiveFailures: number;
  lastStatus: "idle" | "ok" | "error";
  /** Cuenta en pausa o desactivada: no deja la cifra de la agencia en «Sin datos» ni «Parcial». */
  paused?: boolean;
  /** Espera por límite o bloqueo de OnlyFans sin pausa manual: cuenta como fallo («Parcial»). */
  waiting?: boolean;
  /** Sesión caducada o sin conexión: si no trae datos del periodo, la cifra de la agencia es «Parcial». */
  unavailable?: boolean;
  earnings: CreatorEarningView[] | null;
  fans: CreatorFanView[];
  /** Null si quien mira no es la dueña. */
  transactions: CreatorTransactionView[] | null;
};

export type CreatorReadList = {
  role: "owner" | "member";
  intervalMin: number;
  chatIntervalMin: number;
  runningCreatorIds: string[];
  creators: CreatorReadView[];
};

export type CreatorChatList = {
  runningCreatorIds: string[];
  /** `chatMessagesCount` de OnlyFans por cuenta: la cifra de Mensajes / Sin leer. Sin fila, OnlyFans no la mandó. */
  ofChatUnread?: Array<{ creatorId: string; count: number }>;
  threads: Array<{
    creatorId: string;
    threadKey: string;
    fanKey: string | null;
    fanHandle: string | null;
    fanName: string | null;
    lastMessageAt: string | null;
    excerpt: string | null;
    unread: number | null;
    lastFromFan: boolean | null;
    spentCents: number | null;
    subscribesCents: number | null;
    tipsCents: number | null;
    postsCents: number | null;
    messagesCents: number | null;
    avatarUrl: string | null;
    online: boolean | null;
    lastSeenAt?: string | null;
    subPriceCents: number | null;
    subExpiresAt: string | null;
    subStartedAt?: string | null;
    subMonths?: number | null;
    renewAuto: boolean | null;
    lists: string[] | null;
    /** `isMutedNotifications` de OnlyFans. Null si la lista no lo trajo. */
    notificationsMuted?: boolean | null;
    /** `withUser.isPerformer`: el fan es otra creadora. Null si la lista no lo trajo. */
    withCreator?: boolean | null;
  }>;
  messages: Array<{
    creatorId: string;
    threadKey: string;
    messageKey: string;
    fanKey: string | null;
    fromFan: boolean;
    body: string;
    sentAt: string;
    priceCents: number | null;
    purchased: boolean | null;
    authorId: string | null;
    authorName: string | null;
    seen: boolean | null;
    automatic: boolean | null;
    mediaCount: number | null;
    mediaSeconds: number | null;
    mediaPreview: string | null;
    media: Array<{ kind: "foto" | "video" | "audio" | null; seconds: number | null; preview: string | null; full: string | null; locked: boolean | null; priceCents: number | null; paid: boolean | null; opened: boolean | null; tags?: Array<{ name: string | null; username: string | null }> }> | null;
    liked: boolean | null;
    pinned?: boolean | null;
    bookmarked?: boolean | null;
    unsended?: boolean;
    unsendedByName?: string | null;
    unsendedAt?: string | null;
    replyBody: string | null;
    eventKind: "compra" | "propina" | null;
    eventCents: number | null;
  }>;
  meta: Array<{
    creatorId: string;
    syncedAt: string | null;
    status: "idle" | "ok" | "error";
    reason: string | null;
  }>;
  pending: Array<{
    id: string;
    creatorId: string;
    threadKey: string | null;
    body: string;
    scheduledAt: string | null;
    authorName: string | null;
    authorId: string | null;
    priceCents: number | null;
    vault: Array<{ id: string; name: string }>;
    status: "pending" | "error" | "sending";
    stale: boolean;
    errorReason: string | null;
    dedupeKey: string | null;
    matchedMessageKey?: string | null;
    createdAt?: string | null;
    claimedAt?: string | null;
  }>;
  notes: Array<{
    creatorId: string;
    fanKey: string;
    body: string;
    authorId: string;
    authorName: string | null;
    updatedAt: string;
  }>;
  /** Favorito, avisos silenciados y fijado por fan. Solo del CRM. */
  flags: Array<{ creatorId: string; fanKey: string; favorite: boolean; muted: boolean; pinnedAt: string | null }>;
  profiles: Array<{
    creatorId: string;
    fanKey: string;
    nickname: string | null;
    birthday: string | null;
    timezone: string | null;
    source: string | null;
    salaryCents: number | null;
    lastPayDate: string | null;
  }>;
  accounts: Array<{
    creatorId: string;
    sessionRejected: boolean;
    connection: "not_checked" | "live" | "rejected" | "inconclusive" | "login_required";
    hasStorageState: boolean;
    loginInProgress: boolean;
    status: "active" | "expired" | "pending_login";
  }>;
  sessionNotices: string[];
};

export const listCreatorReads = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { scope?: "dashboard" | "chat" } | undefined) => input ?? {})
  .handler(async ({ context, data }): Promise<CreatorReadList> => {
    const { listCreatorReadViews } = await import("./of-sessions-runtime.server");
    // El rol decide el alcance. Un chatter que pida "chat" no sale de sus cuentas.
    return listCreatorReadViews(context.userId, data.scope);
  });

export const listChatFanCards = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { threads?: Array<{ creatorId: string; fanKey: string }> } | undefined) => {
    const threads = input?.threads ?? [];
    assertChatFanCardThreadLimit(threads.length);
    return { threads };
  })
  .handler(async ({ context, data }): Promise<{ fans: ChatFanCard[] }> => {
    const { listChatFanCardViews, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("listChatFanCards", null, () => listChatFanCardViews(context.userId, data.threads));
  });

export const setSyncInterval = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { minutes: number; chatMinutes?: number }) => input)
  .handler(async ({ context, data }): Promise<{ intervalMin: number; chatIntervalMin: number }> => {
    const { setSyncIntervalView } = await import("./of-sessions-runtime.server");
    return setSyncIntervalView(context.userId, data.minutes, data.chatMinutes);
  });

export const listCreatorChats = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { open?: { creatorId: string; threadKey: string } | null } | undefined) => ({
    open: input?.open && typeof input.open.creatorId === "string" && typeof input.open.threadKey === "string"
      ? { creatorId: input.open.creatorId.slice(0, 80), threadKey: input.open.threadKey.slice(0, 80) }
      : null,
  }))
  .handler(async ({ context, data }): Promise<CreatorChatList> => {
    const { listCreatorChatViews, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("listCreatorChats", data.open?.creatorId, () => listCreatorChatViews(context.userId, data.open));
  });

/** Contadores de no leídos para la columna de creadoras y el menú. Sin hilos ni mensajes. */
export const listChatCounters = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ threads: Array<{ creatorId: string; unread: number }>; ofChatUnread: Array<{ creatorId: string; count: number }> }> => {
    const { listChatCounterViews, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("listChatCounters", null, () => listChatCounterViews(context.userId));
  });

export const syncCreatorChats = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => input)
  .handler(async ({ context, data }): Promise<void> => {
    const { syncCreatorChatView } = await import("./of-sessions-runtime.server");
    await syncCreatorChatView(context.userId, data.creatorId);
  });

export type TeamMetricView = {
  userId: string;
  name: string;
  grossCents: number | null;
  ppvSent: number | null;
  ppvBought: number | null;
  firstReplyMinutes: number | null;
  threads: number | null;
};

export type DashboardView = {
  role: "owner" | "member";
  dayGrossCents: number | null;
  monthGrossCents: number | null;
  dayGrossPartial: boolean;
  monthGrossPartial: boolean;
  activeFans: number | null;
  alerts: Array<{ kind: "session" | "sync" | "whale" | "drop" | "proxy"; text: string }>;
};

export const setCreatorProxy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; label?: string; proxy: { server: string; username?: string; password?: string } | null }) => input)
  .handler(async ({ context, data }): Promise<CreatorSessionView> => {
    const { setCreatorProxy: save } = await import("./of-sessions-runtime.server");
    return save(context.userId, data.creatorId, data.proxy, data.label);
  });


export const ensureCreatorOfSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; label?: string }) => input)
  .handler(async ({ context, data }): Promise<CreatorSessionView> => {
    const { ensureCreatorOfSession: ensure } = await import("./of-sessions-runtime.server");
    return ensure(context.userId, data.creatorId, data.label);
  });

export const assignCreatorDedicatedProxy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; label?: string }) => input)
  .handler(async ({ context, data }): Promise<CreatorSessionView> => {
    const { assignCreatorDedicatedProxy: assign } = await import("./of-sessions-runtime.server");
    return assign(context.userId, data.creatorId, data.label);
  });

export const setCreatorPaused = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; paused: boolean }) => input)
  .handler(async ({ context, data }): Promise<{ status: "activa" | "pausa"; version: number }> => {
    const { setCreatorPausedView } = await import("./of-sessions-runtime.server");
    return setCreatorPausedView(context.userId, data);
  });

export const deleteCreatorAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; confirmName: string }) => input)
  .handler(async ({ context, data }): Promise<{ ok: true; backupDir: string }> => {
    const { deleteCreatorAccountView } = await import("./of-sessions-runtime.server");
    return deleteCreatorAccountView(context.userId, data);
  });

export const listDashboard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<DashboardView> => {
    const { listDashboardView } = await import("./of-sessions-runtime.server");
    return listDashboardView(context.userId);
  });

export const saveFanNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanKey: string; body: string }) => input)
  .handler(async ({ context, data }) => {
    const { saveFanNoteView } = await import("./of-sessions-runtime.server");
    return saveFanNoteView(context.userId, data);
  });

export const saveFanProfile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: {
    creatorId: string;
    fanKey: string;
    nickname: string | null;
    birthday: string | null;
    timezone: string | null;
    source: string | null;
    salaryCents: number | null;
    lastPayDate: string | null;
  }) => input)
  .handler(async ({ context, data }) => {
    const { saveFanProfileView } = await import("./of-sessions-runtime.server");
    return saveFanProfileView(context.userId, data);
  });

export const saveFanFlag = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanKey: string; patch: { favorite?: boolean; muted?: boolean; pinned?: boolean } }) => input)
  .handler(async ({ context, data }) => {
    const { saveFanFlagView } = await import("./of-sessions-runtime.server");
    return saveFanFlagView(context.userId, data);
  });

export const chatSendAccess = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ creatorIds: string[] }> => {
    const { chatSendAccessView } = await import("./of-sessions-runtime.server");
    return chatSendAccessView(context.userId);
  });

export const readVisibleFanSpend = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanIds: string[]; cardIds?: string[] }) => input)
  .handler(async ({ context, data }): Promise<{ byFan: Record<string, number | null>; retryAfterMs: number; blocked: boolean }> => {
    const { readVisibleFanSpendView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("readVisibleFanSpend", data.creatorId, () => readVisibleFanSpendView(context.userId, data));
  });

export const markChatOpened = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKey: string }) => input)
  .handler(async ({ context, data }): Promise<{ marked: boolean }> => {
    const { markChatOpenedView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("markChatOpened", data.creatorId, () => markChatOpenedView(context.userId, data));
  });

/**
 * «Marcar todo como leído» de una creadora (menú de la lista de chats). Escritura real en OnlyFans.
 * `reason` es un texto para el chatter cuando `ok` es false. Sin probar contra OnlyFans.
 */
export const markAllChatsRead = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => ({ creatorId: String(input.creatorId ?? "").slice(0, 80) }))
  .handler(async ({ context, data }): Promise<{ ok: boolean; marked: number; reason: string | null }> => {
    const { markAllChatsReadView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("markAllChatsRead", data.creatorId, () => markAllChatsReadView(context.userId, data));
  });

/** Marca como leídos los chats elegidos con «Seleccionar». Máximo 50 por vez. `reason` es un texto para el chatter. */
export const markChatsRead = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKeys: string[] }) => ({
    creatorId: String(input.creatorId ?? "").slice(0, 80),
    threadKeys: (Array.isArray(input.threadKeys) ? input.threadKeys : []).filter((key) => typeof key === "string").slice(0, 100).map((key) => key.slice(0, 80)),
  }))
  .handler(async ({ context, data }): Promise<{ ok: boolean; marked: number; reason: string | null }> => {
    const { markChatsReadView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("markChatsRead", data.creatorId, () => markChatsReadView(context.userId, data));
  });

export const readFanPurchases = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKey: string }) => input)
  .handler(async ({ context, data }) => {
    const { getSql } = await import("@/lib/db");
    const { ensureStaff } = await import("@/lib/workspace-store");
    const { DEV_USER_ID, authConfigured } = await import("@/lib/auth/verify.server");
    const { canReadCreatorNotifications } = await import("@/lib/notifications");
    const { emptyFanPurchases, fanPurchaseSeries } = await import("../../server/of-sessions/sync/fan-purchases.ts");
    const sql = await getSql();
    const devMode = !authConfigured && context.userId === DEV_USER_ID;
    const access = await ensureStaff(sql, context.userId, devMode);
    if (!canReadCreatorNotifications(access, data.creatorId)) return emptyFanPurchases();
    return fanPurchaseSeries(sql, data.creatorId, data.threadKey);
  });

export const loadOlderMessages = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKey: string }) => input)
  .handler(async ({ context, data }): Promise<{ ok: boolean; hasMore: boolean; retryAfterMs: number }> => {
    const { loadOlderMessagesView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("loadOlderMessages", data.creatorId, () => loadOlderMessagesView(context.userId, data));
  });

/** Al abrir un hilo: pide a OnlyFans su página más reciente y la guarda. Solo lectura. */
export const refreshOpenThread = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKey: string; first?: boolean }) => input)
  .handler(async ({ context, data }): Promise<{ ok: boolean; saved: number; retryAfterMs: number; changedAt: number | null; gap: boolean }> => {
    const { refreshOpenThreadView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("refreshOpenThread", data.creatorId, () => refreshOpenThreadView(context.userId, data));
  });

export const readThreadHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKey: string }) => input)
  .handler(async ({ context, data }) => {
    const { readThreadHistoryView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("readThreadHistory", data.creatorId, () => readThreadHistoryView(context.userId, data));
  });

export const loadMoreChats = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => input)
  .handler(async ({ context, data }) => {
    const { loadMoreChatsView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("loadMoreChats", data.creatorId, () => loadMoreChatsView(context.userId, data));
  });

export const searchCreatorChats = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; query: string }) => ({
    creatorId: input.creatorId.slice(0, 80),
    query: input.query.slice(0, 30),
  }))
  .handler(async ({ context, data }) => {
    const { searchChatsView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("searchCreatorChats", data.creatorId, () => searchChatsView(context.userId, data));
  });

export const readChatVault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKey: string; listId?: string; offset?: number; refresh?: boolean; purpose?: "chat" | "masivo" }) => input)
  .handler(async ({ context, data }) => {
    const { readChatVaultView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("readChatVault", data.creatorId, () => readChatVaultView(context.userId, data));
  });

export const listOnlineFans = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => input)
  .handler(async ({ context, data }) => {
    const { listOnlineFansView, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("listOnlineFans", data.creatorId, () => listOnlineFansView(context.userId, data));
  });

export const broadcastOnlineFans = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanKeys: string[]; text: string; priceCents: number | null; vaultItemIds?: string[]; batchId: string }) => {
    if (!Array.isArray(input.fanKeys) || typeof input.batchId !== "string" || typeof input.text !== "string") {
      throw new Error("Sin datos");
    }
    return input;
  })
  .handler(async ({ context, data }) => {
    const { broadcastOnlineFansView } = await import("./of-sessions-runtime.server");
    return broadcastOnlineFansView(context.userId, data);
  });

export const cancelOnlineBroadcast = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; batchId: string }) => input)
  .handler(async ({ context, data }) => {
    const { cancelOnlineBroadcastView } = await import("./of-sessions-runtime.server");
    return cancelOnlineBroadcastView(context.userId, data);
  });

export const runFanChatMenu = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanKey: string; request: unknown }) => input)
  .handler(async ({ context, data }) => {
    const { runFanChatMenuView } = await import("./of-sessions-runtime.server");
    return runFanChatMenuView(context.userId, data);
  });

export const runChatMessageAction = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; threadKey: string; request: unknown }) => input)
  .handler(async ({ context, data }) => {
    const { runChatMessageActionView } = await import("./of-sessions-runtime.server");
    return runChatMessageActionView(context.userId, data);
  });

export const listChatMessageReportReasons = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => input)
  .handler(async ({ context, data }) => {
    const { listMessageReportReasonsView } = await import("./of-sessions-runtime.server");
    const listed = await listMessageReportReasonsView(context.userId, data);
    return { ok: listed.ok, reason: listed.reason, reasons: listed.reasons };
  });

export const queryVaultMirror = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanKey: string | null; chatterId?: string | null; query?: unknown; remember?: boolean; listText?: string }) => input)
  .handler(async ({ context, data }) => {
    const { queryVaultMirrorView } = await import("./vault-runtime.server");
    return queryVaultMirrorView(context.userId, data);
  });

export const openLiveView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; section?: string; page?: string | null; threadKey?: string; fanKey?: string | null }) => ({
    creatorId: input.creatorId,
    section: input.section,
    page: input.page ?? null,
    threadKey: input.threadKey,
    fanKey: input.fanKey ?? null,
  }))
  .handler(async ({ context, data }) => {
    const { openLiveViewTicket } = await import("./of-sessions-runtime.server");
    return openLiveViewTicket(context.userId, data);
  });

export const sendChatMessage = createServerFn({ method: "POST" })
  .middleware([httpStatusMessageMiddleware, authMiddleware])
  .validator((input: {
    creatorId: string;
    fanKey: string | null;
    threadKey: string | null;
    body: string;
    priceCents: number | null;
    vaultItemIds?: string[];
    previewIds?: string[];
    tagHandle?: string | null;
    clientId?: string;
    replyToMessageId?: string | null;
  }) => input)
  .handler(async ({ context, data }) => {
    const { sendChatMessageView, rejectedChatSend, timedServerFn } = await import("./of-sessions-runtime.server");
    return timedServerFn("sendChatMessage", data.creatorId, async () => {
      try {
        return await sendChatMessageView(context.userId, data);
      } catch (error) {
        const rejected = rejectedChatSend(error);
        if (rejected) return rejected;
        throw error;
      }
    });
  });

export const discardChatOutbound = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { clientId: string }) => input)
  .handler(async ({ context, data }) => {
    const { discardChatOutboundView } = await import("./of-sessions-runtime.server");
    return discardChatOutboundView(context.userId, data);
  });

export const resolveOnlineOutbound = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; outcome: "sent" | "error" }) => input)
  .handler(async ({ context, data }) => {
    const { resolveOnlineOutboundView } = await import("./of-sessions-runtime.server");
    return resolveOnlineOutboundView(context.userId, data);
  });

export const reviewChatOutbound = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { clientId: string }) => input)
  .handler(async ({ context, data }) => {
    const { reviewChatOutboundView } = await import("./of-sessions-runtime.server");
    return reviewChatOutboundView(context.userId, data);
  });

export const recordChatOutbound = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanKey: string | null; threadKey: string | null; body: string; priceCents: number | null; ofMessageKey: string | null; scheduledAt?: string | null }) => input)
  .handler(async ({ context, data }) => {
    const { recordChatOutboundView } = await import("./of-sessions-runtime.server");
    return recordChatOutboundView(context.userId, data);
  });

export const listTeamMetrics = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<TeamMetricView[]> => {
    const { listTeamMetricViews } = await import("./of-sessions-runtime.server");
    return listTeamMetricViews(context.userId);
  });

export const syncCreatorRead = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => input)
  .handler(async ({ context, data }): Promise<CreatorReadView> => {
    const { syncCreatorReadView } = await import("./of-sessions-runtime.server");
    return syncCreatorReadView(context.userId, data.creatorId);
  });

export const checkCreatorSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => input)
  .handler(async ({ context, data }): Promise<CreatorSessionView> => {
    const { inspectCreatorSession } = await import("./of-sessions-runtime.server");
    return inspectCreatorSession(context.userId, data.creatorId);
  });

export type { DashboardInsightsView } from "../../server/of-sessions/metrics/insights-view.ts";

/** Configuración del informe por creadora (métricas activas y orden) de la persona que entra. */
export const getCreatorReportPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { readCreatorReportPrefs } = await import("./of-sessions-runtime.server");
    return readCreatorReportPrefs(context.userId);
  });

export const saveCreatorReportPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { order?: unknown; on?: unknown } | undefined) => input ?? {})
  .handler(async ({ context, data }) => {
    const { writeCreatorReportPrefs } = await import("./of-sessions-runtime.server");
    return writeCreatorReportPrefs(context.userId, data);
  });

export type { MessageDashboardView, MessageQuery } from "./message-dashboard";

/** Dashboard de mensajes: solo lectura de los chats sincronizados. El servidor recorta por permisos. */
export const getMessageDashboard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: Record<string, unknown> | undefined) => input ?? {})
  .handler(async ({ context, data }) => {
    const { getMessageDashboardView } = await import("./of-sessions-runtime.server");
    return getMessageDashboardView(context.userId, data);
  });

export const getDashboardInsights = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { from?: string | null; to?: string | null; creatorId?: string | null; tag?: string | null; basis?: string | null; granularity?: string | null } | undefined) => input ?? {})
  .handler(async ({ context, data }) => {
    const { getDashboardInsightsView } = await import("./of-sessions-runtime.server");
    return getDashboardInsightsView(context.userId, data);
  });
