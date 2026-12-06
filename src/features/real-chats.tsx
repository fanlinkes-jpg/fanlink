import { initialOf } from "@/lib/initial";
import { copyText, fanChatUrl, fanProfileUrl } from "@/lib/fan-links";
import { toast } from "sonner";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { isMobileChat, measureSafeAreaBottom, visibleSafeAreaBottom, visualViewportBox } from "@/lib/mobile-thread";
import { AtSign, Gift, Bell, Check, CheckCheck, ChevronLeft, ChevronRight, Clock, DollarSign, FolderOpen, ImagePlus, Languages, Lock, RefreshCw, ScrollText, Send, Type, BellOff, EllipsisVertical, Images, Info, Pin, Search, Star, StickyNote, Pencil, Undo2 } from "lucide-react";
import { broadcastOnlineFans, cancelOnlineBroadcast, chatSendAccess, discardChatOutbound, listChatMessageReportReasons, listCreatorChats, listOnlineFans, loadMoreChats, searchCreatorChats, loadOlderMessages, markChatOpened, readChatVault, readFanPurchases, readThreadHistory, readVisibleFanSpend, refreshOpenThread, recordChatOutbound, resolveOnlineOutbound, reviewChatOutbound, runChatMessageAction, runFanChatMenu, saveFanFlag, saveFanNote, saveFanProfile, syncCreatorChats, type CreatorChatList } from "@/lib/of-sessions";
import { openThreadGapBanner } from "../../server/of-sessions/sync/open-thread-banner.ts";
import { OnlineFansPanel, type OnlineBroadcastPayload } from "@/features/online-fans-panel";
import type { OnlineFanRow } from "@/lib/online-fan-row";
import { applyFlagOverrides, flagKey, patchedFlag } from "../../server/of-sessions/sync/fan-flags.ts";
import { ChatGalleryPanel } from "@/features/chat-gallery-panel";
import { ChatFindBar } from "@/features/chat-find-bar";
import { ChatListSearch } from "@/features/chat-list-search";
import { findMessages, highlightParts, stepMatch } from "@/lib/chat-find";
import { canSearchChatsOnOnlyFans, filterChatFans, mergeChatSearchHits, searchResponseCurrent } from "@/lib/chat-list-search";
import { unreadChatRow } from "../../server/of-sessions/sync/unread-chats.ts";
import { inboxPillCounts, matchesInboxPill, tipThreads, type InboxPill } from "../../server/of-sessions/sync/chat-pills.ts";
import { accountFigure, everyAccountBlocked, SESSION_EXPIRED_LABEL } from "../../server/of-sessions/sync/session-link.ts";
import { ensureNoticeTab, listCreatorNotifications, markCreatorNotificationsRead, type NotificationListItem } from "@/lib/of-notifications";
import { NOTIFICATION_TABS, TAB_LABEL, notesForCreator, notesResponseApplies, noticeFace, notificationReplyLine, notificationOpensChat, panelNoticeRows, tabOf, type NotificationCounts, type NotificationTab } from "@/lib/notifications";
import { NotificationFanCard } from "@/features/notification-card";
import { playAlertSound } from "@/lib/alert-sound";
import { ALERT_PREFS_KEY, parseAlertPrefs } from "@/lib/live-alerts";
import { emptyChatAlertSnapshot, incomingFanMessageAlertIds } from "@/lib/chat-message-alert";
import { PurchaseMessageDialog } from "@/features/purchase-message-dialog";
import { purchaseComposeDraft } from "@/lib/purchase-detail";
import { useCrm, type VaultItem } from "@/lib/crm";
import { canManageOfSessions } from "@/lib/access-policy";
import { chatSyncLabel, headerSyncLabel, type ChatSyncInput } from "@/lib/chat-sync-label";
import { sessionErrorText } from "@/lib/use-creator-sessions";
import { inboxCreators, inboxThreadList, readInboxCreator, resolveInboxCreator, rowsForCreator, writeInboxCreator } from "@/lib/inbox-scope";
import { useCreatorNoticeBadges } from "@/lib/use-creator-notice-badges";
import { setAutoTranslate, useAutoTranslate, useComposerLanguage, useTranslateMode } from "@/lib/ui-prefs";
import { ComposerTranslation, MessageTranslateButton, TranslateNotice, TranslateSpinner } from "@/features/translate-ui";
import { useFanLanguage, useTranslated, useTranslatorSupport } from "@/lib/use-translator";
import { translateNotice } from "@/lib/translator";
import { SfwMedia } from "@/components/sfw-media";
import { fanListedOnline, fanShowsOnline, lastSeenLabel, showOnlineDot } from "@/lib/online-dot";
import { acceptedVaultPieces, chatVaultCreator, chatVaultOnThreadChange, mergeVaultPage, vaultFolderOnAccountChange, vaultLoadAllowed, vaultReadApplies } from "@/lib/vault-load";
import { VAULT_FOLDER_READ_ERROR } from "@/lib/vault-folder-label";
import { clearOpenThread, peekOpenThread } from "@/lib/open-thread";
import { useChatFanCards } from "@/lib/use-chat-fan-cards";
import { createRefreshCoalescer, shouldPaintChatList } from "@/lib/refresh-coalescer";
import { forgetSpendAsks, planCreatorSpendAsk, rememberSpendAsks, resetSpendAsksOnCreatorChange } from "@/lib/spend-ask";
import { chatFanCardFor, fanCardTransactions } from "@/lib/chat-fan-cards";
import { FanInsights } from "@/features/fan-insights";
import { mergePpvSources } from "@/lib/ppv-timeline";
import { MessagePriceDialog } from "@/features/message-price-dialog";
import { fillFanTokens, hasFanTokens } from "@/lib/fan-name";
import { FULL_EMOJIS, QUICK_EMOJIS, TEXT_COLORS, authorLabel, matchScripts, mentionToken, ppvSendProblem, slashQuery, vaultOfferFlagsAfterPrice, wrapSelection } from "@/lib/composer-tools";
import { REAL_SEND_OFF_REASON } from "@/lib/chat-send-session";
import { confirmedMatches, pendingForThread, unmatchedPending } from "@/lib/pending-thread";
import { chatSendSession } from "@/lib/chat-send-session";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import {
  bubbleCaption,
  draftFromPending,
  draftFromRejected,
  holdsForUser,
  pendingBesideLocal,
  pendingBubbleActions,
  pendingCaption,
  reconcileBubbles,
  type OutboundSend,
} from "@/lib/send-queue";
import { spendTone } from "@/lib/spend-tiers";
import { rowSpendCents } from "@/lib/row-spend";
import { FanSpendLabel } from "@/lib/fan-spend-label";
import { useInboxSelection } from "@/lib/inbox-selection";
import { useStickToBottom } from "@/features/use-stick-to-bottom";
import { MessageMedia, type MessageSlide } from "@/features/message-media";
import { bubbleBlocks, bubbleText, mediaTags, pricePill, readState, tagLine, tipOf } from "@/lib/chat-bubble";
import { withDateSeparators } from "@/lib/chat-dates";
import { MessageActionMenu, MessageReplyQuote, MessageReportDialog, MessageUnsendDialog, ReplyComposeBar } from "@/features/message-action-menu";
import { replyBarTitle, replyQuoteText, type MessageMenuAction, type ReplyTarget } from "@/lib/message-actions";
import { mergeHistoryMessages, rememberThreadMessages } from "@/lib/chat-history";
import { vaultMediaSrc, vaultPieceName } from "@/lib/chat-media";
import { VaultBrowser } from "@/features/vault-browser";
import { VaultModalFrame } from "@/features/vault-modal-frame";
import { VaultOfferThumb } from "@/features/vault-offer-thumb";

const CLOCK_FORMAT = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/Madrid" });

function madridClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(11, 16);
  return CLOCK_FORMAT.format(date);
}

type NoteRow = NotificationListItem & { creatorId: string };

type SearchHitRow = CreatorChatList["threads"][number];

/** Fila de bandeja para un hit de OnlyFans que no estaba cargado. Lo que la búsqueda no trae queda en null. */
function threadFromSearchHit(hit: {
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
}): SearchHitRow {
  return {
    creatorId: hit.creatorId,
    threadKey: hit.threadKey,
    fanKey: hit.fanKey,
    fanHandle: hit.fanHandle,
    fanName: hit.fanName,
    lastMessageAt: hit.lastMessageAt,
    excerpt: hit.excerpt,
    unread: hit.unread,
    lastFromFan: null,
    spentCents: hit.spentCents,
    subscribesCents: null,
    tipsCents: null,
    postsCents: null,
    messagesCents: null,
    avatarUrl: hit.avatarUrl,
    online: hit.online,
    lastSeenAt: hit.lastSeenAt,
    subPriceCents: null,
    subExpiresAt: null,
    renewAuto: null,
    lists: null,
  };
}

function panelNotes(rows: NoteRow[] | null, creatorId: string | null, tab: NotificationTab): NoteRow[] {
  return panelNoticeRows(rows ?? [], creatorId, tab);
}

function noteKey(item: { creatorId: string; key: string }): string {
  return `${item.creatorId}:${item.key}`;
}

function noteBadge(counts: NotificationCounts | null, tab: NotificationTab): string {
  if (counts == null) return "";
  const value = counts[tab];
  if (value == null) return " · Sin datos";
  return value <= 0 ? "" : ` ${value}`;
}

function NoteTabRow({
  filter,
  counts,
  onSelect,
}: {
  filter: NotificationTab;
  counts: NotificationCounts | null;
  onSelect: (id: NotificationTab) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = () => {
    const node = scroller.current;
    if (!node) return;
    setEdges({
      left: node.scrollLeft > 4,
      right: node.scrollLeft + node.clientWidth < node.scrollWidth - 4,
    });
  };
  useLayoutEffect(() => {
    measure();
  }, [counts]);
  const nudge = (direction: -1 | 1) => {
    scroller.current?.scrollBy({ left: direction * 180, behavior: "smooth" });
  };
  return (
    <div className="relative">
      {edges.left ? (
        <>
          <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-white to-transparent" />
          <button type="button" aria-label="Pestañas anteriores" className="absolute top-0 left-0 z-20 grid h-8 w-8 place-items-center text-[#3c4456]" onClick={() => nudge(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </button>
        </>
      ) : null}
      <div ref={scroller} onScroll={measure} className="flex gap-2 overflow-x-auto px-10 pb-3 [scrollbar-width:none]">
        {NOTIFICATION_TABS.map((id) => {
          const on = filter === id;
          return (
            <button key={id} type="button" onClick={() => onSelect(id)} className={`shrink-0 rounded-full px-3 py-1.5 text-sm whitespace-nowrap ${on ? "bg-[#e7f3ff] text-[#1890d4]" : "bg-[#f2f3f5] text-[#3c4456]"}`}>
              {TAB_LABEL[id]}{noteBadge(counts, id)}
            </button>
          );
        })}
      </div>
      {edges.right ? (
        <>
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-white to-transparent" />
          <button type="button" aria-label="Pestañas siguientes" className="absolute top-0 right-0 z-20 grid h-8 w-8 place-items-center text-[#3c4456]" onClick={() => nudge(1)}>
            <ChevronRight className="h-4 w-4" />
          </button>
        </>
      ) : null}
    </div>
  );
}

/** Confirmación antes de tocar algo en OnlyFans. `danger` pinta el botón en rojo (bloquear, restringir, denunciar). */
function ConfirmModal({ title, text, confirm, danger, busy, error, onCancel, onConfirm }: { title: string; text: string; confirm: string; danger?: boolean; busy: boolean; error: string | null; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl">
        <h3 className="text-sm font-semibold text-[#1d2433]">{title}</h3>
        <p className="mt-2 text-sm text-[#6d7585]">{text}</p>
        {error ? <p className="mt-2 text-xs text-[#b42318]">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" disabled={busy} className="rounded-lg px-3 py-1.5 text-sm text-[#6d7585] hover:bg-[#f1f4fa] disabled:opacity-50" onClick={onCancel}>Cancelar</button>
          <button type="button" disabled={busy} className={`rounded-lg px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 ${danger ? "bg-[#d92d20] hover:bg-[#b42318]" : "bg-[#3b6cff] hover:bg-[#2456c7]"}`} onClick={onConfirm}>{busy ? "Enviando…" : confirm}</button>
        </div>
      </div>
    </div>
  );
}

function FanLink({ item, href, copied, onCopy }: { item: string; href: string | null; copied: boolean; onCopy: (href: string) => void }) {
  return (
    <button
      type="button"
      disabled={!href}
      className="block w-full px-4 py-3 text-left hover:bg-[#f4f7ff] disabled:text-[#b0b6c0]"
      onClick={() => {
        if (href) onCopy(href);
      }}
    >
      {copied ? "Copiado" : item}
    </button>
  );
}

/** Mientras un hilo sigue abierto y visible, se vuelve a pedir su página reciente. El servidor limita a una cada 15 s por hilo (entre todas las pestañas) y FANLINK_OPEN_THREAD_REFRESH=0 lo apaga. */
const OPEN_THREAD_REFRESH_MS = 45_000;
const CHAT_MARKS_KEY = "fanlink.chat.marks";

function readChatMarks(): { hidden: string[]; muted: string[] } {
  if (typeof localStorage === "undefined") return { hidden: [], muted: [] };
  try {
    const parsed = JSON.parse(localStorage.getItem(CHAT_MARKS_KEY) ?? "") as { hidden?: unknown; muted?: unknown };
    const list = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    return { hidden: list(parsed.hidden), muted: list(parsed.muted) };
  } catch {
    return { hidden: [], muted: [] };
  }
}

function keepThread<T extends { messageKey: string; sentAt: string }>(
  current: Record<string, { done: boolean; messages: T[] }>,
  key: string,
  incoming: readonly T[],
  done: boolean | null,
): Record<string, { done: boolean; messages: T[] }> {
  const prev = current[key];
  const remembered = rememberThreadMessages(prev?.messages ?? [], incoming);
  const nextDone = done == null ? prev?.done === true : done;
  if (prev && !remembered.changed && prev.done === nextDone) return current;
  return { ...current, [key]: { done: nextDone, messages: remembered.messages } };
}

function threadMark(creatorId: string, threadKey: string): string {
  return `${creatorId}:${threadKey}`;
}

function messageActionToast(action: MessageMenuAction): string {
  if (action === "like") return "Me gusta enviado a OnlyFans.";
  if (action === "unlike") return "Me gusta quitado en OnlyFans.";
  if (action === "unsend") return "Mensaje anulado en OnlyFans.";
  if (action === "pin") return "Mensaje anclado en OnlyFans.";
  if (action === "unpin") return "Mensaje desanclado en OnlyFans.";
  if (action === "bookmark") return "Marcador guardado en OnlyFans.";
  if (action === "unbookmark") return "Marcador eliminado en OnlyFans.";
  if (action === "hide") return "Mensaje ocultado en OnlyFans.";
  if (action === "report") return "Reporte enviado a OnlyFans.";
  return "Hecho.";
}

function ThreadMessage({ message, find, watermark, fanLanguage = null, menuBusy, onMenuAction }: { watermark?: string | null; fanLanguage?: string | null; message: {
  creatorId: string;
  threadKey: string;
  messageKey: string;
  fromFan: boolean;
  body: string;
  authorName: string | null;
  automatic: boolean | null;
  mediaCount: number | null;
  media: Array<{ kind: "foto" | "video" | "audio" | null; locked?: boolean | null; seconds?: number | null; tags?: Array<{ name: string | null; username: string | null }> | null }> | null;
  priceCents: number | null;
  purchased: boolean | null;
  sentAt?: string;
  seen?: boolean | null;
  liked?: boolean | null;
  pinned?: boolean | null;
  bookmarked?: boolean | null;
  unsended?: boolean | null;
  unsendedByName?: string | null;
  unsendedAt?: string | null;
  replyBody?: string | null;
  fanKey?: string | null;
}; find?: { query: string; active: boolean; flash: boolean }; menuBusy?: boolean; onMenuAction?: (action: MessageMenuAction) => void }) {
  const media = message.media ?? [];
  const hasMedia = (message.mediaCount ?? 0) > 0 || media.length > 0;
  const messageLocked = message.purchased === true
    ? false
    : message.priceCents != null && message.priceCents > 0 && message.purchased === false;
  const slideLocked = (slide: { locked?: boolean | null }) => message.purchased === true ? false : messageLocked || slide.locked === true;
  const slides: MessageSlide[] = media.length === 0
    ? (hasMedia ? [{ index: 0, kind: "video", locked: messageLocked, seconds: null }] : [])
    : media.map((slide, index) => ({ index, kind: slide.kind, locked: slideLocked(slide), seconds: slide.seconds ?? null }));
  const layout = bubbleBlocks({
    mediaCount: slides.length,
    priceCents: message.priceCents,
    body: message.body,
  });
  const who = message.fromFan ? "" : message.authorName ? authorLabel(message.authorName, false) : authorLabel(null, message.automatic);
  const pill = pricePill(message);
  const tip = tipOf(message);
  const tags = tagLine(mediaTags(message.media));
  const text = bubbleText(message.body, slides.length > 0 || pill != null);
  const when = message.sentAt ? madridClock(message.sentAt) : "";
  const read = readState(message);
  const marked = (value: string) => find && find.query
    ? highlightParts(value, find.query).map((part, index) => part.hit ? <mark key={index} className="rounded bg-[#ffe58f] px-0.5">{part.text}</mark> : <span key={index}>{part.text}</span>)
    : value;
  const hasBubble = slides.length > 0 || message.body || pill != null || tip != null;
  // Con autor, la hora, el doble check y el nombre van debajo de la burbuja, como en Infloww.
  const caption = !message.fromFan && Boolean(message.authorName?.trim());
  const footer = pill != null || (!caption && Boolean(who || when || read != null));
  const auto = useAutoTranslate();
  const mode = useTranslateMode();
  const target = useComposerLanguage();
  const supported = useTranslatorSupport();
  const [override, setOverride] = useState<"on" | "off" | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const parts = [...(text.title ? [text.title] : []), ...text.paragraphs];
  const translatable = message.fromFan && parts.length > 0;
  const active = translatable && (override ? override === "on" : auto);
  const translated = useTranslated({ texts: parts, enabled: active && supported, target, fallbackSource: fanLanguage });
  const done = active && translated.state === "done" && !translated.same ? translated : null;
  const replaced = done && mode === "replace" && !showOriginal;
  const shown = replaced
    ? { title: text.title ? done.texts[0] ?? null : null, paragraphs: done.texts.slice(text.title ? 1 : 0) }
    : text;
  return (
    <li data-message-id={message.messageKey} className={`${message.fromFan ? "" : "text-right"} `} data-layout={layout.layout} data-automatic={message.automatic ? "1" : "0"} data-unsended={message.unsended ? "1" : undefined}>
      <div className={`group relative inline-flex max-w-full items-start gap-1 ${message.fromFan ? "" : "flex-row-reverse"}`}>
      {hasBubble ? (
      <div className={`inline-flex min-w-0 flex-col overflow-hidden rounded-[22px] text-left text-[15px] leading-relaxed text-[#1d2433] shadow-[0_1px_3px_rgba(29,36,51,0.08),0_6px_18px_-8px_rgba(29,36,51,0.12)] ${tip ? "min-w-[260px] max-w-[300px]" : slides.length > 0 ? "w-[70%] max-w-[380px]" : "max-w-[70%]"} ${message.unsended ? "border border-dashed border-[#b9c6e4] bg-[#f5f7fc] text-[#5b6478] shadow-none" : tip ? "border border-[#dcd3ff] bg-[linear-gradient(160deg,#ffffff_0%,#f5f2ff_55%,#eef2ff_100%)] shadow-[0_10px_28px_-14px_rgba(91,76,255,0.45)]" : message.fromFan ? "border border-[#eceff5] bg-white" : "bg-[#e3edff]"} ${find?.active || find?.flash ? "ring-2 ring-[#ffb020] ring-offset-2" : ""}`}>
        <div className={message.unsended ? "flex flex-col opacity-75 saturate-[.55]" : "contents"} data-unsended-content={message.unsended ? "1" : undefined}>
        {message.replyBody ? <MessageReplyQuote body={message.replyBody} /> : null}
        {tip ? (
          <div className="flex items-center gap-3 px-4 pt-4" data-tip="1">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-[#7b5cff] to-[#3b6cff] text-white shadow-[0_6px_14px_-6px_rgba(59,108,255,0.7)]"><Gift className="h-5 w-5" aria-hidden /></span>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5b4cff]">Propina</p>
              {tip.money ? <p className="whitespace-nowrap font-['Sora'] text-[26px] font-semibold leading-tight tracking-[-0.02em] text-[#111827]">{tip.money}</p> : null}
            </div>
          </div>
        ) : null}
        {slides.length > 0 ? (
          <MessageMedia
            ids={{ creatorId: message.creatorId, threadKey: message.threadKey, messageKey: message.messageKey }}
            slides={slides}
            watermark={message.fromFan ? null : watermark ?? null}
            tagged={tags != null}
            priceLabel={pill ? `${pill.money} · ${pill.label}` : null}
          />
        ) : null}
        {tags ? (
          <p className="flex items-center gap-1.5 bg-[#d3e4ff]/70 px-4 py-1.5 text-xs text-[#2456c7]" title={tags}>
            <AtSign className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="shrink-0 font-medium">Etiquetas</span>
            <span className="truncate">· {tags}</span>
          </p>
        ) : null}
        {text.title || text.paragraphs.length > 0 ? (
          <div className="space-y-2 px-4 py-3 break-words [overflow-wrap:anywhere] [word-break:normal]">
            {shown.title ? <p className="font-semibold tracking-[-0.01em] text-[#111827]">{marked(shown.title)}</p> : null}
            {shown.paragraphs.map((paragraph, index) => <p key={index}>{marked(paragraph)}</p>)}
            {translatable ? (
              <div className="flex flex-wrap items-center justify-end gap-2 text-[11px] text-[#6d7585]" data-translation={translated.state}>
                {active && translated.state === "loading" ? <TranslateSpinner progress={translated.progress} /> : null}
                {active && translated.state === "done" && translated.same ? <span>Ya está en {languageLabelOf(target)}</span> : null}
                {active && !supported ? <span role="status" className="text-[#8a5a12]">{translateNotice("unsupported")}</span> : null}
                {active && translated.state === "error" ? <TranslateNotice code={translated.code} source={translated.source} target={translated.target} /> : null}
                {replaced ? <button type="button" className="text-[#2456c7] underline" onClick={() => setShowOriginal(true)}>Ver original</button> : null}
                {done && mode === "replace" && showOriginal ? <button type="button" className="text-[#2456c7] underline" onClick={() => setShowOriginal(false)}>Ver traducción</button> : null}
                <MessageTranslateButton active={active} onClick={() => { setShowOriginal(false); setOverride(active ? "off" : "on"); }} />
              </div>
            ) : null}
            {done && mode === "below" ? (
              <div className="space-y-1 border-l-2 border-[#9db8f5] pl-3 text-[14px] italic text-[#3c4a66]" data-translated="1">
                <p className="text-[10px] font-medium not-italic uppercase tracking-wide text-[#8b909a]">{done.source.toUpperCase()} → {target.toUpperCase()}</p>
                {done.texts.map((value, index) => <p key={index} className={text.title && index === 0 ? "font-semibold not-italic" : ""}>{value}</p>)}
              </div>
            ) : null}
          </div>
        ) : null}
        {footer ? (
          <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 pb-2.5 text-[11px] text-[#7a8496] ${text.title || text.paragraphs.length > 0 ? "" : "pt-2.5"}`}>
            {pill ? (
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold ring-1 ring-inset ${pill.state === "pagado" ? "bg-[#e6f6ec] text-[#13693a] ring-[#bfe5cd]" : pill.state === "no pagado" ? "bg-[#fff3e0] text-[#9a5b00] ring-[#f6dcae]" : "bg-[#f1f3f7] text-[#6d7585] ring-[#e1e5ec]"}`}>
                {pill.money}{" "}<span className="font-medium opacity-80">· {pill.label}</span>
              </span>
            ) : <span />}
            {caption ? null : (
              <span className="ml-auto inline-flex items-center gap-1.5">
                {who ? <span>{who}</span> : null}
                {who && when ? <span aria-hidden>·</span> : null}
                {when ? <span>{when}</span> : null}
                {read === "leido" ? <CheckCheck className="h-3.5 w-3.5 text-[#3b6cff]" aria-label="Leído" /> : read === "enviado" ? <Check className="h-3.5 w-3.5" aria-label="Enviado" /> : null}
                {message.liked ? <span className="text-[#e11d48]" aria-label="Me gusta">♥</span> : null}
              </span>
            )}
          </div>
        ) : null}
        </div>
      </div>
      ) : null}
      {onMenuAction ? (
        <div className="mt-1 shrink-0">
          <MessageActionMenu fromFan={message.fromFan} liked={message.liked ?? null} pinned={message.pinned ?? null} bookmarked={message.bookmarked ?? null} unsended={message.unsended ?? false} busy={menuBusy} onAction={onMenuAction} />
        </div>
      ) : null}
      </div>
      {caption ? (
        <div data-testid="message-caption" className="ml-auto mt-1 flex max-w-[70%] items-center justify-end gap-1.5 px-1 text-[11px] leading-none text-[#7a8496]">
          {when ? <span className="shrink-0">{when}</span> : null}
          <CheckCheck className={`h-3.5 w-3.5 shrink-0 ${read === "leido" ? "text-[#3b6cff]" : "text-[#9aa3b2]"}`} aria-label={read === "leido" ? "Leído" : "Enviado"} />
          {message.liked ? <span className="text-[#e11d48]" aria-label="Me gusta">♥</span> : null}
          <span data-testid="message-author" title={who} className="min-w-0 max-w-[12rem] truncate font-medium text-[#1d9bf0]">{who}</span>
        </div>
      ) : null}
      {message.unsended ? (
        <div className={`${message.fromFan ? "" : "flex justify-end"} mt-1.5`}>
          <p data-testid="message-unsended" className="inline-flex max-w-[85%] items-center gap-2 rounded-full border border-[#dfe5f3] bg-white py-1 pl-1 pr-3 text-left text-[12px] leading-tight text-[#4b5468] shadow-[0_1px_2px_rgba(29,36,51,0.06)]">
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#7b5cff] to-[#3b6cff] text-white" aria-hidden>
              <Undo2 className="h-3 w-3" />
            </span>
            <span className="min-w-0 truncate">
              <span className="font-semibold text-[#1d2433]">Retirado</span> por {message.unsendedByName?.trim() || "un empleado"}
              {message.unsendedAt ? <span className="text-[#7a8496]"> · {madridClock(message.unsendedAt)}</span> : null}
            </span>
          </p>
        </div>
      ) : null}
    </li>
  );
}

function languageLabelOf(code: string): string {
  return COMPOSER_LABELS[code] ?? code.toUpperCase();
}

const COMPOSER_LABELS: Record<string, string> = { es: "español", en: "inglés", pt: "portugués", de: "alemán" };

type ThreadMessageData = Parameters<typeof ThreadMessage>[0]["message"];

/**
 * Fila del hilo memorizada: al escribir en el cuadro de mensaje la página entera se vuelve a pintar,
 * pero un mensaje solo se repinta si cambian sus datos. `onMessageMenu` es estable (ver RealChatsPage).
 */
const ThreadMessageRow = memo(function ThreadMessageRow({ message, fanLanguage, watermark, hasFind, findQuery, findActive, findFlash, menuBusy, onMessageMenu }: {
  message: ThreadMessageData;
  fanLanguage: string | null;
  watermark: string | null;
  hasFind: boolean;
  findQuery: string;
  findActive: boolean;
  findFlash: boolean;
  menuBusy: boolean;
  onMessageMenu: (message: ThreadMessageData, action: MessageMenuAction) => void;
}) {
  return (
    <ThreadMessage
      message={message}
      fanLanguage={fanLanguage}
      watermark={watermark}
      find={hasFind ? { query: findQuery, active: findActive, flash: findFlash } : undefined}
      menuBusy={menuBusy}
      onMenuAction={(action) => onMessageMenu(message, action)}
    />
  );
});

/** Fila de la lista de chats memorizada: escribir en el cuadro de mensaje ya no repinta toda la lista. */
const ChatListRow = memo(function ChatListRow({ creatorId, threadKey, active, title, avatarUrl, online, seen, spendThread, spendCard, spendFetched, unreadBold, unreadBadge, pinned, favorite, muted, offline, handle, excerpt, lastMessageAt, onChoose }: {
  creatorId: string;
  threadKey: string;
  active: boolean;
  title: string;
  avatarUrl: string | null;
  online: boolean;
  seen: string | null;
  spendThread: Parameters<typeof FanSpendLabel>[0]["thread"];
  spendCard: Parameters<typeof FanSpendLabel>[0]["card"];
  spendFetched: Parameters<typeof FanSpendLabel>[0]["fetched"];
  unreadBold: boolean;
  unreadBadge: ReturnType<typeof unreadChatRow>["badge"] | null;
  pinned: boolean;
  favorite: boolean;
  muted: boolean;
  offline: boolean;
  handle: string | null;
  excerpt: string | null;
  lastMessageAt: string | null;
  onChoose: (creatorId: string, threadKey: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onChoose(creatorId, threadKey)}
        className={`flex w-full gap-3 px-3 py-3 text-left ${active ? "bg-[#f4f7ff]" : ""}`}
      >
        <span className="flex w-12 shrink-0 flex-col items-center gap-1">
          <FanFace name={title} url={avatarUrl} online={online} />
          <FanSpendLabel
            thread={spendThread}
            card={spendCard}
            fetched={spendFetched}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className={`truncate text-sm ${unreadBold ? "font-bold text-[#1d2433]" : "font-medium"}`}>{title}</span>
            {pinned ? <Pin className="h-3 w-3 shrink-0 text-[#2456c7]" aria-label="Fijado" /> : null}
            {favorite ? <Star className="h-3 w-3 shrink-0 text-[#f5a300]" fill="currentColor" aria-label="Favorito" /> : null}
            {muted ? <BellOff className="h-3 w-3 shrink-0 text-[#8a93a3]" aria-label="Avisos silenciados" /> : null}
            {unreadBadge != null && !muted ? <span className="shrink-0 rounded-full bg-[#3b6cff] px-1.5 text-[10px] font-semibold text-white" aria-label={`${unreadBadge} sin leer`}>{unreadBadge}</span> : null}
            {offline && !online && !seen ? <span className="rounded bg-[#f3f4f6] px-1 text-[10px] text-[#6d7585]">OFF</span> : null}
          </span>
          <span className="flex items-baseline gap-2 text-xs text-[#6d7585]">
            <span className="truncate">{handle ? `@${handle.replace(/^@/, "")}` : "Sin datos"}</span>
            {seen ? <span className="shrink-0 truncate">{seen}</span> : null}
          </span>
          <span className="mt-1 flex items-baseline justify-between gap-2 text-xs text-[#6d7585]">
            <span className={`truncate ${unreadBold ? "font-bold text-[#1d2433]" : ""}`}>{excerpt ?? "Sin datos"}</span>
            <span className="shrink-0">{lastMessageAt ? madridClock(lastMessageAt) : "Sin datos"}</span>
          </span>
        </span>
      </button>
    </li>
  );
});

function PendingSendMenu({
  retry = false,
  discard = false,
  restore = false,
  review = false,
  markedSent = false,
  markedFailed = false,
  onRetry,
  onDiscard,
  onRestore,
  onReview,
  onMarkedSent,
  onMarkedFailed,
}: {
  retry?: boolean;
  discard?: boolean;
  restore?: boolean;
  review?: boolean;
  markedSent?: boolean;
  markedFailed?: boolean;
  onRetry?: () => void;
  onDiscard?: () => void;
  onRestore?: () => void;
  onReview?: () => void;
  onMarkedSent?: () => void;
  onMarkedFailed?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-block">
      <button type="button" aria-label="Opciones del envío" aria-expanded={open} className="px-1 text-[#2456c7]" onClick={() => setOpen((value) => !value)}>•••</button>
      {open ? (
        <>
          <button type="button" aria-label="Cerrar menú del envío" className="fixed inset-0 z-20 cursor-default" onClick={() => setOpen(false)} />
          <span role="menu" className="absolute right-0 z-30 mt-1 min-w-[9rem] rounded-lg border border-[#e6e8ee] bg-white py-1 text-left text-[11px] shadow-lg">
            {markedSent ? <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-[#2456c7] hover:bg-[#f4f7ff]" onClick={() => { setOpen(false); onMarkedSent?.(); }}>Salió</button> : null}
            {markedFailed ? <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-[#2456c7] hover:bg-[#f4f7ff]" onClick={() => { setOpen(false); onMarkedFailed?.(); }}>No salió</button> : null}
            {review ? <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-[#2456c7] hover:bg-[#f4f7ff]" onClick={() => { setOpen(false); onReview?.(); }}>Marcar como revisado</button> : null}
            {retry ? <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-[#2456c7] hover:bg-[#f4f7ff]" onClick={() => { setOpen(false); onRetry?.(); }}>Reintentar</button> : null}
            {discard ? <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-[#2456c7] hover:bg-[#f4f7ff]" onClick={() => { setOpen(false); onDiscard?.(); }}>Descartar</button> : null}
            {restore ? <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-[#2456c7] hover:bg-[#f4f7ff]" onClick={() => { setOpen(false); onRestore?.(); }}>Recuperar</button> : null}
          </span>
        </>
      ) : null}
    </span>
  );
}

function OutboundBubbleView({
  job,
  onRetry,
  onDiscard,
  onRestore,
  onReview,
}: {
  job: OutboundSend;
  onRetry: () => void;
  onDiscard: () => void;
  onRestore: () => void;
  onReview?: () => void;
}) {
  const caption = bubbleCaption(job.state, job.reason);
  return (
    <li className="text-right">
      <div className="inline-block min-w-0 max-w-[70%] rounded-3xl bg-[#e3edff] px-4 py-2.5 text-left break-words [overflow-wrap:anywhere] [word-break:normal] text-[15px] leading-relaxed shadow-[0_1px_2px_rgba(29,36,51,0.06)]">
        {job.vault.length > 0 ? <VaultThumbRow creatorId={job.creatorId} pieces={job.vault} /> : null}
        {job.body ? <p>{job.body}</p> : null}
      </div>
      {job.priceLabel ? <p className="mt-1 text-[10px] text-[#6d7585]">Precio {job.priceLabel}</p> : null}
      {caption ? <p className="mt-1 text-[10px] text-[#8a5a12]">{caption}</p> : null}
      {(() => {
        const dry = job.reason === "Envío en seco";
        const retry = job.state === "error" && !dry && job.retryable !== false;
        const discard = job.state === "error";
        const restore = retry;
        const review = job.state === "awaiting" && Boolean(onReview);
        if (!retry && !discard && !restore && !review) return null;
        return (
          <p className="mt-1 flex justify-end text-[10px]">
            <PendingSendMenu
              retry={retry}
              discard={discard}
              restore={restore}
              review={review}
              onRetry={onRetry}
              onDiscard={onDiscard}
              onRestore={onRestore}
              onReview={onReview}
            />
          </p>
        );
      })()}
    </li>
  );
}

export function RealChatsPage() {
  const creators = useCrm((s) => s.creators);
  const creatorId = useCrm((s) => s.creatorId);
  const setCreator = useCrm((s) => s.setCreator);
  const crmFans = useCrm((s) => s.fans);
  const scripts = useCrm((s) => s.scripts);
  const vault = useCrm((s) => s.vault);
  const saveNote = useCrm((s) => s.saveNote);
  const teamAccess = useCrm((s) => s.teamAccess);
  const user = useCurrentUser();
  const [data, setData] = useState<CreatorChatList | null>(null);
  const rememberedInbox = typeof window === "undefined" ? null : readInboxCreator(window.localStorage);
  const inboxScope = inboxCreators(creators, data?.accounts ?? []);
  const inboxCreator = resolveInboxCreator({
    requested: creatorId,
    creators: inboxScope,
    remembered: rememberedInbox,
  });
  const noticeBadges = useCreatorNoticeBadges(creators.map((creator) => creator.id));
  const noticeCount = inboxCreator ? noticeBadges[inboxCreator] ?? 0 : 0;
  useEffect(() => {
    if (!inboxCreator || inboxCreator === creatorId) return;
    writeInboxCreator(window.localStorage, inboxCreator);
    setCreator(inboxCreator);
  }, [inboxCreator, creatorId, setCreator]);
  const [error, setError] = useState<string | null>(null);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [hiddenKeys, setHiddenKeys] = useState<Record<string, true>>({});
  const [likedOverride, setLikedOverride] = useState<Record<string, boolean>>({});
  const [pinnedOverride, setPinnedOverride] = useState<Record<string, boolean>>({});
  const [bookmarkedOverride, setBookmarkedOverride] = useState<Record<string, boolean>>({});
  const [unsendedOverride, setUnsendedOverride] = useState<Record<string, { name: string; at: string }>>({});
  const [unsendTarget, setUnsendTarget] = useState<{ creatorId: string; threadKey: string; messageKey: string; fanKey?: string | null } | null>(null);
  const [reportTarget, setReportTarget] = useState<{ creatorId: string; threadKey: string; messageKey: string; fanKey?: string | null; username: string } | null>(null);
  const [reportReasons, setReportReasons] = useState<Array<{ id: string; label: string }>>([]);
  const [reportReasonsError, setReportReasonsError] = useState<string | null>(null);
  const [reportReasonsLoading, setReportReasonsLoading] = useState(false);

  const [menuBusyKey, setMenuBusyKey] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [filter, setFilter] = useState<InboxPill>("todos");
  const [fetchedSpend, setFetchedSpend] = useState<Record<string, number | null>>({});
  const [onlineOpen, setOnlineOpen] = useState(false);
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [onlineFans, setOnlineFans] = useState<OnlineFanRow[]>([]);
  const [onlineNote, setOnlineNote] = useState<string | null>(null);
  const [onlineCount, setOnlineCount] = useState<number | null>(null);
  const [onlineSend, setOnlineSend] = useState<{ enabled: boolean; reason: string | null }>({ enabled: false, reason: "Envío a todos desactivado" });
  const [onlineCap, setOnlineCap] = useState(100);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [insightsTab, setInsightsTab] = useState<"Insights" | "Ventas" | "Notas">("Insights");
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [refreshSpin, setRefreshSpin] = useState(false);
  const [flagOverrides, setFlagOverrides] = useState<Record<string, import("../../server/of-sessions/sync/fan-flags.ts").FanFlag>>({});
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [listQuery, setListQuery] = useState("");
  const [ofHits, setOfHits] = useState<Array<{ creatorId: string; threadKey: string; fanKey: string | null; fanHandle: string | null; fanName: string | null; lastMessageAt: string | null; excerpt: string | null; unread: number | null; avatarUrl: string | null; online: boolean | null; lastSeenAt: string | null; spentCents: number | null }>>([]);
  const [ofBusy, setOfBusy] = useState(false);
  // CDF-51: cargando al bajar la lista y fin de lista por creadora (OnlyFans dijo hasMore=false).
  const [listLoading, setListLoading] = useState(false);
  const [listEnd, setListEnd] = useState<Record<string, true>>({});
  const [ofNote, setOfNote] = useState<string | null>(null);
  const ofTriedQuery = useRef("");
  // Creadora y consulta de ahora mismo: la respuesta de una búsqueda vieja se compara con esto, no con lo que vio al salir.
  const ofSearchLive = useRef<{ creator: string | null; query: string }>({ creator: null, query: "" });
  // Seguimiento #37: la búsqueda en OnlyFans que va en vuelo. Solo bloquea otra igual; si cambió la consulta, la nueva sale y el servidor corta la vieja.
  const ofInflight = useRef<{ creator: string; query: string } | null>(null);
  const [findIndex, setFindIndex] = useState(0);
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const [tagHandle, setTagHandle] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [fanMenu, setFanMenu] = useState(false);
  const [marks, setMarks] = useState<{ hidden: string[]; muted: string[] }>({ hidden: [], muted: [] });
  const [showHidden, setShowHidden] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const [fanAction, setFanAction] = useState<null | "lists">(null);
  const [listConfirm, setListConfirm] = useState<{ id: string; name: string; add: boolean } | null>(null);
  const [listOn, setListOn] = useState<Record<string, boolean>>({});
  const [fanBusy, setFanBusy] = useState(false);
  const [fanActionError, setFanActionError] = useState<string | null>(null);
  const [fanLists, setFanLists] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    setListQuery("");
    setOfHits([]);
    setOfNote(null);
    ofTriedQuery.current = "";
  }, [inboxCreator]);
  const [notesOpen, setNotesOpen] = useState(false);
  const [noteFilter, setNoteFilter] = useState<NotificationTab>("all");
  const [notes, setNotes] = useState<NoteRow[] | null>(null);
  const [noteCounts, setNoteCounts] = useState<NotificationCounts | null>(null);
  // Vistas con el panel abierto: se quedan a la vista hasta cerrarlo.
  const [noteNotice, setNoteNotice] = useState<string | null>(null);
  const [purchaseNote, setPurchaseNote] = useState<NoteRow | null>(null);
  const notesButton = useRef<HTMLButtonElement>(null);
  const notesLive = useRef<{ seq: number; creatorId: string | null; tab: NotificationTab }>({ seq: 0, creatorId: null, tab: "all" });
  const notesOpenRef = useRef(false);
  notesOpenRef.current = notesOpen;
  // Una sola marca de Etiquetas por apertura de la pestaña y cuenta.
  const tagsMarkedFor = useRef<string | null>(null);
  const [notesPos, setNotesPos] = useState({ top: 0, left: 0 });
  const [draft, setDraft] = useState("");
  const [draftPrice, setDraftPrice] = useState<number | null>(null);
  const [priceLabel, setPriceLabel] = useState<string | null>(null);
  const [sendCreators, setSendCreators] = useState<string[]>([]);
  const jobList = useSyncExternalStore(chatSendSession.subscribe, chatSendSession.getJobs, chatSendSession.getJobs);
  const [pendingOut, setPendingOut] = useState<Array<{ id: string; creatorId: string; threadKey: string; body: string; scheduledAt: string | null; authorName: string | null; authorId: string | null; priceCents: number | null; vault: Array<{ id: string; name: string }>; status: "pending" | "error" | "sending"; stale: boolean; errorReason: string | null; dedupeKey: string | null; matchedMessageKey: string | null; createdAt?: string | null; claimedAt?: string | null }>>([]);
  const [scheduleAt, setScheduleAt] = useState("");
  const [panel, setPanel] = useState<ComposerPanel>(null);
  const translateOn = useAutoTranslate();
  const [dialog, setDialog] = useState<"precio" | "programar" | null>(null);
  const [textSize, setTextSize] = useState<"sm" | "base" | "lg">("base");
  const [attachments, setAttachments] = useState<PendingFile[]>([]);
  const [fanChoice, setFanChoice] = useState("auto");
  const [draftBeforeTranslation, setDraftBeforeTranslation] = useState<string | null>(null);
  const draftBox = useRef<HTMLDivElement>(null);
  // Móvil (<768 px): el hilo se abre a pantalla completa con `?hilo=1`; «atrás» vuelve a la lista.
  const navigate = useNavigate();
  const router = useRouter();
  const mobileSearch = useSearch({ strict: false }) as { hilo?: unknown; ficha?: unknown };
  const mobileThread = mobileSearch.hilo === 1;
  const mobileFicha = mobileThread && mobileSearch.ficha === 1;
  const pushedThread = useRef(false);
  const pushedFicha = useRef(false);
  const threadPane = useRef<HTMLElement>(null);
  const fileBox = useRef<HTMLInputElement>(null);
  const savedRange = useRef<Range | null>(null);
  const olderLock = useRef(false);
  const [olderBusy, setOlderBusy] = useState(false);
  /** Hilo (`creador:hilo`) al que aún le faltan mensajes por traer de OnlyFans. */
  const [openGap, setOpenGap] = useState<string | null>(null);
  const [threadHistory, setThreadHistory] = useState<Record<string, { done: boolean; messages: NonNullable<CreatorChatList["messages"]> }>>({});
  const listLock = useRef(false);
  const pendingRef = useRef(pendingOut);
  const threadBox = useRef<HTMLOListElement>(null);
  const stickToBottom = useRef(true);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [tagQuery, setTagQuery] = useState("");
  const [ofVault, setOfVault] = useState<Array<{ id: string; title: string; kind: "foto" | "video" | "audio" | "gif" | null }>>([]);
  const [vaultReload, setVaultReload] = useState(0);
  const [vaultReading, setVaultReading] = useState(false);
  const [vaultMore, setVaultMore] = useState(false);
  const vaultPage = useRef({ listId: "all", offset: 0, busy: false });
  const vaultGen = useRef(0);
  const vaultPending = useRef<{ listId: string; offset: number } | null>(null);
  function takeVaultPending() {
    const pending = vaultPending.current;
    vaultPending.current = null;
    return pending;
  }
  const [thumbPage, setThumbPage] = useState({ listId: "all", offset: 0 });
  const vaultMemory = useRef<Record<string, string>>({});
  const vaultCreator = useRef<string | null>(null);
  const vaultThread = useRef<string | null>(null);
  const offerPriceId = useRef<string | null>(null);
  // Hilo abierto: la lista trae sus mensajes recientes completos. El resto va resumido.
  const openThreadRef = useRef<{ creatorId: string; threadKey: string } | null>(null);
  const chatAlertSnap = useRef(emptyChatAlertSnapshot());

  // Una lectura de la lista a la vez (los avisos en vivo, el intervalo y los guardados se juntan en una repetición) y
  // sin repintar si la respuesta es idéntica a la anterior: en el iPhone cada setData nuevo repintaba toda la pantalla.
  const lastListJson = useRef<string | null>(null);
  const refreshLatest = useRef<() => Promise<void>>(async () => undefined);
  const refreshCoalesced = useRef<(() => Promise<void>) | null>(null);
  if (!refreshCoalesced.current) refreshCoalesced.current = createRefreshCoalescer(() => refreshLatest.current());
  const [, setPresenceTick] = useState(0);
  function refresh(): Promise<void> {
    return refreshCoalesced.current!();
  }
  refreshLatest.current = refreshNow;
  async function refreshNow() {
    try {
      const list = await listCreatorChats({ data: { open: openThreadRef.current } });
      const planned = shouldPaintChatList(lastListJson.current, list);
      lastListJson.current = planned.text;
      if (!planned.paint) {
        setError(null);
        return;
      }
      setData(list);
      const nextPending = list.pending.flatMap((item) => (
        item.threadKey ? [{
          id: item.id,
          creatorId: item.creatorId,
          threadKey: item.threadKey,
          body: item.body,
          scheduledAt: item.scheduledAt,
          authorName: item.authorName,
          authorId: item.authorId,
          priceCents: item.priceCents,
          vault: item.vault ?? [],
          status: item.status,
          stale: item.stale,
          errorReason: item.errorReason,
          dedupeKey: item.dedupeKey,
          matchedMessageKey: item.matchedMessageKey ?? null,
          createdAt: item.createdAt ?? null,
          claimedAt: item.claimedAt ?? null,
        }] : []
      ));
      pendingRef.current = nextPending;
      setPendingOut(nextPending);
      chatSendSession.noteMatches(confirmedMatches(nextPending));
      setError(null);
    } catch (err) {
      setError(sessionErrorText(err));
    }
  }

  useEffect(() => {
    void refresh();
    void chatSendAccess().then((access) => setSendCreators(access.creatorIds)).catch(() => setSendCreators([]));
    setMarks(readChatMarks());
    // Solo con la pantalla visible (el iPhone sigue lanzando el temporizador con la app en segundo plano) y, al volver, al momento.
    let beats = 0;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refresh();
      beats += 1;
      // Las etiquetas «visto hace…» se calculan al pintar: sin cambios en la lista se repintan cada 30 s.
      if (beats % 6 === 0) setPresenceTick((tick) => tick + 1);
    }, 5_000);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  async function loadNotes(tab: NotificationTab = noteFilter) {
    const creator = inboxCreator;
    const requestId = notesLive.current.seq + 1;
    notesLive.current.seq = requestId;
    notesLive.current.creatorId = creator;
    notesLive.current.tab = tab;
    const ids = creator ? [creator] : [];
    if (ids.length === 0) {
      if (!notesResponseApplies({
        requestId,
        creatorId: "",
        tab,
        currentId: notesLive.current.seq,
        currentCreatorId: notesLive.current.creatorId,
        currentTab: notesLive.current.tab,
      })) return;
      setNotes([]);
      setNoteCounts(null);
        setNoteNotice(null);
      return;
    }
    const pages = await Promise.all(ids.map(async (id) => {
      try {
        const page = await listCreatorNotifications({ data: { creatorId: id, tab } });
        return { id, page };
      } catch {
        return { id, page: null };
      }
    }));
    if (!creator || !notesResponseApplies({
      requestId,
      creatorId: creator,
      tab,
      currentId: notesLive.current.seq,
      currentCreatorId: notesLive.current.creatorId,
      currentTab: notesLive.current.tab,
    })) return;
    // Pastillas: no vistas según el visto del CRM, no el contador de OnlyFans.
    setNoteCounts(pages.length === 1 ? pages[0]?.page?.unseenCounts ?? null : null);
    const notices = pages.flatMap((entry) => entry.page?.sessionNotice ? [entry.page.sessionNotice] : []);
    setNoteNotice(notices.length > 0 ? notices.join(" · ") : null);
    const incoming = pages.flatMap((entry) => entry.page?.items.map((item) => ({ ...item, creatorId: entry.id })) ?? [])
      .sort((left, right) => (right.occurredAt ?? "").localeCompare(left.occurredAt ?? ""));
    setNotes(incoming);
    if (tab === "tags" && notesOpenRef.current && tagsMarkedFor.current !== creator) {
      const unreadOf = pages[0]?.page?.counts?.tags ?? 0;
      if (unreadOf > 0) {
        tagsMarkedFor.current = creator;
        markTagsTab(creator, incoming);
      }
    }
  }

  /**
   * El cliente web de OnlyFans marca el type `tags` al cargar la pestaña (solo con FANLINK_NOTIF_MARK_READ).
   * No pone el visto del CRM: las filas siguen hasta que el chatter hace clic.
   */
  function markTagsTab(creator: string, _rows: NoteRow[]) {
    void markCreatorNotificationsRead({ data: { creatorId: creator, keys: [], tab: "tags" } }).then((result) => {
      if (creator !== notesLive.current.creatorId) return;
      if (result.unseenCounts) setNoteCounts(result.unseenCounts);
    }).catch(() => undefined);
  }

  useEffect(() => {
    if (!notesOpen || noteFilter !== "tags") tagsMarkedFor.current = null;
  }, [notesOpen, noteFilter]);

  useEffect(() => {
    notesLive.current.seq += 1;
    notesLive.current.creatorId = inboxCreator;
    notesLive.current.tab = "all";
    setNoteFilter("all");
    setNotes(null);
    setNoteCounts(null);
    setNoteNotice(null);
    void loadNotes("all");
    const timer = setInterval(() => {
      void loadNotes(notesLive.current.tab);
    }, 20_000);
    return () => clearInterval(timer);
  }, [inboxCreator, creators.length]);

  function markNotes(rows: NoteRow[]) {
    const unread = rows.filter((item) => !item.seen);
    if (unread.length === 0) return;
    const chosen = new Set(unread.map((item) => noteKey(item)));
    setNotes((current) => current?.map((item) => (chosen.has(noteKey(item)) ? { ...item, seen: true } : item)) ?? current);
    const groups = new Map<string, string[]>();
    for (const item of unread) {
      const list = groups.get(item.creatorId) ?? [];
      list.push(item.key);
      groups.set(item.creatorId, list);
    }
    for (const [id, keys] of groups) {
      void markCreatorNotificationsRead({ data: { creatorId: id, keys } }).then((result) => {
        // Bajan a la vez Todo y la categoría: el recuento sale del visto guardado en el servidor.
        if (result.unseenCounts && id === notesLive.current.creatorId) setNoteCounts(result.unseenCounts);
      }).catch(() => undefined);
    }
  }

  // Ya no se marca sola a los 2 s: solo el clic (o abrir su chat). La marcada sigue en las últimas 10, como vista.

  function placeNotes() {
    const rect = notesButton.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 440;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setNotesPos({ top: rect.bottom + 8, left });
  }

  function openNote(item: NoteRow) {
    markNotes([item]);
    const pool = threads;
    const thread = pool.find((row) => row.creatorId === item.creatorId && (
      (item.threadKey != null && row.threadKey === item.threadKey)
      || (item.fanKey != null && (row.fanKey === item.fanKey || row.threadKey === item.fanKey || row.fanHandle?.replace(/^@/, "") === item.fanKey))
    ));
    if (!thread) return;
    chooseThread(thread);
    setNotesOpen(false);
  }

  async function loadOnlineFans() {
    const creator = inboxCreator;
    if (!creator) {
      setOnlineFans([]);
      setOnlineCount(null);
      setOnlineNote("Elige una cuenta");
      setOnlineSend({ enabled: false, reason: "Elige una cuenta" });
      return;
    }
    setOnlineBusy(true);
    setOnlineNote(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        listOnlineFans({ data: { creatorId: creator } }),
        new Promise<{ fans: []; reason: string; notices: string[]; cap: number; send: { enabled: boolean; reason: string | null } }>((resolve) => {
          timer = setTimeout(() => resolve({ fans: [], reason: "No se pudo leer.", notices: [], cap: onlineCap, send: { enabled: false, reason: "Envío a todos desactivado" } }), 25_000);
        }),
      ]);
      const rows = result.fans.map((fan) => ({
        fanKey: fan.fanKey,
        fanName: fan.fanName,
        fanHandle: fan.fanHandle,
        avatarUrl: "avatarUrl" in fan ? fan.avatarUrl : null,
        spentCents: "spentCents" in fan ? fan.spentCents : null,
        currency: "currency" in fan ? fan.currency : null,
        online: "online" in fan ? fan.online : false,
        lists: "lists" in fan ? fan.lists : [],
      }));
      setOnlineFans(rows);
      const notice = result.notices.length > 0 ? result.notices.join(" · ") : null;
      const failed = rows.length === 0 && result.reason != null && result.reason !== "Nadie en línea";
      setOnlineCount(failed ? null : rows.length);
      setOnlineNote(notice ?? (rows.length === 0 ? result.reason ?? "Nadie en línea" : null));
      setOnlineSend(result.send);
      if (typeof result.cap === "number") setOnlineCap(result.cap);
    } catch (err) {
      setOnlineFans([]);
      setOnlineCount(null);
      setOnlineNote(sessionErrorText(err));
      setOnlineSend({ enabled: false, reason: "Envío a todos desactivado" });
    } finally {
      if (timer) clearTimeout(timer);
      setOnlineBusy(false);
    }
  }

  async function toggleOnline() {
    const next = !onlineOpen;
    setOnlineOpen(next);
    if (!next) return;
    await loadOnlineFans();
  }

  async function sendAllOnline(payload: OnlineBroadcastPayload) {
    const creator = inboxCreator;
    if (!creator) return { posted: 0, results: [], stopped: false, retryAfter: null, reason: "Elige una cuenta", cap: onlineCap };
    return broadcastOnlineFans({ data: { creatorId: creator, ...payload } });
  }

  async function cancelAllOnline(batchId: string) {
    const creator = inboxCreator;
    if (!creator) return;
    await cancelOnlineBroadcast({ data: { creatorId: creator, batchId } });
  }

  function openOnlineFan(fanKey: string) {
    const creator = inboxCreator;
    const thread = threads.find((row) => creator != null && row.creatorId === creator && (row.fanKey === fanKey || row.threadKey === fanKey));
    if (thread) chooseThread(thread);
    setOnlineOpen(false);
  }

  const threads = inboxThreadList(data?.threads ?? [], {
    requested: creatorId,
    creators: inboxScope,
    remembered: rememberedInbox,
  }).threads;
  const flags = applyFlagOverrides(data?.flags ?? [], flagOverrides);
  const accountMessages = rowsForCreator(data?.messages ?? [], inboxCreator);
  const scopeIds = inboxCreator ? [inboxCreator] : [];
  const sessionRows = rowsForCreator(data?.accounts ?? [], inboxCreator);
  const viewBlocked = everyAccountBlocked(sessionRows, scopeIds);
  const sessionAdmin = canManageOfSessions(teamAccess);
  const sessionNotices = sessionAdmin
    ? (data?.sessionNotices ?? []).filter((notice) => inboxCreator != null && notice.startsWith(`${inboxCreator}:`))
    : [];
  const blockedLabel = sessionAdmin ? SESSION_EXPIRED_LABEL : "Sin datos";
  const countedThreads = threads.filter((thread) => !sessionRows.some((row) => row.creatorId === thread.creatorId && accountFigure(row, 0) === SESSION_EXPIRED_LABEL));
  const pills = inboxPillCounts({
    status: viewBlocked ? "error" : error ? "error" : data ? "ready" : "loading",
    threads: viewBlocked ? [] : countedThreads,
    messages: viewBlocked ? null : data ? accountMessages : null,
    ofUnread: viewBlocked || !inboxCreator ? null : data?.ofChatUnread?.find((row) => row.creatorId === inboxCreator)?.count ?? null,
  });
  const tipped = tipThreads(accountMessages, threads);
  const inbox = useInboxSelection({
    threads: threads.map((thread) => ({ ...thread, id: `${thread.creatorId}:${thread.threadKey}` })),
    matches: (thread) => matchesInboxPill(thread, filter, tipped),
    hidden: (thread) => marks.hidden.includes(threadMark(thread.creatorId, thread.threadKey)),
    showHidden,
    pinnedAt: (thread) => (thread.fanKey ? flags.find((item) => item.creatorId === thread.creatorId && item.fanKey === thread.fanKey)?.pinnedAt ?? null : null),
    onMark: (thread) => {
      void markChatOpened({ data: { creatorId: thread.creatorId, threadKey: thread.threadKey } }).then((result) => {
        if (result.marked) void refresh();
      }).catch(() => undefined);
    },
  });
  const selected = inbox.selected;

  // «Abrir chat» desde otra pantalla: primero cambia a la creadora del aviso y luego elige el hilo.
  // Si se elegía antes, la selección volvía al primer hilo y abría otro fan.
  useEffect(() => {
    const pending = peekOpenThread();
    if (!pending) return;
    if (pending.creatorId !== inboxCreator) {
      writeInboxCreator(window.localStorage, pending.creatorId);
      setCreator(pending.creatorId);
      return;
    }
    const thread = threads.find((row) => row.creatorId === pending.creatorId && (
      (pending.threadKey != null && row.threadKey === pending.threadKey)
      || (pending.fanKey != null && (row.fanKey === pending.fanKey || row.threadKey === pending.fanKey))
    ));
    if (!thread) return;
    clearOpenThread();
    chooseThread(thread);
  }, [threads, inboxCreator, setCreator]);
  const threadVaultId = selected ? `${selected.creatorId}:${selected.threadKey}` : null;
  if (threadVaultId !== vaultThread.current) {
    const nextCreator = chatVaultCreator(selected, inboxCreator);
    const moved = vaultFolderOnAccountChange(vaultMemory.current, vaultCreator.current, nextCreator, thumbPage.listId);
    const restarted = chatVaultOnThreadChange({
      previousThreadId: vaultThread.current,
      nextThreadId: threadVaultId,
      generation: vaultGen.current,
    });
    vaultMemory.current = moved.memory;
    vaultCreator.current = nextCreator;
    vaultThread.current = threadVaultId;
    vaultGen.current = restarted.generation;
    vaultPending.current = null;
    vaultPage.current = { listId: moved.listId, offset: 0, busy: false };
    setOfVault([]);
    setVaultMore(false);
    if (thumbPage.listId !== moved.listId || thumbPage.offset !== 0) {
      setThumbPage({ listId: moved.listId, offset: 0 });
    }
  }
  const visible = inbox.visible;
  const onlineKeys = onlineFans.flatMap((fan) => (fan.online ? [fan.fanKey] : []));
  const presenceNow = Date.now();
  const fanCards = useChatFanCards([
    ...threads,
    ...(notes ?? []).flatMap((item) => item.creatorId === inboxCreator && item.fanKey ? [{ creatorId: item.creatorId, fanKey: item.fanKey }] : []),
  ]);
  const spendAsked = useRef("");
  const spendAskedAt = useRef(new Map<string, number>());
  const spendAskedCreator = useRef<string | null>(null);
  const spendTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [spendTick, setSpendTick] = useState(0);
  const spendCreator = inboxCreator;
  const spendCardIds = visible.flatMap((thread) => {
    if (!spendCreator || thread.creatorId !== spendCreator || !thread.fanKey) return [];
    const card = chatFanCardFor(fanCards.fans, thread.creatorId, thread.fanKey)?.spentCents ?? null;
    return card == null ? [] : [thread.fanKey];
  });
  const spendMissing = visible.flatMap((thread) => {
    if (!spendCreator || thread.creatorId !== spendCreator || !thread.fanKey || !/^\d{1,20}$/.test(thread.fanKey)) return [];
    const card = chatFanCardFor(fanCards.fans, thread.creatorId, thread.fanKey)?.spentCents ?? null;
    const fetched = fetchedSpend[`${thread.creatorId}:${thread.fanKey}`];
    if (rowSpendCents(thread.spentCents, card, fetched === undefined ? null : fetched) != null) return [];
    if (fetched !== undefined) return [];
    return [thread.fanKey];
  });
  const spendIds = [...new Set(spendMissing)].slice(0, 10).sort();
  // La clave son solo los fans a leer: que lleguen las fichas (cardIds) no repite la lectura en OnlyFans.
  const spendKey = spendCreator ? `${spendCreator}:${spendIds.join(",")}` : "";
  const spendBusy = useRef(false);
  const spendLatest = useRef(spendKey);
  spendLatest.current = spendKey;
  useEffect(() => {
    if (!spendCreator || spendIds.length === 0) return;
    // Primero las fichas: lo que ya traen no se pide a OnlyFans, y no van las dos lecturas a la vez a la cola.
    if (!fanCards.loaded) return;
    if (spendAskedCreator.current !== spendCreator) {
      resetSpendAsksOnCreatorChange(spendAskedAt.current, spendAskedCreator.current, spendCreator);
      spendAskedCreator.current = spendCreator;
    }
    if (spendAsked.current === spendKey) return;
    // Una sola lectura de gasto en vuelo; al terminar se vuelve a mirar qué falta.
    if (spendBusy.current) return;
    // Un fan pedido hace menos de 30 s sin respuesta (error, corte del iPhone, cesión) no se vuelve a pedir aunque cambie
    // la lista de visibles; se reintenta cuando se cumple el plazo. La espera es por creadora:fan, no solo por id.
    const plan = planCreatorSpendAsk(spendCreator, spendIds, spendAskedAt.current, Date.now());
    if (plan.ask.length === 0) {
      if (plan.waitMs != null) {
        if (spendTimer.current) clearTimeout(spendTimer.current);
        spendTimer.current = setTimeout(() => setSpendTick((tick) => tick + 1), plan.waitMs + 50);
      }
      return;
    }
    const asked = spendKey;
    spendAsked.current = asked;
    spendBusy.current = true;
    const ids = plan.ask;
    const creator = spendCreator;
    const askedNow = Date.now();
    rememberSpendAsks(spendAskedAt.current, creator, ids, askedNow);
    void readVisibleFanSpend({ data: { creatorId: creator, fanIds: ids, cardIds: spendCardIds } }).then((result) => {
      if (result.retryAfterMs > 0) {
        // El servidor dijo cuándo volver a pedir: ese plazo manda, no el de 30 s.
        forgetSpendAsks(spendAskedAt.current, creator, ids);
        spendAsked.current = "";
        if (spendTimer.current) clearTimeout(spendTimer.current);
        spendTimer.current = setTimeout(() => setSpendTick((tick) => tick + 1), result.retryAfterMs);
      }
      const received = ids.filter((id) => id in result.byFan);
      if (result.retryAfterMs <= 0) forgetSpendAsks(spendAskedAt.current, creator, received);
      setFetchedSpend((current) => {
        const next = { ...current };
        for (const id of received) next[`${creator}:${id}`] = result.byFan[id] ?? null;
        return next;
      });
    }).catch(() => {
      spendAsked.current = "";
    }).finally(() => {
      spendBusy.current = false;
      // Si mientras tanto cambió lo que hay que leer, se mira otra vez (una sola lectura cada vez).
      if (spendLatest.current !== asked) setSpendTick((tick) => tick + 1);
    });
  }, [spendKey, spendTick, fanCards.loaded]);
  useEffect(() => () => {
    if (spendTimer.current) clearTimeout(spendTimer.current);
  }, []);
  openThreadRef.current = selected ? { creatorId: selected.creatorId, threadKey: selected.threadKey } : null;
  const historyKey = selected ? `${selected.creatorId}:${selected.threadKey}` : "";
  const storedHistory = historyKey ? threadHistory[historyKey] : undefined;
  const messages = mergeHistoryMessages(
    (data?.messages ?? []).filter((message) => message.creatorId === selected?.creatorId && message.threadKey === selected?.threadKey),
    storedHistory?.messages ?? [],
  ).filter((message) => !hiddenKeys[`${message.creatorId}:${message.messageKey}`]).map((message) => {
    const key = `${message.creatorId}:${message.messageKey}`;
    const liked = likedOverride[key];
    const pinned = pinnedOverride[key];
    const bookmarked = bookmarkedOverride[key];
    const unsended = unsendedOverride[key];
    if (liked === undefined && pinned === undefined && bookmarked === undefined && unsended === undefined) return message;
    return {
      ...message,
      liked: liked === undefined ? message.liked : liked,
      pinned: pinned === undefined ? message.pinned : pinned,
      bookmarked: bookmarked === undefined ? message.bookmarked : bookmarked,
      unsended: unsended ? true : message.unsended,
      unsendedByName: unsended ? unsended.name : message.unsendedByName,
      unsendedAt: unsended ? unsended.at : message.unsendedAt,
    };
  });
  const historyDone = storedHistory?.done === true;
  const fanTexts = messages.filter((message) => message.fromFan && message.body.trim() !== "").map((message) => message.body);
  const translatorReady = useTranslatorSupport();
  const fanLanguage = useFanLanguage(fanTexts, translatorReady);
  const findKeys = findOpen ? findMessages(messages, findQuery) : [];
  const activeFindKey = findOpen ? findKeys[findIndex] ?? null : null;
  const openedThread = selected ? `${selected.creatorId}:${selected.threadKey}` : null;
  useEffect(() => {
    setGalleryOpen(false);
    setFindOpen(false);
    setFindQuery("");
    setFindIndex(0);
    setFlashKey(null);
    setDraftBeforeTranslation(null);
    setFanChoice("auto");
  }, [openedThread]);
  const meta = data?.meta.find((item) => item.creatorId === selected?.creatorId);
  const running = selected ? data?.runningCreatorIds.includes(selected.creatorId) : false;
  const syncPhase = chatPhase(data, creatorId === "all" ? selected?.creatorId ?? null : creatorId, Boolean(running));
  const canForce = teamAccess?.role === "owner" && selected != null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (dialog != null || insightsOpen || galleryOpen) return;
      inbox.onArrow(event);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, insightsOpen, galleryOpen, inbox.onArrow]);
  useEffect(() => {
    if (dialog == null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDialog(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog]);
  useEffect(() => {
    if (!insightsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeInsights();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insightsOpen]);
  useEffect(() => {
    const params = new URLSearchParams();
    if (selected?.creatorId) params.set("creatorId", selected.creatorId);
    if (selected?.threadKey) params.set("threadKey", selected.threadKey);
    // El aviso en directo solo mira la creadora de la bandeja: lo de otra cuenta no recarga esta.
    if (inboxCreator) params.set("scope", inboxCreator);
    const source = new EventSource(`/api/chat-live?${params.toString()}`);
    source.addEventListener("chats", () => {
      void refresh();
    });
    return () => source.close();
  }, [selected?.creatorId, selected?.threadKey, inboxCreator]);
  useEffect(() => {
    const onLeave = (event: BeforeUnloadEvent) => {
      if (!chatSendSession.shouldWarn()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);
  useEffect(() => {
    chatSendSession.setHolds(holdsForUser(pendingOut, user?.id ?? null));
  }, [pendingOut, user?.id]);
  useEffect(() => {
    return chatSendSession.subscribe(() => {
      const jobs = chatSendSession.getJobs();
      if (jobs.some((job) => job.state === "sent" || job.state === "awaiting")) void refresh();
    });
  }, []);
  const openThread = selected ? `${selected.creatorId}:${selected.threadKey}` : null;
  const threadTail = `${messages.at(-1)?.messageKey ?? ""}:${jobList.map((job) => `${job.clientId}:${job.state}`).join(",")}:${pendingOut.length}`;
  useEffect(() => {
    if (!selected) return;
    const key = `${selected.creatorId}:${selected.threadKey}`;
    let stop = false;
    const creatorId = selected.creatorId;
    const threadKey = selected.threadKey;
    const readStored = () => readThreadHistory({ data: { creatorId, threadKey } }).then((page) => {
      if (stop) return;
      setThreadHistory((current) => keepThread(current, key, page.messages as NonNullable<CreatorChatList["messages"]>, page.done));
    }).catch(() => undefined);
    // Primero lo guardado; después la página reciente de OnlyFans (venga de donde venga el mensaje).
    // Solo se vuelve a leer y a refrescar la lista si entró algo nuevo o cambiado: ya sea por esta
    // petición (saved) o porque otra pestaña lo guardó en el servidor (changedAt).
    let seenChange: number | null = null;
    let followUp: number | undefined;
    // Solo la apertura del hilo es de una persona que espera; los refrescos siguientes van de fondo en el servidor.
    const pullRecent = (first = false) => refreshOpenThread({ data: { creatorId, threadKey, first } }).then(async (got) => {
      if (stop) return;
      // Si quedan mensajes por traer entre lo guardado y lo reciente, se avisa y se sigue pronto (el servidor limita a una petición cada 15 s).
      setOpenGap((current) => (got.gap ? key : current === key ? null : current));
      window.clearTimeout(followUp);
      if (got.gap) followUp = window.setTimeout(() => { if (!stop && document.visibilityState === "visible") void pullRecent(); }, 16_000);
      const previous = seenChange;
      if (got.changedAt != null) seenChange = Math.max(seenChange ?? 0, got.changedAt);
      const fromOtherTab = previous != null && got.changedAt != null && got.changedAt > previous;
      if (got.saved <= 0 && !fromOtherTab) return;
      await readStored();
      void refresh();
    }).catch(() => undefined);
    // Lo guardado se pinta ya y la página reciente de OnlyFans se pide a la vez: antes esta esperaba a la lectura local.
    void readStored();
    void pullRecent(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void pullRecent();
    }, OPEN_THREAD_REFRESH_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
      window.clearTimeout(followUp);
    };
  }, [selected?.creatorId, selected?.threadKey]);
  useEffect(() => {
    if (!historyKey) return;
    const live = (data?.messages ?? []).filter((message) => message.creatorId === selected?.creatorId && message.threadKey === selected?.threadKey);
    setThreadHistory((current) => keepThread(current, historyKey, live, null));
  }, [historyKey, data?.messages, selected?.creatorId, selected?.threadKey]);
  const confirmMark = `${jobList.map((job) => job.state === "sent" || job.state === "awaiting" ? `${job.clientId}:${job.state}:${job.messageId ?? ""}` : "").join()}|${pendingOut.map((item) => item.matchedMessageKey ? `${item.id}:${item.matchedMessageKey}` : "").join()}`;
  useEffect(() => {
    if (!selected || confirmMark === "|") return;
    const key = `${selected.creatorId}:${selected.threadKey}`;
    const creatorId = selected.creatorId;
    const threadKey = selected.threadKey;
    let stop = false;
    void readThreadHistory({ data: { creatorId, threadKey } }).then((page) => {
      if (stop) return;
      setThreadHistory((current) => keepThread(current, key, page.messages as NonNullable<CreatorChatList["messages"]>, page.done));
    }).catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [confirmMark, selected?.creatorId, selected?.threadKey]);
  const stickBottom = useStickToBottom({
    box: threadBox,
    stick: stickToBottom,
    threadKey: openThread,
    tail: `${threadTail}:${messages.length}`,
  });
  const headerOnline = selected ? fanShowsOnline(selected.online, selected.lastSeenAt, presenceNow, fanListedOnline(onlineKeys, selected.fanKey, selected.threadKey)) : false;
  const headerSeen = selected ? lastSeenLabel(selected.lastSeenAt, presenceNow, headerOnline) : null;
  const watermarkHandle = creators.find((creator) => creator.id === selected?.creatorId)?.handle?.trim() || null;
  const creatorName = creators.find((creator) => creator.id === inboxCreator)?.name ?? "Cuenta";
  const slash = slashQuery(draft);
  const scriptHits = matchScripts(scripts, slash != null ? slash : libraryQuery);
  const showScripts = panel === "guiones" || slash != null;
  const realSend = selected != null && sendCreators.includes(selected.creatorId);
  const vaultAttachmentRows = attachments.filter((file) => file.kind === "vault");
  const ppvBlocked = ppvSendProblem(draftPrice, vaultAttachmentRows.length);
  const sendBlockedReason = !selected
    ? "Elige un hilo"
    : !draft.trim()
      ? "Escribe un mensaje"
      : hasFanTokens(draft)
        ? "Falta el nombre del fan: cambia la etiqueta entre llaves a mano"
        : !realSend
          ? REAL_SEND_OFF_REASON
          : attachments.some((file) => file.kind !== "vault")
            ? "Quita los archivos locales pendientes"
            : ppvBlocked
              ? ppvBlocked
              : null;
  const threadCreator = chatVaultCreator(selected, inboxCreator);
  const vaultItems = rowsForCreator(vault, threadCreator);
  const tagCreators = creators.filter((creator) => creator.id !== selected?.creatorId && creator.handle.trim() !== "");

  function toggle(next: ComposerPanel) {
    setDialog(null);
    setPanel((current) => current === next ? null : next);
  }

  function replaceDraft(text: string) {
    const node = draftBox.current;
    if (node) node.textContent = text;
    setDraft(text);
  }

  function translateDraftInto(text: string, original: string) {
    setDraftBeforeTranslation(original);
    replaceDraft(text);
  }

  function undoDraftTranslation() {
    if (draftBeforeTranslation == null) return;
    replaceDraft(draftBeforeTranslation);
    setDraftBeforeTranslation(null);
  }

  function rememberSelection() {
    const node = draftBox.current;
    const selection = window.getSelection();
    if (!node || !selection || selection.rangeCount === 0 || !node.contains(selection.anchorNode)) return;
    savedRange.current = selection.getRangeAt(0).cloneRange();
  }

  function restoreSelection() {
    const node = draftBox.current;
    const range = savedRange.current;
    node?.focus();
    if (!node || !range) return;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function formatCommand(command: "bold" | "italic" | "foreColor", value?: string) {
    const node = draftBox.current;
    restoreSelection();
    if (command === "foreColor" && value) document.execCommand("styleWithCSS", false, "true");
    const applied = document.execCommand(command, false, value);
    if (!applied && command !== "foreColor" && node) {
      const offsets = selectionOffsets(node);
      const next = wrapSelection(draftPlain(node), offsets.start, offsets.end, command === "bold" ? "*" : "_");
      replaceDraft(next.value);
      return;
    }
    if (node) setDraft(draftPlain(node));
  }

  function clearComposer() {
    const files = attachments;
    replaceDraft("");
    setDraftBeforeTranslation(null);
    setDraftPrice(null);
    setPriceLabel(null);
    setAttachments([]);
    setTagHandle(null);
    setReplyTarget(null);
    setError(null);
    for (const file of files) {
      if (file.url) URL.revokeObjectURL(file.url);
    }
  }

  function commitSend(key: string, shiftKey: boolean, composing: boolean, bodyOverride?: string) {
    if (key === "Enter" && !shiftKey && !composing && !selected) {
      setComposerError("Elige un hilo");
      return;
    }
    if (!selected && key === "Enter" && !shiftKey && !composing) return;
    if (key === "Enter" && !shiftKey && !composing && hasFanTokens(bodyOverride ?? draft)) {
      setComposerError("Falta el nombre del fan: cambia la etiqueta entre llaves a mano antes de enviar.");
      return;
    }
    const localFiles = attachments.filter((file) => file.kind !== "vault");
    if (key === "Enter" && !shiftKey && !composing && localFiles.length > 0) {
      setComposerError("Los archivos locales siguen pendientes. El vault de OnlyFans sí se adjunta.");
      return;
    }
    const vault = attachments.filter((file) => file.kind === "vault").map((file) => ({
      id: file.id.replace(/^vault-/, ""),
      name: file.name,
      free: file.free === true,
    }));
    // La vista previa gratis es opcional: solo se exige precio ≥ 3 $ y al menos un medio.
    const ppvProblem = key === "Enter" && !shiftKey && !composing ? ppvSendProblem(draftPrice, vault.length) : null;
    if (ppvProblem) {
      setComposerError(ppvProblem);
      return;
    }
    const decision = chatSendSession.press({
      key,
      shiftKey,
      composing,
      realSend,
      body: (bodyOverride ?? (draftBox.current ? draftPlain(draftBox.current) : draft)).trim(),
      creatorId: selected?.creatorId ?? "",
      threadKey: selected?.threadKey ?? "",
      fanKey: selected?.fanKey ?? null,
      priceCents: draftPrice,
      priceLabel,
      vault,
      tagHandle,
      replyToMessageId: replyTarget?.messageKey ?? null,
    });
    if (decision.action === "blocked") {
      setComposerError(decision.reason);
      return;
    }
    if (decision.action === "duplicate") {
      setComposerError("Ya enviaste este mensaje hace un momento.");
      return;
    }
    if (decision.action === "ignored") {
      setComposerError("No se pudo encolar el mensaje. Comprueba el hilo y el texto.");
      return;
    }
    if (decision.action === "queued") {
      setComposerError(null);
      clearComposer();
    }
  }

  function restoreDraft(source: { body: string; priceCents: number | null; priceLabel: string | null; vault: Array<{ id: string; name: string }> }) {
    const next = draftFromRejected(source);
    replaceDraft(next.body);
    setDraftPrice(next.priceCents);
    setPriceLabel(next.priceLabel);
    setAttachments((current) => {
      for (const file of current) {
        if (file.url) URL.revokeObjectURL(file.url);
      }
      return next.vault.map((item) => ({
        id: `vault-${item.id}`,
        url: null,
        name: item.name,
        kind: "vault" as const,
        free: item.free !== false,
      }));
    });
  }

  async function resolveStale(id: string, outcome: "sent" | "error") {
    try {
      await resolveOnlineOutbound({ data: { id, outcome } });
      await refresh();
    } catch (err) {
      setError(sessionErrorText(err));
    }
  }

  function retrySend(clientId: string) {
    const local = chatSendSession.getJobs().find((job) => job.clientId === clientId);
    if (local) {
      chatSendSession.retry(clientId);
      return;
    }
    const item = pendingRef.current.find((row) => row.id === clientId && row.status === "error" && row.authorId === user?.id);
    if (!item || item.dedupeKey) return;
    const recovered = draftFromPending(item);
    const job: OutboundSend = {
      clientId: item.id,
      creatorId: item.creatorId,
      threadKey: item.threadKey,
      fanKey: selected?.fanKey ?? null,
      body: recovered.body,
      priceCents: recovered.priceCents,
      priceLabel: recovered.priceLabel,
      vault: recovered.vault,
      tagHandle,
      at: 0,
      state: "queued",
      messageId: null,
      reason: null,
    };
    chatSendSession.retry(clientId, job);
  }

  async function discardSend(clientId: string) {
    try {
      await discardChatOutbound({ data: { clientId } });
    } catch (err) {
      chatSendSession.noteFailure(clientId, sessionErrorText(err));
      return;
    }
    const nextPending = pendingRef.current.filter((item) => item.id !== clientId);
    pendingRef.current = nextPending;
    setPendingOut(nextPending);
    chatSendSession.setHolds(holdsForUser(nextPending, user?.id ?? null));
    chatSendSession.remove(clientId);
    await refresh();
  }

  async function reviewSend(clientId: string) {
    try {
      await reviewChatOutbound({ data: { clientId } });
    } catch (err) {
      setError(sessionErrorText(err));
      return;
    }
    const nextPending = pendingRef.current.filter((item) => item.id !== clientId);
    pendingRef.current = nextPending;
    setPendingOut(nextPending);
    chatSendSession.setHolds(holdsForUser(nextPending, user?.id ?? null));
    chatSendSession.remove(clientId);
    await refresh();
  }

  async function loadOfVault(listId = "all", offset = 0) {
    setPanel("vault");
    if (!selected) return;
    if (!vaultLoadAllowed(vaultPage.current, { listId, offset })) {
      vaultPending.current = { listId, offset };
      return;
    }
    vaultPending.current = null;
    const generation = vaultGen.current + 1;
    vaultGen.current = generation;
    const requestCreatorId = selected.creatorId;
    // No se vacía la lista al cambiar de carpeta: se mantiene lo cacheado hasta que llegue la nueva página.
    vaultPage.current = { listId, offset, busy: true };
    setVaultReading(true);
    const stillCurrent = () => vaultReadApplies({
      generation,
      currentGeneration: vaultGen.current,
      requestCreatorId,
      activeCreatorId: vaultCreator.current,
    });
    try {
      const result = await readChatVault({ data: { creatorId: requestCreatorId, threadKey: selected.threadKey, listId, offset, refresh: offset > 0 } });
      if (!stillCurrent()) return;
      setOfVault((current) => offset === 0 ? result.items : mergeVaultPage(current, result.items));
      const step = result.nextOffset > offset ? result.nextOffset : offset + 40;
      const refreshing = offset === 0 && result.cached;
      if (refreshing) {
        // La copia en disco pinta al instante, pero «hay más» solo vale con la lectura en vivo: hasta entonces
        // la carpeta sigue ocupada (no salen páginas paralelas con otro orden) y las peticiones esperan en pending.
        void readChatVault({ data: { creatorId: requestCreatorId, threadKey: selected.threadKey, listId, offset, refresh: true } }).then((fresh) => {
          if (!stillCurrent()) return;
          setOfVault(fresh.items);
          if (fresh.items.length === 0 && listId !== "all" && fresh.reason === VAULT_FOLDER_READ_ERROR) setError(fresh.reason);
          setVaultReload((value) => value + 1);
          const freshStep = fresh.nextOffset > offset ? fresh.nextOffset : offset + 40;
          vaultPage.current = { listId, offset: fresh.hasMore ? freshStep : -1, busy: false };
          setVaultMore(fresh.hasMore);
        }).catch(() => {
          if (!stillCurrent()) return;
          vaultPage.current = { listId, offset: result.hasMore ? step : -1, busy: false };
        }).finally(() => {
          if (!stillCurrent()) return;
          const pending = takeVaultPending();
          if (pending) void loadOfVault(pending.listId, pending.offset);
        });
      }
      setVaultReload((value) => value + 1);
      setThumbPage({ listId, offset });
      vaultPage.current = { listId, offset: result.hasMore ? step : -1, busy: refreshing };
      setVaultMore(result.hasMore);
      if (offset === 0 && result.items.length === 0 && listId === "all") setError(result.reason ?? "La bóveda de OnlyFans ha llegado vacía.");
      // CDF-49: con la copia en caché y la lectura en vivo en marcha, el error espera a la respuesta en vivo.
      if (offset === 0 && result.items.length === 0 && listId !== "all" && result.reason === VAULT_FOLDER_READ_ERROR && !result.cached) setError(result.reason);
    } catch (err) {
      if (!stillCurrent()) return;
      vaultPage.current = { listId, offset, busy: false };
      if (offset === 0) setOfVault([]);
      setVaultMore(false);
      setError(sessionErrorText(err));
    } finally {
      if (stillCurrent()) {
        setVaultReading(false);
        const pending = takeVaultPending();
        if (pending) void loadOfVault(pending.listId, pending.offset);
      }
    }
  }

  function savePending(scheduledAt: string | null) {
    if (!selected || !draft.trim()) return;
    const body = draft.trim();
    const price = draftPrice;
    const label = priceLabel;
    const files = attachments;
    replaceDraft("");
    setDraftPrice(null);
    setPriceLabel(null);
    setScheduleAt("");
    setPanel(null);
    setDialog(null);
    setAttachments([]);
    void recordChatOutbound({
      data: {
        creatorId: selected.creatorId,
        fanKey: selected.fanKey,
        threadKey: selected.threadKey,
        body,
        priceCents: price,
        ofMessageKey: null,
        scheduledAt,
      },
    }).then(() => {
      for (const file of files) {
        if (file.url) URL.revokeObjectURL(file.url);
      }
      return refresh();
    }).catch((err: unknown) => {
      replaceDraft(body);
      setDraftPrice(price);
      setPriceLabel(label);
      setAttachments(files);
      setError(sessionErrorText(err));
    });
  }

  function insertAtCursor(token: string) {
    const node = draftBox.current;
    if (!node) {
      setDraft(`${draft}${token}`);
      return;
    }
    restoreSelection();
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !node.contains(selection.anchorNode)) {
      node.append(document.createTextNode(token));
    } else {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const text = document.createTextNode(token);
      range.insertNode(text);
      range.setStartAfter(text);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      savedRange.current = range.cloneRange();
    }
    setDraft(draftPlain(node));
  }

  function addFiles(files: File[]) {
    setAttachments((current) => [
      ...current,
      ...files.map((file) => ({
        id: `${file.name}-${file.size}-${crypto.randomUUID()}`,
        url: URL.createObjectURL(file),
        name: file.name,
        kind: file.type.startsWith("video/") ? "video" as const : "image" as const,
      })),
    ]);
    setPanel(null);
  }

  function attachVault(item: { id: string; title: string; creatorId?: string | null; seconds?: number | null; offerLabel?: string | null; dateLabel?: string | null }) {
    const pieces = acceptedVaultPieces(threadCreator, [
      { id: item.id, title: item.title, creatorId: item.creatorId ?? null, seconds: item.seconds ?? null, offerLabel: item.offerLabel ?? null, dateLabel: item.dateLabel ?? null },
    ]);
    if (pieces.length === 0) return;
    const priced = draftPrice != null && draftPrice > 0;
    setAttachments((current) => {
      const next = [...current];
      for (const piece of pieces) {
        if (next.some((file) => file.id === `vault-${piece.id}`)) continue;
        next.push({ id: `vault-${piece.id}`, url: null, name: vaultPieceName(piece.title), kind: "vault" as const, free: !priced, seconds: piece.seconds, offerLabel: piece.offerLabel, dateLabel: piece.dateLabel });
      }
      return next;
    });
    setPanel(null);
  }

  function toggleVaultOffer(id: string) {
    const file = attachments.find((item) => item.id === id);
    if (!file || file.kind !== "vault") return;
    const toPaid = file.free !== false;
    if (toPaid && (draftPrice == null || draftPrice <= 0)) {
      offerPriceId.current = id;
      setPanel(null);
      setDialog("precio");
      return;
    }
    setAttachments((current) => current.map((item) => item.id === id ? { ...item, free: !toPaid } : item));
  }

  function removeAttachment(id: string) {
    setAttachments((current) => {
      const hit = current.find((file) => file.id === id);
      if (hit?.url) URL.revokeObjectURL(hit.url);
      return current.filter((file) => file.id !== id);
    });
  }

  // Callback estable para las filas memorizadas de la lista de chats.
  const chooseThreadRef = useRef(chooseThread);
  chooseThreadRef.current = chooseThread;
  const onChooseThread = useCallback((creatorId: string, threadKey: string) => chooseThreadRef.current({ creatorId, threadKey }), []);
  function chooseThread(thread: { creatorId: string; threadKey: string }) {
    setReplyTarget(null);
    inbox.choose({ id: `${thread.creatorId}:${thread.threadKey}` });
    openMobileThread();
  }

  /** Solo en móvil: abre el hilo encima de la lista y deja una entrada en el historial. En escritorio no hace nada. */
  function openMobileThread() {
    if (typeof window === "undefined" || mobileThread || !isMobileChat(window.matchMedia?.bind(window))) return;
    pushedThread.current = true;
    void navigate({ to: "/mensajes", search: { hilo: 1 } });
  }

  function closeMobileThread() {
    if (pushedThread.current) {
      pushedThread.current = false;
      router.history.back();
      return;
    }
    void navigate({ to: "/mensajes", search: {}, replace: true });
  }

  useEffect(() => {
    if (!mobileThread) pushedThread.current = false;
    // Móvil: al salir del hilo («atrás») el panel de la bóveda, los GIF, etc. no se queda encima de la lista.
    if (!mobileThread && typeof window !== "undefined" && isMobileChat(window.matchMedia?.bind(window))) setPanel(null);
  }, [mobileThread]);

  /** Solo en móvil, dentro del hilo: abre la ficha del fan con `?hilo=1&ficha=1` (una entrada más en el historial). En escritorio solo abre el panel. */
  function openInsights(tab: "Insights" | "Ventas" | "Notas") {
    setInsightsTab(tab);
    setInsightsOpen(true);
    if (typeof window === "undefined" || !mobileThread || mobileFicha || !isMobileChat(window.matchMedia?.bind(window))) return;
    pushedFicha.current = true;
    void navigate({ to: "/mensajes", search: { hilo: 1, ficha: 1 } });
  }

  /** «Atrás» del móvil, «Volver al chat» y la X hacen lo mismo: quitan la entrada de la ficha y dejan el hilo abierto. */
  function closeInsights() {
    if (mobileFicha && pushedFicha.current) {
      pushedFicha.current = false;
      router.history.back();
      return;
    }
    setInsightsOpen(false);
    if (mobileFicha) void navigate({ to: "/mensajes", search: { hilo: 1 }, replace: true });
  }

  // Quitar `ficha` de la URL (atrás del móvil o del navegador) cierra la ficha y deja el hilo.
  useEffect(() => {
    if (mobileFicha) return;
    pushedFicha.current = false;
    if (mobileThread && isMobileChat(window.matchMedia?.bind(window))) setInsightsOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileFicha]);

  // Con el hilo móvil abierto la barra inferior de la app no se ve ni ocupa sitio (la regla vive en styles.css y solo vale por debajo de `md`).
  useEffect(() => {
    if (!mobileThread) return;
    const root = document.documentElement;
    root.setAttribute("data-chat-thread", "1");
    return () => root.removeAttribute("data-chat-thread");
  }, [mobileThread]);

  // Con el teclado abierto (iOS no encoge 100dvh ni el viewport de layout) el hilo móvil sigue al viewport visual.
  // El padding del composer solo cubre el solape real con la barra de inicio, no se suma otra vez si el viewport visual ya deja el hilo por encima.
  // iOS no siempre avisa de cada cambio (la barra de accesorios del teclado y el desplazamiento de la página llegan tarde o sin evento de `visualViewport`),
  // así que además de los eventos se vuelve a medir al enfocar/desenfocar y, mientras hay teclado o un campo enfocado, cada 150 ms.
  useEffect(() => {
    const el = threadPane.current;
    const vv = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!mobileThread || !el || !vv) return;
    let last = "";
    const editing = () => {
      const active = document.activeElement;
      return active instanceof HTMLElement && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
    };
    const keyboardLikely = () => editing() || vv.height < window.innerHeight - 1;
    const sync = () => {
      const mobile = isMobileChat(window.matchMedia?.bind(window));
      const box = mobile ? visualViewportBox(vv) : null;
      if (mobile && keyboardLikely()) {
        // iOS puede desplazar la página o el contenedor `overflow-hidden` para enseñar el campo enfocado: se devuelve todo a 0 para que no asome lo que hay detrás.
        if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
        for (let node: HTMLElement | null = el.parentElement; node; node = node.parentElement) if (node.scrollTop) node.scrollTop = 0;
      }
      const pad = mobile
        ? Math.round(visibleSafeAreaBottom({
          visualHeight: vv.height,
          visualTop: Math.max(0, vv.offsetTop),
          innerHeight: window.innerHeight,
          screenHeight: window.screen.height,
          safeBottom: measureSafeAreaBottom(document),
        }))
        : null;
      const key = `${box?.height ?? ""}|${box?.top ?? ""}|${pad ?? ""}`;
      if (key === last) return;
      last = key;
      if (box) {
        el.style.height = box.height;
        el.style.top = box.top;
        el.style.bottom = "auto";
        el.style.setProperty("--vvh", box.height);
        el.style.setProperty("--vvtop", box.top);
      } else {
        el.style.removeProperty("height");
        el.style.removeProperty("top");
        el.style.removeProperty("bottom");
        el.style.removeProperty("--vvh");
        el.style.removeProperty("--vvtop");
      }
      if (pad != null) el.style.setProperty("--composer-safe", `${pad}px`);
      else el.style.removeProperty("--composer-safe");
    };
    let poll: ReturnType<typeof setInterval> | undefined;
    let settle: ReturnType<typeof setTimeout>[] = [];
    let frame = 0;
    const watch = () => {
      const needed = keyboardLikely();
      if (needed && poll === undefined) poll = setInterval(() => { sync(); watch(); }, 150);
      else if (!needed && poll !== undefined) { clearInterval(poll); poll = undefined; }
    };
    const onFocusChange = () => {
      sync();
      watch();
      settle.forEach(clearTimeout);
      settle = [60, 200, 400, 800, 1500].map((delay) => setTimeout(() => { sync(); watch(); }, delay));
      // iOS anima el teclado: durante ~600 ms se vuelve a medir en cada fotograma.
      cancelAnimationFrame(frame);
      const until = performance.now() + 600;
      const tick = () => {
        sync();
        if (performance.now() < until) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };
    const onViewport = () => { sync(); watch(); };
    sync();
    vv.addEventListener("resize", onViewport);
    vv.addEventListener("scroll", onViewport);
    window.addEventListener("resize", onViewport);
    window.addEventListener("orientationchange", onFocusChange);
    window.addEventListener("pageshow", onFocusChange);
    document.addEventListener("focusin", onFocusChange);
    document.addEventListener("focusout", onFocusChange);
    return () => {
      vv.removeEventListener("resize", onViewport);
      vv.removeEventListener("scroll", onViewport);
      window.removeEventListener("resize", onViewport);
      window.removeEventListener("orientationchange", onFocusChange);
      window.removeEventListener("pageshow", onFocusChange);
      document.removeEventListener("focusin", onFocusChange);
      document.removeEventListener("focusout", onFocusChange);
      if (poll !== undefined) clearInterval(poll);
      cancelAnimationFrame(frame);
      settle.forEach(clearTimeout);
      el.style.removeProperty("height");
      el.style.removeProperty("top");
      el.style.removeProperty("bottom");
      el.style.removeProperty("--vvh");
      el.style.removeProperty("--vvtop");
      el.style.removeProperty("--composer-safe");
    };
  }, [mobileThread]);

  function fanNickname(creatorId: string, fanKey: string | null): string | null {
    if (!fanKey) return null;
    return (data?.profiles ?? []).find((item) => item.creatorId === creatorId && item.fanKey === fanKey)?.nickname ?? null;
  }

  /** Rellena {nombre}, {nombrecompleto} y {usuario} de un guion con los datos de este fan. Lo que falta se queda y se avisa. */
  function fillScript(text: string, thread: { creatorId: string; fanKey: string | null; fanName: string | null; fanHandle: string | null } | null | undefined): string {
    if (!thread) return text;
    const filled = fillFanTokens(text, { nickname: fanNickname(thread.creatorId, thread.fanKey), name: thread.fanName, handle: thread.fanHandle });
    setComposerError(filled.missing.length ? `Este fan no tiene ${filled.missing.join(" ni ")} guardado: cambia la etiqueta entre llaves a mano.` : null);
    return filled.text;
  }

  function fanTitle(thread: { creatorId: string; fanKey: string | null; fanName: string | null; fanHandle: string | null }): string {
    return fanNickname(thread.creatorId, thread.fanKey) || thread.fanName || thread.fanHandle || "Fan";
  }
  const searchingFans = listQuery.trim().length > 0;
  const localHits = searchingFans
    ? filterChatFans(
      threads.map((thread) => ({ ...thread, nickname: fanNickname(thread.creatorId, thread.fanKey) })),
      listQuery,
      inboxCreator,
    ).filter((thread) => showHidden || !marks.hidden.includes(threadMark(thread.creatorId, thread.threadKey)))
    : visible;
  const listed = searchingFans
    ? mergeChatSearchHits(localHits, ofHits, threads, inboxCreator, (thread) => showHidden || !marks.hidden.includes(threadMark(thread.creatorId, thread.threadKey)), threadFromSearchHit)
    : visible;

  ofSearchLive.current = { creator: inboxCreator, query: listQuery };

  function searchOnOf() {
    const creator = inboxCreator;
    if (!creator || !canSearchChatsOnOnlyFans(listQuery)) return;
    const sent = { creator, query: listQuery };
    if (ofInflight.current && searchResponseCurrent(ofInflight.current, sent)) return;
    ofInflight.current = sent;
    const current = () => searchResponseCurrent(sent, ofSearchLive.current);
    ofTriedQuery.current = listQuery.trim();
    setOfBusy(true);
    setOfNote(null);
    void searchCreatorChats({ data: { creatorId: creator, query: listQuery } }).then((result) => {
      if (!current()) return;
      setOfHits(result.hits.filter((hit) => hit.creatorId === creator));
      setOfNote(result.reason ?? (result.hits.length === 0 ? "Sin resultados en OnlyFans." : "Resultados de OnlyFans."));
      if (result.ok && result.hits.length > 0) void refresh();
    }).catch((err: unknown) => {
      if (!current()) return;
      setOfNote(sessionErrorText(err));
    }).finally(() => {
      // Si ya salió otra búsqueda más nueva, ella es la que apaga «Buscando…».
      if (ofInflight.current === sent) {
        ofInflight.current = null;
        setOfBusy(false);
      }
    });
  }

  // CDF-51: busca también en OnlyFans aunque haya resultados en la bandeja cargada, para sacar fans antiguos.
  useEffect(() => {
    if (!searchingFans || !canSearchChatsOnOnlyFans(listQuery) || !inboxCreator) return;
    if (ofTriedQuery.current === listQuery.trim()) return;
    const timer = setTimeout(() => searchOnOf(), 500);
    return () => clearTimeout(timer);
  }, [listQuery, inboxCreator, searchingFans, ofBusy]);

  function messageAuthorName(message: { fromFan: boolean; authorName: string | null }): string {
    if (message.fromFan) return selected ? fanTitle(selected) : "Fan";
    return message.authorName?.trim() || "Tú";
  }

  // Callback estable para las filas memorizadas: siempre llama a la versión actual de runMessageMenu.
  const runMessageMenuRef = useRef(runMessageMenu);
  runMessageMenuRef.current = runMessageMenu;
  const onMessageMenu = useCallback((message: ThreadMessageData, action: MessageMenuAction) => {
    void runMessageMenuRef.current(message, action);
  }, []);
  async function runMessageMenu(message: {
    creatorId: string;
    threadKey: string;
    messageKey: string;
    fanKey?: string | null;
    fromFan: boolean;
    body: string;
    sentAt?: string;
    authorName: string | null;
    liked?: boolean | null;
  }, action: MessageMenuAction) {
    if (action === "copy") {
      await copyText(message.body);
      return;
    }
    if (action === "reply") {
      setReplyTarget({
        messageKey: message.messageKey,
        name: messageAuthorName(message),
        body: message.body,
        sentAt: message.sentAt ?? "",
      });
      draftBox.current?.focus();
      return;
    }
    if (action === "unsend") {
      setUnsendTarget({ creatorId: message.creatorId, threadKey: message.threadKey, messageKey: message.messageKey, fanKey: message.fanKey });
      return;
    }
    if (action === "report") {
      const username = (selected ? fanTitle(selected) : message.authorName) || "Fan";
      setReportTarget({ creatorId: message.creatorId, threadKey: message.threadKey, messageKey: message.messageKey, fanKey: message.fanKey, username });
      setReportReasons([]);
      setReportReasonsError(null);
      setReportReasonsLoading(true);
      void listChatMessageReportReasons({ data: { creatorId: message.creatorId } }).then((result) => {
        setReportReasons(result.reasons ?? []);
        setReportReasonsError(result.ok ? null : (result.reason ?? "No se pudieron cargar los motivos."));
      }).catch((error) => {
        setReportReasonsError(sessionErrorText(error));
      }).finally(() => setReportReasonsLoading(false));
      return;
    }
    if (!selected) return;
    await submitMessageAction(message, action);
  }

  async function submitMessageAction(message: {
    creatorId: string;
    threadKey: string;
    messageKey: string;
    fanKey?: string | null;
  }, action: MessageMenuAction, extra?: Record<string, unknown>) {
    if (!selected) return;
    const key = `${message.creatorId}:${message.messageKey}`;
    setMenuBusyKey(key);
    setComposerError(null);
    try {
      const result = await runChatMessageAction({
        data: {
          creatorId: message.creatorId,
          threadKey: message.threadKey,
          request: { action, messageId: message.messageKey, fanId: message.fanKey || selected.fanKey || "", ...extra },
        },
      });
      if (!result.ok) {
        const reason = result.reason ?? "No se pudo completar.";
        setComposerError(reason);
        toast.error(reason);
        return;
      }
      if (result.liked !== undefined) setLikedOverride((current) => ({ ...current, [key]: result.liked === true }));
      if (result.hidden) setHiddenKeys((current) => ({ ...current, [key]: true }));
      if (result.pinned !== undefined) setPinnedOverride((current) => ({ ...current, [key]: result.pinned === true }));
      if (result.bookmarked !== undefined) setBookmarkedOverride((current) => ({ ...current, [key]: result.bookmarked === true }));
      if (result.unsended) {
        setUnsendedOverride((current) => ({
          ...current,
          [key]: { name: result.unsendedByName?.trim() || "un empleado", at: result.unsendedAt ?? new Date().toISOString() },
        }));
      }
      toast.success(messageActionToast(action));
    } catch (error) {
      const reason = sessionErrorText(error);
      setComposerError(reason);
      toast.error(reason);
    } finally {
      setMenuBusyKey(null);
    }
  }

  function flagFor(thread: { creatorId: string; fanKey: string | null }) {
    return thread.fanKey ? flags.find((item) => item.creatorId === thread.creatorId && item.fanKey === thread.fanKey) ?? null : null;
  }

  function isMuted(thread: { creatorId: string; fanKey: string | null; threadKey: string }): boolean {
    return flagFor(thread)?.muted === true || marks.muted.includes(threadMark(thread.creatorId, thread.threadKey));
  }

  useEffect(() => {
    if (!data) return;
    const ids = incomingFanMessageAlertIds(chatAlertSnap.current, data, isMuted);
    if (ids.length === 0) return;
    const prefs = parseAlertPrefs(typeof localStorage === "undefined" ? null : localStorage.getItem(ALERT_PREFS_KEY));
    if (prefs.sound) playAlertSound(true);
  }, [data]);

  /** Favorito, avisos y fijado. Solo del CRM: se guardan en la base y los ve todo el equipo. No llaman a OnlyFans. */
  function setFlag(patch: { favorite?: boolean; muted?: boolean; pinned?: boolean }) {
    if (!selected?.fanKey) return;
    const target = { creatorId: selected.creatorId, fanKey: selected.fanKey };
    const key = flagKey(target);
    const next = patchedFlag(flagFor(selected), target, patch, new Date().toISOString());
    // La lista y el icono cambian al pulsar; el servidor confirma después.
    setFlagOverrides((current) => ({ ...current, [key]: next }));
    const settle = () => setFlagOverrides((current) => {
      if (current[key] !== next) return current;
      const { [key]: _done, ...rest } = current;
      return rest;
    });
    void saveFanFlag({ data: { ...target, patch } })
      .then(() => refresh())
      .then(settle, (err: unknown) => { setError(sessionErrorText(err)); settle(); void refresh(); });
  }

  function toggleMuted() {
    if (!selected) return;
    const next = !isMuted(selected);
    const id = threadMark(selected.creatorId, selected.threadKey);
    if (!next && marks.muted.includes(id)) saveMarks({ ...marks, muted: marks.muted.filter((item) => item !== id) });
    setFlag({ muted: next });
  }

  function startRename() {
    if (!selected) return;
    setRenameValue(fanNickname(selected.creatorId, selected.fanKey) ?? "");
    setRenaming(true);
    setFanMenu(true);
  }

  function jumpToMessage(messageKey: string) {
    setFlashKey(messageKey);
    setTimeout(() => {
      const el = threadBox.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageKey)}"]`);
      if (el) {
        stickToBottom.current = false;
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }, 0);
    setTimeout(() => setFlashKey((current) => (current === messageKey ? null : current)), 2500);
  }

  function saveMarks(next: { hidden: string[]; muted: string[] }) {
    setMarks(next);
    localStorage.setItem(CHAT_MARKS_KEY, JSON.stringify(next));
  }

  function toggleMark(kind: "hidden" | "muted") {
    if (kind === "muted") { toggleMuted(); return; }
    if (!selected) return;
    const id = threadMark(selected.creatorId, selected.threadKey);
    const has = marks[kind].includes(id);
    const next = { ...marks, [kind]: has ? marks[kind].filter((item) => item !== id) : [...marks[kind], id] };
    saveMarks(next);
    if (kind === "hidden" && !has) {
      const other = visible.find((thread) => {
        const mark = threadMark(thread.creatorId, thread.threadKey);
        return mark !== id && !next.hidden.includes(mark);
      });
      if (other) inbox.choose({ id: `${other.creatorId}:${other.threadKey}` });
    }
    setFanMenu(false);
  }

  function saveRename() {
    if (!selected?.fanKey) return;
    const current = (data?.profiles ?? []).find((item) => item.creatorId === selected.creatorId && item.fanKey === selected.fanKey);
    const nickname = renameValue.trim();
    void saveFanProfile({
      data: {
        creatorId: selected.creatorId,
        fanKey: selected.fanKey,
        nickname: nickname || null,
        birthday: current?.birthday ?? null,
        timezone: current?.timezone ?? null,
        source: current?.source ?? null,
        salaryCents: current?.salaryCents ?? null,
        lastPayDate: current?.lastPayDate ?? null,
      },
    }).then(() => refresh()).catch((err: unknown) => setError(sessionErrorText(err)));
    setRenaming(false);
    setFanMenu(false);
  }

  /** Las listas y el cambio de lista son lo único del menú que sale a OnlyFans. */
  function runMenu(request: { action: "lists" } | { action: "list"; listId: string; add: boolean; name: string }) {
    if (!selected?.fanKey) return;
    const { creatorId, fanKey } = selected;
    setFanBusy(true);
    setFanActionError(null);
    const { name: listName, ...wire } = request as { action: string; name?: string };
    void runFanChatMenu({ data: { creatorId, fanKey, request: wire } }).then((answer) => {
      if (!answer.ok) {
        setFanActionError(answer.reason ?? "No se ha podido hacer en OnlyFans.");
        return;
      }
      if (request.action === "lists") setFanLists(answer.lists);
      else {
        setListOn((current) => ({ ...current, [`${creatorId}:${fanKey}:${listName}`]: request.add }));
        setListConfirm(null);
        void refresh();
      }
    }).catch((err: unknown) => setFanActionError(sessionErrorText(err))).finally(() => setFanBusy(false));
  }

  function copyFanLink(kind: "perfil" | "chat", href: string) {
    void copyText(href).then((ok) => {
      if (!ok) {
        setFanActionError("No se pudo copiar el enlace.");
        return;
      }
      setFanActionError(null);
      setCopiedLink(kind);
      setTimeout(() => setCopiedLink((current) => (current === kind ? null : current)), 2000);
    });
  }

  // Herramientas del fan: en escritorio bajo el nombre; en móvil en una fila propia desplazable bajo la cabecera.
  const fanTools = selected ? (
    <>
                    {headerOnline ? (
                      <span className="inline-flex items-center gap-1.5 font-medium text-[#1d2433]"><span className="h-2 w-2 rounded-full bg-[#22c55e]" aria-hidden />Disponible ahora</span>
                    ) : headerSeen ? (
                      <>
                        <span className="truncate max-md:hidden">{headerSeen}</span>
                        {/* Móvil: abreviado y entero («Visto 5 min»), sin cortar. */}
                        <span className="mr-1.5 shrink-0 md:hidden" title={headerSeen}>{headerSeen.replace(/^Visto hace un momento$/, "Visto ahora").replace(/^Visto hace /, "Visto ")}</span>
                      </>
                    ) : null}
                    {selected.fanKey ? (
                      <>
                        <span className="mx-1.5 h-4 w-px shrink-0 bg-[#e3e7ee] max-md:mx-0" aria-hidden />
                        <button type="button" aria-label="Favorito" aria-pressed={flagFor(selected)?.favorite === true} title="Favorito (CRM)" className={`rounded p-1 text-[#8a93a3] transition-colors hover:text-[#1d2433] ${flagFor(selected)?.favorite ? "!text-[#f5a300]" : ""}`} onClick={() => setFlag({ favorite: !(flagFor(selected)?.favorite === true) })}><Star className="h-4 w-4" fill={flagFor(selected)?.favorite ? "currentColor" : "none"} /></button>
                        <span className="mx-1.5 h-4 w-px shrink-0 bg-[#e3e7ee] max-md:mx-0" aria-hidden />
                        <button type="button" aria-label={isMuted(selected) ? "Activar avisos" : "Silenciar avisos"} aria-pressed={isMuted(selected)} title={isMuted(selected) ? "Avisos silenciados (CRM)" : "Silenciar avisos (CRM)"} className={`rounded p-1 text-[#8a93a3] transition-colors hover:text-[#1d2433] ${isMuted(selected) ? "!text-[#b42318]" : ""}`} onClick={toggleMuted}>{isMuted(selected) ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}</button>
                        <span className="mx-1.5 h-4 w-px shrink-0 bg-[#e3e7ee] max-md:mx-0" aria-hidden />
                        <button type="button" aria-label="Nota" title="Nota de la creadora" className="rounded p-1 text-[#8a93a3] transition-colors hover:text-[#1d2433]" onClick={() => openInsights("Notas")}><StickyNote className="h-4 w-4" /></button>
                        <span className="mx-1.5 h-4 w-px shrink-0 bg-[#e3e7ee] max-md:mx-0" aria-hidden />
                        <button type="button" aria-label={flagFor(selected)?.pinnedAt ? "Desfijar chat" : "Fijar chat"} aria-pressed={Boolean(flagFor(selected)?.pinnedAt)} title="Fijar arriba de la lista (CRM)" className={`rounded p-1 text-[#8a93a3] transition-colors hover:text-[#1d2433] ${flagFor(selected)?.pinnedAt ? "!text-[#2456c7]" : ""}`} onClick={() => setFlag({ pinned: !flagFor(selected)?.pinnedAt })}><Pin className="h-4 w-4" fill={flagFor(selected)?.pinnedAt ? "currentColor" : "none"} /></button>
                      </>
                    ) : null}
                    <span className="mx-1.5 h-4 w-px shrink-0 bg-[#e3e7ee] max-md:mx-0" aria-hidden />
                    <button type="button" className="inline-flex items-center gap-1 rounded p-1 text-[#8a93a3] transition-colors hover:text-[#1d2433]" onClick={() => setGalleryOpen(true)}><Images className="h-4 w-4" aria-hidden /><span className="text-xs max-md:sr-only">Galería</span></button>
                    <span className="mx-1.5 h-4 w-px shrink-0 bg-[#e3e7ee] max-md:mx-0" aria-hidden />
                    <button type="button" className="inline-flex items-center gap-1 rounded p-1 text-[#8a93a3] transition-colors hover:text-[#1d2433]" aria-pressed={findOpen} onClick={() => setFindOpen((open) => !open)}><Search className="h-4 w-4" aria-hidden /><span className="text-xs max-md:sr-only">Encontrar</span></button>
    </>
  ) : null;

  return (
    <div className="absolute inset-0 flex min-h-0 overflow-hidden bg-white text-[#1c2333]">
      <section className={`flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden border-r border-[#e6e8ee] md:w-[340px] md:shrink-0 ${mobileThread ? "max-md:invisible" : ""}`}>
        <div className="shrink-0 space-y-3 border-b border-[#e6e8ee] px-3 py-3">
          <ChatListSearch
            key={inboxCreator ?? "none"}
            creatorName={creatorName}
            query={listQuery}
            onQuery={(value) => { setListQuery(value); setOfHits([]); setOfNote(null); ofTriedQuery.current = ""; }}
            ofBusy={ofBusy}
            ofNote={ofNote}
            onSearchOf={inboxCreator ? searchOnOf : undefined}
          />
          <div className="flex gap-2">
            <div className="relative">
              <button type="button" onClick={() => void toggleOnline()} className={`rounded-lg px-3 py-1.5 text-xs font-medium ${onlineOpen ? "bg-[#3b6cff] text-white" : "bg-[#eef2ff] text-[#2456c7]"}`}>Fans en línea{onlineCount == null ? "" : ` ${onlineCount}`}</button>
              {onlineOpen ? (
                <OnlineFansPanel
                  busy={onlineBusy}
                  note={onlineNote}
                  fans={onlineFans}
                  sendEnabled={onlineSend.enabled}
                  sendReason={onlineSend.reason}
                  onRefresh={() => void loadOnlineFans()}
                  onOpenChat={openOnlineFan}
                  cap={onlineCap}
                  onSend={sendAllOnline}
                  onCancel={(batchId) => void cancelAllOnline(batchId)}
                />
              ) : null}
            </div>
            <button
              ref={notesButton}
              type="button"
              className="relative inline-flex items-center gap-1.5 rounded-lg bg-[#1f9d55] px-3 py-1.5 text-xs font-medium text-white"
              onClick={() => { placeNotes(); setNotesOpen((open) => !open); if (inboxCreator) void ensureNoticeTab({ data: { creatorId: inboxCreator, tab: noteFilter } }).catch(() => undefined); void loadNotes(); }}
            >
              <Bell className="h-3.5 w-3.5" />
              Notificaciones
              {noticeCount > 0 ? <span className="min-w-5 rounded-full bg-white px-1 text-center text-[10px] font-semibold tabular-nums text-[#1f9d55]" aria-label={`${noticeCount} notificaciones`}>{noticeCount}</span> : null}
            </button>
            {notesOpen ? createPortal(
              <>
                <button type="button" aria-label="Cerrar notificaciones" className="fixed inset-0 z-40 cursor-default" onClick={() => setNotesOpen(false)} />
                <div className="fixed z-50 flex max-h-[min(560px,70vh)] w-[440px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-xl border border-[#e6e8ee] bg-white shadow-xl" style={{ top: notesPos.top, left: notesPos.left }}>
                  <div className="flex items-center justify-between px-4 py-3">
                    <h2 className="text-base font-semibold">Notificaciones</h2>
                    <button type="button" aria-label="Actualizar notificaciones" className="grid h-8 w-8 place-items-center rounded-full text-[#6d7585] hover:bg-[#f4f7ff]" onClick={() => void loadNotes()}><RefreshCw className="h-4 w-4" /></button>
                  </div>
                  <NoteTabRow filter={noteFilter} counts={noteCounts} onSelect={(id) => { setNoteFilter(id); if (inboxCreator) void ensureNoticeTab({ data: { creatorId: inboxCreator, tab: id } }).catch(() => undefined); void loadNotes(id); }} />
                  <ul className="min-h-0 flex-1 divide-y divide-[#eceff3] overflow-y-auto px-4">
                    {noteNotice ? <li className="py-6 text-sm text-[#8a5a12]">{noteNotice}</li> : null}
                    {notes == null && !noteNotice ? <li className="py-6 text-sm text-[#6d7585]">Sin datos</li> : null}
                    {notes != null && !noteNotice && panelNotes(notes, inboxCreator, noteFilter).length === 0 ? <li className="py-6 text-sm text-[#6d7585]">Sin notificaciones</li> : null}
                    {panelNotes(notes, inboxCreator, noteFilter).map((item) => {
                      const thread = notesForCreator(data?.threads ?? [], inboxCreator).find((row) => row.creatorId === item.creatorId && (
                        (item.threadKey != null && row.threadKey === item.threadKey)
                        || (item.fanKey != null && (row.fanKey === item.fanKey || row.threadKey === item.fanKey || row.fanHandle?.replace(/^@/, "") === item.fanKey))
                      ));
                      const handle = item.fanHandle ?? thread?.fanHandle?.replace(/^@/, "") ?? null;
                      const card = chatFanCardFor(fanCards.fans, item.creatorId, item.fanKey);
                      const face = noticeFace({
                        avatarUrl: item.avatarUrl,
                        renewAuto: item.renewAuto ?? null,
                        threadAvatar: thread?.avatarUrl ?? null,
                        threadRenew: thread?.renewAuto ?? null,
                        cardRenew: card?.renewAuto ?? null,
                      });
                      const reply = notificationReplyLine({
                        creatorId: item.creatorId,
                        fanKey: item.fanKey,
                        occurredAt: item.occurredAt,
                        messages: accountMessages,
                      });
                      return (
                        <li key={`${item.creatorId}:${item.key}`}>
                          <NotificationFanCard
                            item={item}
                            handle={handle}
                            avatarUrl={face.avatarUrl}
                            renew={face.renewAuto}
                            reply={reply}
                            onChat={thread && notificationOpensChat(item.kind) ? () => openNote(item) : undefined}
                            onSeen={item.seen ? undefined : () => markNotes([item])}
                            onMessage={item.kind === "ppv" && item.messageRef ? () => setPurchaseNote(item) : undefined}
                          />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </>,
              document.body,
            ) : null}
            {purchaseNote?.messageRef ? (
              <PurchaseMessageDialog
                creatorId={purchaseNote.creatorId}
                creatorName={creators.find((creator) => creator.id === purchaseNote.creatorId)?.name ?? "Cuenta"}
                fanKey={purchaseNote.fanKey}
                threadKey={purchaseNote.threadKey}
                messageRef={purchaseNote.messageRef}
                onClose={() => setPurchaseNote(null)}
                onCompose={(mode) => {
                  const thread = (data?.threads ?? []).find((row) => row.creatorId === purchaseNote.creatorId && (
                    (purchaseNote.threadKey != null && row.threadKey === purchaseNote.threadKey)
                    || (purchaseNote.fanKey != null && (row.fanKey === purchaseNote.fanKey || row.threadKey === purchaseNote.fanKey))
                  ));
                  if (thread) chooseThread(thread);
                  const draftText = purchaseComposeDraft(mode, scripts.map((script) => ({ body: script.steps[0]?.text ?? "" })));
                  setPurchaseNote(null);
                  setNotesOpen(false);
                  requestAnimationFrame(() => {
                    if (draftText.text) replaceDraft(fillScript(draftText.text, thread));
                    draftBox.current?.focus();
                  });
                }}
              />
            ) : null}
          </div>
          <div className="flex gap-2">
            {([
              ["todos", "Todos", pills.todos],
              ["sin-leer", "Sin leer", pills.sinLeer],
              ["propinas", "Con propinas", pills.propinas],
            ] as const).map(([id, label, count]) => (
              <button key={id} type="button" onClick={() => setFilter(id)} className={`rounded-full px-3 py-1 text-xs ${filter === id ? "bg-[#3b6cff] text-white" : "bg-[#f3f4f6] text-[#6d7585]"}`} aria-pressed={filter === id}>
                {label} {viewBlocked ? "" : count == null ? "· Sin datos" : accountFigure({ sessionRejected: false, connection: "live" }, count)}
              </button>
            ))}
            {sessionNotices.length > 0 && !viewBlocked ? <p className="w-full text-[10px] text-[#8a5a12]">{sessionNotices.join(" · ")}</p> : null}
            {marks.hidden.length > 0 ? (
              <button type="button" onClick={() => setShowHidden((open) => !open)} className={`rounded-full px-3 py-1 text-xs ${showHidden ? "bg-[#3b6cff] text-white" : "bg-[#f3f4f6] text-[#6d7585]"}`}>Ocultos {marks.hidden.length}</button>
            ) : null}
          </div>
        </div>
        {error ? <p className="shrink-0 px-4 text-sm text-[#8a5a12]">{error}</p> : null}
        <div className="min-h-0 flex-1 overflow-y-auto" onScroll={(event) => {
          const node = event.currentTarget;
          if (node.scrollHeight - node.scrollTop - node.clientHeight > 48 || listLock.current) return;
          const creator = inboxCreator;
          if (!creator) return;
          if (listEnd[creator] || searchingFans) return;
          listLock.current = true;
          setListLoading(true);
          void loadMoreChats({ data: { creatorId: creator } }).then((result) => {
            if (result?.done) setListEnd((current) => ({ ...current, [creator]: true }));
            return refresh();
          }).catch(() => undefined).finally(() => {
            listLock.current = false;
            setListLoading(false);
          });
        }}>
        {listed.length === 0 ? (
          <p className="px-4 py-8 text-sm text-[#6d7585]">{searchingFans ? (ofBusy ? "Buscando en OnlyFans…" : "Sin resultados") : viewBlocked ? blockedLabel : sessionNotices.length > 0 && threads.length === 0 ? sessionNotices.join(" · ") : threads.length === 0 ? syncPhaseLabel(syncPhase) : "Sin datos"}</p>
        ) : (
          <ul>
            {listed.map((thread) => {
              const unread = unreadChatRow(thread.unread);
              const online = fanShowsOnline(thread.online, thread.lastSeenAt, presenceNow, fanListedOnline(onlineKeys, thread.fanKey, thread.threadKey));
              const seen = lastSeenLabel(thread.lastSeenAt, presenceNow, online);
              return (
              <ChatListRow
                key={`${thread.creatorId}:${thread.threadKey}`}
                creatorId={thread.creatorId}
                threadKey={thread.threadKey}
                active={selected?.threadKey === thread.threadKey && selected.creatorId === thread.creatorId}
                title={fanTitle(thread)}
                avatarUrl={thread.avatarUrl}
                online={online}
                seen={seen}
                spendThread={thread.spentCents}
                spendCard={chatFanCardFor(fanCards.fans, thread.creatorId, thread.fanKey)?.spentCents ?? null}
                spendFetched={thread.fanKey ? fetchedSpend[`${thread.creatorId}:${thread.fanKey}`] ?? null : null}
                unreadBold={unread.bold}
                unreadBadge={unread.badge ?? null}
                pinned={Boolean(flagFor(thread)?.pinnedAt)}
                favorite={Boolean(flagFor(thread)?.favorite)}
                muted={isMuted(thread)}
                offline={thread.online === false}
                handle={thread.fanHandle}
                excerpt={thread.excerpt}
                lastMessageAt={thread.lastMessageAt}
                onChoose={onChooseThread}
              />
              );
            })}
          </ul>
        )}
        {listLoading ? (
          // Indicador funcional mientras llega la página siguiente. El diseño final lo hace Diseño.
          <div role="status" aria-label="Cargando más conversaciones" className="flex justify-center gap-1 py-4">
            {[0, 150, 300].map((delay) => <span key={delay} className="h-2 w-2 animate-bounce rounded-full bg-[#00aff0]" style={{ animationDelay: `${delay}ms` }} />)}
          </div>
        ) : null}
        </div>
      </section>
      <section
        ref={threadPane}
        data-mobile-thread={mobileThread ? "1" : undefined}
        className={`${mobileThread ? "fixed inset-x-0 top-0 z-50 flex h-dvh bg-white" : "hidden"} min-h-0 min-w-0 flex-1 md:static md:z-auto md:flex md:h-full`}
      >
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="relative flex shrink-0 items-center justify-between gap-2 border-b border-[#e6e8ee] px-2 py-2 md:gap-3 md:px-4 md:py-3">
              <div className="flex min-w-0 items-center gap-2 md:gap-3">
                <button type="button" aria-label="Volver a los chats" title="Volver a los chats" className="-ml-1 grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#1d2433] hover:bg-[#f1f4fa] md:hidden" onClick={closeMobileThread}><ChevronLeft className="h-6 w-6" /></button>
                {selected ? <FanFace name={fanTitle(selected)} url={selected.avatarUrl} online={headerOnline} /> : null}
                <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-1">
                <button type="button" className="block max-w-full truncate text-left text-lg font-semibold tracking-[-0.01em]" onClick={() => { setFanMenu((open) => !open); setRenaming(false); setFanAction(null); setListConfirm(null); setFanActionError(null); }} aria-expanded={fanMenu} aria-label="Opciones del fan">
                  {selected ? fanTitle(selected) : syncPhaseLabel(syncPhase)}
                </button>
                {selected?.fanKey ? <button type="button" aria-label="Renombrar fan" title="Renombrar (solo en el CRM)" className="shrink-0 rounded p-1 max-md:p-0.5 text-[#8a93a3] transition-colors hover:text-[#1d2433]" onClick={startRename}><Pencil className="h-3.5 w-3.5" /></button> : null}
                </div>
                {selected ? <div className="mt-0.5 hidden min-w-0 flex-wrap items-center text-xs text-[#6d7585] md:flex">{fanTools}</div> : null}
                </div>
                {fanMenu && selected ? (
                  <>
                    <button type="button" aria-label="Cerrar opciones del fan" className="fixed inset-0 z-20 cursor-default" onClick={() => { setFanMenu(false); setRenaming(false); }} />
                    <div className="absolute right-4 top-full z-30 mt-1 w-72 rounded-xl border border-[#e6e8ee] bg-white py-1 text-sm shadow-lg">
                      <div className="flex items-center gap-2 border-b border-[#e6e8ee] px-4 py-3">
                        <FanFace name={fanTitle(selected)} url={selected.avatarUrl} online={null} size="sm" />
                        <span className="min-w-0 truncate text-[#6d7585]">{selected.fanHandle ? `@${selected.fanHandle.replace(/^@/, "")}` : "Sin usuario"}</span>
                      </div>
                      {renaming ? (
                        <form className="space-y-2 px-4 py-3" onSubmit={(event) => { event.preventDefault(); saveRename(); }}>
                          <input aria-label="Apodo" value={renameValue} onChange={(event) => setRenameValue(event.target.value)} className="h-9 w-full rounded-lg border border-[#e6e8ee] px-2 text-sm" placeholder="Apodo" />
                          <div className="flex justify-end gap-2">
                            <button type="button" className="text-xs text-[#6d7585]" onClick={() => setRenaming(false)}>Cancelar</button>
                            <button type="submit" className="text-xs font-medium text-[#2456c7]" disabled={!selected.fanKey}>Guardar</button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <FanLink item="Copiar enlace del perfil" href={fanProfileUrl(selected.fanHandle, selected.fanKey)} copied={copiedLink === "perfil"} onCopy={(href) => copyFanLink("perfil", href)} />
                          <FanLink item="Copiar enlace del chat" href={fanChatUrl(selected.fanKey)} copied={copiedLink === "chat"} onCopy={(href) => copyFanLink("chat", href)} />
                          <button type="button" className="block w-full px-4 py-3 text-left hover:bg-[#f4f7ff] disabled:text-[#b0b6c0]" disabled={!selected.fanKey} onClick={() => { setRenameValue(fanNickname(selected.creatorId, selected.fanKey) ?? selected.fanName ?? ""); setRenaming(true); }}>Renombrar</button>
                          <div className="my-1 border-t border-[#e6e8ee]" />
                          <button type="button" className="block w-full px-4 py-3 text-left hover:bg-[#f4f7ff]" onClick={() => toggleMark("hidden")}>{marks.hidden.includes(threadMark(selected.creatorId, selected.threadKey)) ? "Mostrar chat" : "Ocultar chat"}</button>
                          <button type="button" className="block w-full px-4 py-3 text-left text-[#2456c7] hover:bg-[#f4f7ff]" onClick={() => { toggleMuted(); setFanMenu(false); }}>{isMuted(selected) ? "Activar avisos" : "Silenciar avisos"}</button>
                          <div className="my-1 border-t border-[#e6e8ee]" />
                          {fanAction === "lists" ? (
                            <div className="px-4 py-3">
                              <button type="button" className="text-xs text-[#6d7585]" onClick={() => { setFanAction(null); setFanActionError(null); }}>Volver</button>
                              <div className="mt-2 space-y-1">
                                {fanBusy && fanLists.length === 0 ? <p className="text-xs text-[#6d7585]">Leyendo las listas de OnlyFans…</p> : null}
                                {fanLists.map((item) => {
                                  const on = listOn[`${selected.creatorId}:${selected.fanKey}:${item.name}`] ?? (selected.lists ?? []).includes(item.name);
                                  return (
                                    <button key={item.id} type="button" disabled={fanBusy || !realSend} title={realSend ? undefined : "Envío real desactivado para esta cuenta"} className="block w-full rounded px-2 py-2 text-left text-sm hover:bg-[#f4f7ff] disabled:opacity-50" onClick={() => setListConfirm({ id: item.id, name: item.name, add: !on })}>
                                      {on ? "Quitar de" : "Añadir a"} {item.name}
                                    </button>
                                  );
                                })}
                              </div>
                              {fanActionError ? <p className="mt-2 text-xs text-[#8a5a12]">{fanActionError}</p> : null}
                            </div>
                          ) : (
                            <>
                              <button type="button" disabled={!selected.fanKey || fanBusy} className="block w-full px-4 py-3 text-left hover:bg-[#f4f7ff] disabled:text-[#b0b6c0]" onClick={() => { setFanAction("lists"); setFanLists([]); setFanActionError(null); runMenu({ action: "lists" }); }}>Añadir o quitar de listas</button>
                              {["Dar un descuento", "Restringir", "Bloquear", "Denunciar"].map((label) => (
                                <button key={label} type="button" disabled title="Próximamente" className="block w-full px-4 py-3 text-left text-[#b0b6c0]">{label}</button>
                              ))}
                              {fanActionError ? <p className="px-4 pb-2 text-xs text-[#8a5a12]">{fanActionError}</p> : null}
                            </>
                          )}
                        </>
                      )}
                    </div>
                    {listConfirm ? (
                      <ConfirmModal
                        title={`${listConfirm.add ? "Añadir a" : "Quitar de"} la lista «${listConfirm.name}»`}
                        text={`Se hará ahora mismo en la cuenta de OnlyFans con ${fanTitle(selected)}.`}
                        confirm={listConfirm.add ? "Añadir" : "Quitar"}
                        busy={fanBusy}
                        error={fanActionError}
                        onCancel={() => { setListConfirm(null); setFanActionError(null); }}
                        onConfirm={() => runMenu({ action: "list", listId: listConfirm.id, add: listConfirm.add, name: listConfirm.name })}
                      />
                    ) : null}
                  </>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {selected ? <button type="button" aria-label="Ficha del fan" title="Ficha del fan" className="rounded-lg px-2.5 py-1 text-xs font-medium text-[#6d7585] hover:bg-[#f1f4fa] hover:text-[#1d2433] max-md:grid max-md:h-10 max-md:w-10 max-md:place-items-center max-md:rounded-full max-md:p-0 max-md:text-[#1d2433]" onClick={() => openInsights("Insights")}><Info className="h-[18px] w-[18px] md:hidden" aria-hidden /><span className="max-md:sr-only">Ficha del fan</span></button> : null}
                <button type="button" aria-label="Recargar" title="Recargar" className="rounded-full p-2 text-[#6d7585] hover:bg-[#f1f4fa] hover:text-[#1d2433]" onClick={() => { setRefreshSpin(true); void Promise.resolve(refresh()).finally(() => setTimeout(() => setRefreshSpin(false), 400)); }}><RefreshCw className={`h-4 w-4 ${refreshSpin ? "animate-spin" : ""}`} aria-hidden /></button>
                <button type="button" aria-label="Menú" title="Menú" className="rounded-full p-2 text-[#6d7585] hover:bg-[#f1f4fa] hover:text-[#1d2433]" onClick={() => { setFanMenu((open) => !open); setRenaming(false); setFanAction(null); setListConfirm(null); setFanActionError(null); }} aria-expanded={fanMenu}><EllipsisVertical className="h-4 w-4" aria-hidden /></button>
              </div>
            </header>
            {selected ? <div data-fan-tools-mobile className="flex shrink-0 items-center overflow-x-auto whitespace-nowrap border-b border-[#e6e8ee] px-2 text-xs text-[#6d7585] md:hidden [&_button]:min-h-10 [&_button]:min-w-10 [&_button]:justify-center">{fanTools}</div> : null}
            {findOpen && selected ? (
              <ChatFindBar
                query={findQuery}
                onQuery={(value) => { setFindQuery(value); setFindIndex(0); const keys = findMessages(messages, value); if (keys.length > 0) jumpToMessage(keys[0]); }}
                count={findKeys.length}
                index={findIndex}
                onStep={(direction) => { const next = stepMatch(findIndex, findKeys.length, direction); setFindIndex(next); if (findKeys[next]) jumpToMessage(findKeys[next]); }}
                onClose={() => { setFindOpen(false); setFindQuery(""); setFindIndex(0); }}
              />
            ) : null}
            {menu && selected ? (
              <div className="shrink-0 border-b border-[#e6e8ee] px-4 py-2 text-xs text-[#6d7585]">
                {headerSyncLabel(syncPhase)}
                {meta?.syncedAt ? ` · ${syncAge(meta.syncedAt)}` : ""}
                {canForce ? (
                  <button
                    type="button"
                    disabled={pending || running}
                    onClick={() => {
                      setPending(true);
                      void syncCreatorChats({ data: { creatorId: selected.creatorId } })
                        .then(() => refresh())
                        .catch((err: unknown) => setError(sessionErrorText(err)))
                        .finally(() => setPending(false));
                    }}
                    className="ml-3 rounded border border-[#e6e8ee] px-2 py-1 disabled:opacity-50"
                  >
                    {pending || running ? "Sincronizando…" : "Forzar sincronización"}
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="relative min-h-0 flex-1">
            {/* Carga del hilo (anteriores o lo que falta): barra fina sin texto arriba del todo. No ocupa sitio ni mueve el scroll. */}
            {openThreadGapBanner(openGap, openThread, olderBusy) ? (
              <div role="status" aria-label="Cargando mensajes" data-thread-loading className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-[#3b6cff]/15">
                <span className="absolute inset-y-0 left-0 w-1/3 animate-[thread-loading_1.1s_ease-in-out_infinite] rounded-full bg-[#3b6cff]" />
              </div>
            ) : null}
            <ol ref={threadBox} data-thread-scroll style={{ scrollBehavior: "auto" }} {...stickBottom.intent} onLoadCapture={stickBottom.follow} onLoadedMetadataCapture={stickBottom.follow} className="h-full space-y-4 overflow-y-auto [overflow-anchor:none] bg-[#fbfcfe] px-[max(1rem,calc((100%-760px)/2))] py-6" onScroll={(event) => {
              const node = event.currentTarget;
              stickBottom.noteScroll(node);
              if (node.scrollTop > 24 || !selected || olderLock.current || historyDone) return;
              olderLock.current = true;
              setOlderBusy(true);
              const creatorId = selected.creatorId;
              const threadKey = selected.threadKey;
              const key = `${creatorId}:${threadKey}`;
              const pull = async () => {
                const page = await loadOlderMessages({ data: { creatorId, threadKey } });
                if (page.retryAfterMs > 0) {
                  await new Promise((resolve) => setTimeout(resolve, page.retryAfterMs));
                  return loadOlderMessages({ data: { creatorId, threadKey } });
                }
                return page;
              };
              void pull().then(async (page) => {
                const stored = await readThreadHistory({ data: { creatorId, threadKey } }).catch(() => null);
                setThreadHistory((current) => keepThread(
                  current,
                  key,
                  (stored?.messages ?? []) as NonNullable<CreatorChatList["messages"]>,
                  stored?.done ?? !page.hasMore,
                ));
                void refresh();
              }).catch(() => undefined).finally(() => {
                olderLock.current = false;
                setOlderBusy(false);
              });
            }}>
              {historyDone ? <li className="text-center text-xs text-[#6d7585]">Inicio de la conversación</li> : null}
              {!selected || (messages.length === 0 && pendingForThread(unmatchedPending(pendingOut), selected).length === 0 && jobList.every((job) => job.creatorId !== selected.creatorId || job.threadKey !== selected.threadKey)) ? <li className="text-sm text-[#6d7585]">{selected ? "Sin datos" : syncPhaseLabel(syncPhase)}</li> : null}
              {withDateSeparators(messages, Date.now()).map(({ message, separator }) => (
                <Fragment key={message.messageKey}>
                  {separator ? (
                    <li className="flex items-center gap-3 py-1 text-[11px] font-medium uppercase tracking-[0.08em] text-[#8a93a3]" data-date-separator={separator} aria-label={separator}>
                      <span className="h-px flex-1 bg-[#e3e7ee]" />
                      <span>{separator}</span>
                      <span className="h-px flex-1 bg-[#e3e7ee]" />
                    </li>
                  ) : null}
                  <ThreadMessageRow message={message} fanLanguage={fanLanguage} watermark={watermarkHandle} hasFind={findOpen || flashKey === message.messageKey} findQuery={findOpen ? findQuery : ""} findActive={activeFindKey === message.messageKey} findFlash={flashKey === message.messageKey} menuBusy={menuBusyKey === `${message.creatorId}:${message.messageKey}`} onMessageMenu={onMessageMenu} />
                </Fragment>
              ))}
              {pendingBesideLocal(pendingForThread(unmatchedPending(pendingOut), selected), jobList).map((item) => {
                const recovered = draftFromPending(item);
                return (
                  <li key={item.id} className="text-right">
                    {item.vault.length > 0 ? <VaultThumbRow creatorId={item.creatorId} pieces={item.vault} /> : null}
                    <p className="inline-block min-w-0 max-w-[70%] rounded-2xl border border-dashed border-[#c5cad6] px-3 py-2 text-sm break-words [overflow-wrap:anywhere] [word-break:normal]">{item.body}</p>
                    {recovered.priceLabel ? <p className="mt-1 text-[10px] text-[#6d7585]">Precio {recovered.priceLabel}</p> : null}
                    <p className="mt-1 text-[10px] text-[#8a5a12]">{pendingCaption(item)}</p>
                    {(() => {
                      const actions = pendingBubbleActions(item, user?.id ?? null, teamAccess?.role ?? null);
                      if (!actions.menu) return null;
                      return (
                        <p className="mt-1 flex justify-end text-[10px]">
                          <PendingSendMenu
                            retry={actions.retry}
                            discard={actions.discard}
                            restore={actions.restore}
                            review={actions.review}
                            markedSent={actions.resolveStale}
                            markedFailed={actions.resolveStale}
                            onRetry={() => retrySend(item.id)}
                            onDiscard={() => void discardSend(item.id)}
                            onRestore={() => restoreDraft(recovered)}
                            onReview={() => void reviewSend(item.id)}
                            onMarkedSent={() => void resolveStale(item.id, "sent")}
                            onMarkedFailed={() => void resolveStale(item.id, "error")}
                          />
                        </p>
                      );
                    })()}
                  </li>
                );
              })}
              {reconcileBubbles(jobList, messages).filter((job) => selected && job.creatorId === selected.creatorId && job.threadKey === selected.threadKey).map((job) => (
                <OutboundBubbleView key={job.clientId} job={job} onRetry={() => retrySend(job.clientId)} onDiscard={() => void discardSend(job.clientId)} onRestore={() => restoreDraft(job)} onReview={job.state === "awaiting" && teamAccess?.role === "owner" ? () => void reviewSend(job.clientId) : undefined} />
              ))}
            </ol>
            </div>
            <form className="relative shrink-0 border-t border-[#e6e8ee] px-[max(0.5rem,calc((100%-760px)/2))] py-3 max-md:pt-2 max-md:pb-[var(--composer-safe,0.5rem)]" onSubmit={(event) => event.preventDefault()}>
              {panel && panel !== "guiones" && panel !== "vault" && panel !== "etiqueta" ? (
                <div role="region" aria-label={panelLabel(panel)} className="absolute inset-x-2 bottom-full z-20 mb-1 max-h-52 overflow-y-auto rounded-xl border border-[#e6e8ee] bg-white p-3 text-sm shadow-lg">
                  <ComposerPanelBody
                    panel={panel}
                    vaultItems={vaultItems}
                    tagCreators={tagCreators}
                    tagQuery={tagQuery}
                    onTagQuery={setTagQuery}
                    textSize={textSize}
                    draft={draft}
                    fanTexts={fanTexts}
                    fanChoice={fanChoice}
                    onFanChoice={setFanChoice}
                    onDraftTranslated={translateDraftInto}
                    canUndoTranslation={draftBeforeTranslation != null}
                    onUndoTranslation={undoDraftTranslation}
                    ofVault={ofVault}
                    vaultReload={vaultReload}
                    creatorId={threadCreator ?? ""}
                    fanKey={selected?.fanKey ?? null}
                    onReadVault={() => void loadOfVault()}
                    onVault={attachVault}
                    onTag={(handle) => { const name = handle.replace(/^@/, "").trim(); setTagHandle(name || null); insertAtCursor(mentionToken(handle)); setPanel(null); }}
                    onFormat={formatCommand}
                    onSize={setTextSize}
                    onEmoji={insertAtCursor}
                  />
                </div>
              ) : null}
              {panel === "vault" && typeof document !== "undefined" ? createPortal(
                <VaultModalFrame onClose={() => setPanel(null)}>
                    <ComposerPanelBody
                      panel={panel}
                      vaultItems={vaultItems}
                      tagCreators={tagCreators}
                      tagQuery={tagQuery}
                      onTagQuery={setTagQuery}
                      textSize={textSize}
                    draft={draft}
                    fanTexts={fanTexts}
                    fanChoice={fanChoice}
                    onFanChoice={setFanChoice}
                    onDraftTranslated={translateDraftInto}
                    canUndoTranslation={draftBeforeTranslation != null}
                    onUndoTranslation={undoDraftTranslation}
                      ofVault={ofVault}
                      vaultReload={vaultReload}
                      creatorId={threadCreator ?? ""}
                      fanKey={selected?.fanKey ?? null}
                      onReadVault={() => void loadOfVault()}
                      onVault={attachVault}
                      onTag={(handle) => { const name = handle.replace(/^@/, "").trim(); setTagHandle(name || null); insertAtCursor(mentionToken(handle)); setPanel(null); }}
                      onFormat={formatCommand}
                      onSize={setTextSize}
                      onEmoji={insertAtCursor}
                      onClose={() => setPanel(null)}
                      reading={vaultReading}
                      thumbPage={thumbPage}
                      onVaultMore={() => { if (vaultPage.current.offset >= 0) void loadOfVault(vaultPage.current.listId, vaultPage.current.offset); }}
                      vaultMore={vaultMore}
                      onOpenFolder={(listId) => void loadOfVault(listId ?? "all", 0)}
                    />
                </VaultModalFrame>,
                document.body,
              ) : panel === "etiqueta" ? (
                <div className="absolute inset-x-2 bottom-full z-20 mb-1 flex max-h-[min(60vh,32rem)] flex-col overflow-hidden rounded-2xl border border-[#e6e8ee] bg-white shadow-xl">
                  <ComposerPanelBody
                    panel={panel}
                    vaultItems={vaultItems}
                    tagCreators={tagCreators}
                    tagQuery={tagQuery}
                    onTagQuery={setTagQuery}
                    textSize={textSize}
                    draft={draft}
                    fanTexts={fanTexts}
                    fanChoice={fanChoice}
                    onFanChoice={setFanChoice}
                    onDraftTranslated={translateDraftInto}
                    canUndoTranslation={draftBeforeTranslation != null}
                    onUndoTranslation={undoDraftTranslation}
                    ofVault={ofVault}
                    vaultReload={vaultReload}
                    creatorId={threadCreator ?? ""}
                    fanKey={selected?.fanKey ?? null}
                    onReadVault={() => void loadOfVault()}
                    onVault={attachVault}
                    onTag={(handle) => { const name = handle.replace(/^@/, "").trim(); setTagHandle(name || null); insertAtCursor(mentionToken(handle)); setPanel(null); }}
                    onFormat={formatCommand}
                    onSize={setTextSize}
                    onEmoji={insertAtCursor}
                    onClose={() => setPanel(null)}
                    reading={vaultReading}
                    thumbPage={thumbPage}
                    onVaultMore={() => { if (vaultPage.current.offset >= 0) void loadOfVault(vaultPage.current.listId, vaultPage.current.offset); }}
                      vaultMore={vaultMore}
                    onOpenFolder={(listId) => void loadOfVault(listId ?? "all", 0)}
                  />
                </div>
              ) : null}
              {showScripts ? (
                <div role="region" aria-label="Panel Guiones" className="absolute inset-x-2 bottom-full z-20 mb-1 max-h-52 overflow-y-auto rounded-xl border border-[#e6e8ee] bg-white p-2 text-sm shadow-lg">
                  <input aria-label="Buscar guiones" value={libraryQuery} placeholder="Buscar guiones" onChange={(event) => setLibraryQuery(event.target.value)} className="mb-2 h-8 w-full rounded border border-[#e6e8ee] px-2 text-sm" />
                  <a href="/funciones?tab=guiones" className="mb-2 block text-xs text-[#2456c7]">Biblioteca de guiones</a>
                  {scriptHits.length === 0 ? <p className="text-xs text-[#6d7585]">Sin datos</p> : scriptHits.map((hit) => (
                    <button key={hit.id} type="button" className="block w-full rounded px-2 py-1 text-left hover:bg-[#f4f7ff]" onClick={() => {
                      replaceDraft(fillScript(hit.text, selected));
                      if (hit.priceCents != null) {
                        setDraftPrice(hit.priceCents);
                        setPriceLabel(`$${(hit.priceCents / 100).toFixed(2)}`);
                      }
                      setPanel(null);
                    }}>
                      {hit.title} · /{hit.keyword}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="flex items-start gap-2">
                <div data-quick-emojis className="-mx-1 min-w-0 flex-1 overflow-x-auto px-1 md:mx-0 md:flex-none md:overflow-visible md:px-0">
                <div className="grid shrink-0 auto-cols-[32px] grid-flow-col gap-0 md:auto-cols-auto md:grid-flow-row md:[grid-template-columns:repeat(14,32px)]">
                  {QUICK_EMOJIS.map((emoji) => (
                    <button key={emoji} type="button" className="grid h-8 w-8 place-items-center text-[20px] leading-none" onClick={() => insertAtCursor(emoji)}>{emoji}</button>
                  ))}
                  <button type="button" aria-label="Más emojis" title="Más emojis" className="grid h-8 w-8 place-items-center text-xs text-[#2456c7]" onClick={() => toggle("emojis")}>+</button>
                </div>
                </div>
                <div className="ml-auto flex shrink-0 gap-1">
                  <button type="button" aria-label="Guiones" title="Guiones" className="flex h-9 items-center gap-1 rounded-lg border border-[#e6e8ee] px-2 text-xs" onClick={() => toggle("guiones")}><ScrollText className="h-4 w-4" />Guiones</button>
                </div>
              </div>
              <div className="my-2 border-t border-[#e6e8ee]" />
              {priceLabel ? <p className="mb-1 text-xs font-medium text-[#8a5a12]">Precio {priceLabel}</p> : null}
              {tagHandle ? <p className="mb-1 text-xs font-medium text-[#2456c7]">Etiqueta @{tagHandle}</p> : null}
              {attachments.some((file) => file.kind === "vault") ? (
                <div className="mb-2 grid gap-2 rounded-xl bg-[#eef6ff] p-2 sm:grid-cols-2">
                  <div>
                    <p className="mb-1 text-xs font-medium text-[#1c2333]">Vista previa gratis</p>
                    <div className="flex gap-2 overflow-x-auto">
                      {attachments.filter((file) => file.kind === "vault" && file.free !== false).map((file) => (
                        <VaultOfferThumb
                          key={file.id}
                          creatorId={selected?.creatorId ?? ""}
                          mediaId={file.id.replace(/^vault-/, "")}
                          name={file.name}
                          free
                          seconds={file.seconds ?? null}
                          dateLabel={file.dateLabel ?? null}
                          offerLabel={file.offerLabel ?? null}
                          onToggle={() => toggleVaultOffer(file.id)}
                          onRemove={() => removeAttachment(file.id)}
                        />
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="mb-1 flex items-center gap-2">
                      <p className="text-xs font-medium text-[#1c2333]">Precio</p>
                      <button type="button" className="ml-auto rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-[#2456c7]" onClick={() => { offerPriceId.current = null; setPanel(null); setDialog("precio"); }}>
                        {draftPrice != null && draftPrice > 0 ? `$${(draftPrice / 100).toFixed(2)}` : "Añadir"}
                      </button>
                    </div>
                    <div className="flex gap-2 overflow-x-auto">
                      {attachments.filter((file) => file.kind === "vault" && file.free === false).map((file) => (
                        <VaultOfferThumb
                          key={file.id}
                          creatorId={selected?.creatorId ?? ""}
                          mediaId={file.id.replace(/^vault-/, "")}
                          name={file.name}
                          free={false}
                          seconds={file.seconds ?? null}
                          dateLabel={file.dateLabel ?? null}
                          offerLabel={file.offerLabel ?? null}
                          onToggle={() => toggleVaultOffer(file.id)}
                          onRemove={() => removeAttachment(file.id)}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}
              {attachments.some((file) => file.kind !== "vault") ? (
                <div className="mb-1 flex gap-2 overflow-x-auto">
                  {attachments.filter((file) => file.kind !== "vault").map((file) => (
                    <figure key={file.id} className="relative shrink-0">
                      {file.kind === "video" && file.url ? <SfwMedia><video src={file.url} className="h-16 w-16 rounded object-cover" /></SfwMedia> : null}
                      {file.kind === "image" && file.url ? <SfwMedia><img src={file.url} alt={file.name} className="h-16 w-16 rounded object-cover" /></SfwMedia> : null}
                      {!file.url ? <span className="grid h-16 w-16 place-items-center rounded bg-[#f3f4f6] px-1 text-center text-[10px] leading-tight">{file.name}</span> : null}
                      <figcaption className="max-w-16 truncate text-[10px] text-[#8a5a12]">Pendiente</figcaption>
                      <button type="button" aria-label={`Quitar ${file.name}`} className="mt-0.5 text-[10px] text-[#2456c7]" onClick={() => removeAttachment(file.id)}>Quitar</button>
                    </figure>
                  ))}
                </div>
              ) : null}
              {replyTarget ? (
                <ReplyComposeBar
                  title={replyBarTitle(replyTarget.name, replyTarget.sentAt, Date.now())}
                  quote={replyQuoteText(replyTarget.body)}
                  onCancel={() => setReplyTarget(null)}
                />
              ) : null}
              <MessageUnsendDialog
                open={Boolean(unsendTarget)}
                busy={Boolean(unsendTarget && menuBusyKey === `${unsendTarget.creatorId}:${unsendTarget.messageKey}`)}
                onCancel={() => setUnsendTarget(null)}
                onConfirm={() => {
                  if (!unsendTarget) return;
                  const target = unsendTarget;
                  void submitMessageAction(target, "unsend").finally(() => setUnsendTarget(null));
                }}
              />
              <MessageReportDialog
                open={Boolean(reportTarget)}
                busy={Boolean(reportTarget && menuBusyKey === `${reportTarget.creatorId}:${reportTarget.messageKey}`)}
                reasons={reportReasons}
                loadingReasons={reportReasonsLoading}
                reasonError={reportReasonsError}
                username={reportTarget?.username ?? ""}
                onCancel={() => setReportTarget(null)}
                onConfirm={(payload) => {
                  if (!reportTarget) return;
                  const target = reportTarget;
                  setReportTarget(null);
                  void submitMessageAction(target, "report", { report: payload });
                }}
              />
              <div className="relative">
                {draft === "" ? <span className="pointer-events-none absolute left-3 top-2 text-sm text-[#9aa1b1] max-md:top-[0.6rem]">Pulsa / + palabra para buscar guiones</span> : null}
                <div
                  ref={draftBox}
                  role="textbox"
                  aria-multiline="true"
                  aria-label="Mensaje"
                  contentEditable
                  suppressContentEditableWarning
                  onInput={(event) => setDraft(draftPlain(event.currentTarget))}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
                    if (!event.shiftKey && !composing) event.preventDefault();
                    commitSend(event.key, event.shiftKey, composing);
                  }}
                  onBlur={rememberSelection}
                  onKeyUp={rememberSelection}
                  onMouseUp={rememberSelection}
                  className={`min-h-12 max-h-[30dvh] w-full overflow-y-auto rounded-xl border border-[#e6e8ee] px-3 py-2 outline-none max-md:text-base ${textSize === "sm" ? "text-xs" : textSize === "lg" ? "text-base" : "text-sm"}`}
                />
              </div>
              {translateOn && selected && draft.trim() !== "" ? (
                <ComposerTranslation
                  draft={draft}
                  fanTexts={fanTexts}
                  fanChoice={fanChoice}
                  onFanChoice={setFanChoice}
                  onUse={translateDraftInto}
                  onSend={(translated) => commitSend("Enter", false, false, translated)}
                  sendBlocked={sendBlockedReason}
                  canUndo={draftBeforeTranslation != null}
                  onUndo={undoDraftTranslation}
                />
              ) : null}
              <input
                ref={fileBox}
                type="file"
                accept="image/*,video/*"
                multiple
                aria-label="Archivos"
                className="pointer-events-none absolute h-px w-px overflow-hidden opacity-0"
                onChange={(event) => {
                  addFiles([...(event.target.files ?? [])]);
                  event.target.value = "";
                }}
              />
              <div role="toolbar" aria-label="Herramientas del mensaje" className="relative z-50 mt-2 flex items-center gap-1">
                <div data-composer-tools className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto md:overflow-visible">
                <ToolButton label="Add media" title="Add media · Añadir archivo" onClick={() => fileBox.current?.click()}><ImagePlus className="h-6 w-6" /></ToolButton>
                <ToolButton label="GIF" title="GIF" active={panel === "gif"} onClick={() => toggle("gif")}><span className="text-[13px] font-bold leading-none">GIF</span></ToolButton>
                <ToolButton label="Add from media vault" title="Add from media vault · Añadir del vault" active={panel === "vault"} onClick={() => { if (panel === "vault") setPanel(null); else void loadOfVault(); }}><FolderOpen className="h-6 w-6" /></ToolButton>
                <ToolButton label="Schedule your message" title="Schedule your message · Programar tu mensaje" active={dialog === "programar"} onClick={() => { setPanel(null); setDialog((current) => current === "programar" ? null : "programar"); }}><Clock className="h-6 w-6" /></ToolButton>
                <ToolButton label="Price" title="Price · Precio" active={dialog === "precio"} onClick={() => { setPanel(null); setDialog((current) => current === "precio" ? null : "precio"); }}><DollarSign className="h-6 w-6" /></ToolButton>
                <ToolButton label="Tag other creator" title="Tag other creator · Etiquetar otra creadora" active={panel === "etiqueta"} onClick={() => toggle("etiqueta")}><AtSign className="h-6 w-6" /></ToolButton>
                <ToolButton label="Format text" title="Format text · Formato de texto" active={panel === "formato"} onClick={() => toggle("formato")}><Type className="h-6 w-6" /></ToolButton>
                <ToolButton label="Translation" title="Translation · Traducción (activar o desactivar)" active={translateOn} onClick={() => setAutoTranslate(!translateOn)}><Languages className="h-6 w-6" /></ToolButton>
                </div>
                <button
                  type="button"
                  disabled={sendBlockedReason != null}
                  title={sendBlockedReason ?? "Enviar"}
                  aria-label="Enviar"
                  onClick={() => commitSend("Enter", false, false)}
                  className="ml-auto grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#3b6cff] text-white disabled:opacity-60"
                >
                  <Send className="h-5 w-5" />
                </button>
              </div>
              {composerError ? <p className="mt-2 text-xs font-medium text-[#b42318]">{composerError}</p> : null}
            </form>
        </div>
      </section>
      {galleryOpen && selected ? <ChatGalleryPanel messages={messages} onClose={() => setGalleryOpen(false)} onJump={(key) => { setGalleryOpen(false); jumpToMessage(key); }} /> : null}
      {insightsOpen ? (
        <div className="fixed inset-0 z-50">
          <button type="button" className="absolute inset-0 bg-black/30" aria-label="Cerrar ficha" onClick={closeInsights} />
          <div role="dialog" aria-label="Ficha del fan" className="absolute inset-y-0 right-0 flex w-[min(100%,380px)] min-h-0 flex-col bg-white shadow-xl max-md:h-dvh max-md:w-full max-md:pb-[env(safe-area-inset-bottom)]">
            <div className="flex shrink-0 items-center justify-end border-b border-[#e6e8ee] bg-white px-2 py-1">
              <button type="button" aria-label="Volver al chat" className="flex h-10 items-center gap-1 rounded-full pl-1 pr-3 text-sm font-medium text-[#1d2433] hover:bg-[#f1f4fa] md:hidden" onClick={closeInsights}><ChevronLeft className="h-5 w-5" aria-hidden />Volver al chat</button>
              <button type="button" aria-label="Cerrar" className="ml-auto rounded px-2 py-1 text-sm max-md:flex max-md:h-10 max-md:w-10 max-md:items-center max-md:justify-center max-md:rounded-full max-md:text-base" onClick={closeInsights}>X</button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {selected ? (
                <InsightPane thread={selected} cards={fanCards.fans} crmFans={crmFans} messages={messages} profiles={data?.profiles ?? []} notes={data?.notes ?? []} onNotes={saveNote} onProfile={(profile) => { void saveFanProfile({ data: profile }).then(() => refresh()); }} onCopyDraft={(body, price) => { replaceDraft(body); setDraftPrice(price); setPriceLabel(`$${(price / 100).toFixed(2)}`); setInsightsOpen(false); }} onCreatorNote={(body) => { if (!selected.fanKey) return; void saveFanNote({ data: { creatorId: selected.creatorId, fanKey: selected.fanKey, body } }).then(() => refresh()); }} initialTab={insightsTab} />
              ) : (
                <FanInsights
                  name={null}
                  handle={null}
                  spentCents={null}
                  tipsCents={null}
                  status={null}
                  expiresAt={null}
                  renewAuto={null}
                  subPriceCents={null}
                  notes=""
                  notesEditable={false}
                  onNotes={() => undefined}
                  transactions={[]}
                  ppvPrices={[]}
                />
              )}
            </div>
          </div>
        </div>
      ) : null}
      {dialog === "precio" ? (
        <MessagePriceDialog
          initial={draftPrice == null ? "" : (draftPrice / 100).toFixed(2)}
          creatorId={selected?.creatorId ?? null}
          threadKey={selected?.threadKey ?? null}
          fanKey={selected?.fanKey ?? null}
          onCancel={() => {
            offerPriceId.current = null;
            setDialog(null);
          }}
          onSave={(cents) => {
            const only = offerPriceId.current;
            offerPriceId.current = null;
            setDraftPrice(cents);
            setPriceLabel(cents == null ? "Gratis" : `$${(cents / 100).toFixed(2)}`);
            setAttachments((current) => {
              const vault = current.filter((file) => file.kind === "vault");
              const flags = vaultOfferFlagsAfterPrice(vault, cents, only);
              return current.map((file) => {
                if (file.kind !== "vault") return file;
                const free = flags.get(file.id);
                return free == null ? file : { ...file, free };
              });
            });
            setComposerError(null);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "programar" && typeof document !== "undefined" ? createPortal(
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" onMouseDown={() => setDialog(null)}>
          <div role="dialog" aria-modal="true" aria-label="Programar tu mensaje" className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-xl" onMouseDown={(event) => event.stopPropagation()}>
            <h2 className="text-base font-semibold">Programar tu mensaje</h2>
            <input type="datetime-local" aria-label="Fecha programada" value={scheduleAt} onChange={(event) => setScheduleAt(event.target.value)} className="mt-3 h-10 w-full rounded-lg border border-[#e6e8ee] px-2 text-sm" />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-lg px-3 py-2 text-sm" onClick={() => setDialog(null)}>Cancelar</button>
              <button type="button" disabled={!draft.trim() || !scheduleAt || !selected} className="rounded-lg bg-[#3b6cff] px-3 py-2 text-sm text-white disabled:opacity-40" onClick={() => savePending(new Date(scheduleAt).toISOString())}>Guardar</button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

function InsightPane({
  thread,
  cards,
  crmFans,
  messages,
  profiles,
  notes,
  onNotes,
  onProfile,
  onCopyDraft,
  onCreatorNote,
  initialTab,
}: {
  thread: {
    creatorId: string;
    threadKey?: string | null;
    fanKey: string | null;
    fanName: string | null;
    fanHandle: string | null;
    spentCents: number | null;
    tipsCents: number | null;
    subscribesCents?: number | null;
    postsCents?: number | null;
    messagesCents?: number | null;
    subPriceCents: number | null;
    subExpiresAt: string | null;
    subStartedAt?: string | null;
    subMonths?: number | null;
    renewAuto: boolean | null;
    lists?: string[] | null;
  };
  cards: Parameters<typeof chatFanCardFor>[0];
  crmFans: Array<{ id: string; creatorId: string; handle: string; name: string; notes: string }>;
  messages: Array<{ messageKey: string; body: string; sentAt: string; fromFan: boolean; priceCents: number | null; purchased: boolean | null; mediaCount?: number | null; mediaSeconds?: number | null; mediaPreview?: string | null }>;
  profiles: CreatorChatList["profiles"];
  notes: CreatorChatList["notes"];
  onNotes: (fanId: string, notes: string) => void;
  onProfile: (profile: CreatorChatList["profiles"][number]) => void;
  onCopyDraft: (body: string, priceCents: number) => void;
  onCreatorNote: (body: string) => void;
  initialTab?: "Insights" | "Ventas" | "Notas";
}) {
  const card = chatFanCardFor(cards, thread.creatorId, thread.fanKey);
  const [stored, setStored] = useState<Awaited<ReturnType<typeof readFanPurchases>> | null>(null);
  const threadKey = thread.threadKey ?? thread.fanKey;
  useEffect(() => {
    setStored(null);
    if (!threadKey) return;
    let stop = false;
    // Lectura de la base local. No llama a OnlyFans.
    void readFanPurchases({ data: { creatorId: thread.creatorId, threadKey } })
      .then((value) => { if (!stop) setStored(value); })
      .catch(() => { if (!stop) setStored(null); });
    return () => { stop = true; };
  }, [thread.creatorId, threadKey, messages.length]);
  const allPpvs = mergePpvSources(messages, stored?.ppvs);
  const tipSum = card && card.tips.length > 0 ? card.tips.reduce((sum, tip) => sum + tip.amountCents, 0) : null;
  const crm = crmFans.find((fan) => {
    if (fan.creatorId !== thread.creatorId) return false;
    if (thread.fanHandle && fan.handle.replace(/^@/, "") === thread.fanHandle.replace(/^@/, "")) return true;
    return thread.fanName != null && fan.name === thread.fanName;
  });
  return (
    <FanInsights
      initialTab={initialTab}
      name={thread.fanName}
      handle={thread.fanHandle}
      spentCents={thread.spentCents ?? card?.spentCents ?? null}
      tipsCents={thread.tipsCents ?? tipSum}
      status={card?.status ?? null}
      expiresAt={thread.subExpiresAt ?? card?.expiresAt ?? null}
      subscribedAt={card?.subscribedAt ?? thread.subStartedAt ?? null}
      subMonths={thread.subMonths ?? null}
      rank={stored?.rank ?? null}
      chargebacks={stored?.chargebacks ?? null}
      renewAuto={thread.renewAuto ?? card?.renewAuto ?? null}
      subPriceCents={thread.subPriceCents}
      messagesCents={thread.messagesCents ?? null}
      subscribesCents={thread.subscribesCents ?? null}
      postsCents={thread.postsCents ?? null}
      purchases={stored ? stored.points : null}
      notes={crm?.notes ?? ""}
      notesEditable={crm != null}
      onNotes={(value) => {
        if (crm) onNotes(crm.id, value);
      }}
      transactions={fanCardTransactions(card)}
      ppvPrices={messages.flatMap((message) => (
        !message.fromFan && message.purchased === true && message.priceCents != null && message.priceCents > 0 ? [message.priceCents] : []
      ))}
      lists={thread.lists ?? null}
      ppvFor={thread.fanKey ? { creatorId: thread.creatorId, fanKey: thread.fanKey } : null}
      profile={thread.fanKey ? profiles.find((item) => item.creatorId === thread.creatorId && item.fanKey === thread.fanKey) ?? { creatorId: thread.creatorId, fanKey: thread.fanKey, nickname: null, birthday: null, timezone: null, source: null, salaryCents: null, lastPayDate: null } : null}
      onProfile={onProfile}
      threadMessages={allPpvs}
      onCopyDraft={onCopyDraft}
      creatorNote={thread.fanKey ? (notes.find((item) => item.creatorId === thread.creatorId && item.fanKey === thread.fanKey) ?? null) : null}
      onCreatorNote={onCreatorNote}
    />
  );
}

type ComposerPanel = "guiones" | "vault" | "gif" | "etiqueta" | "formato" | "emojis" | null;

type PendingFile = { id: string; url: string | null; name: string; kind: "image" | "video" | "vault"; free?: boolean; seconds?: number | null; offerLabel?: string | null; dateLabel?: string | null };

function VaultThumbRow({ creatorId, pieces }: { creatorId: string; pieces: Array<{ id: string; name: string }> }) {
  return (
    <span className="mb-1 flex justify-end gap-1">
      {pieces.map((piece) => (
        <img key={piece.id} alt="" src={vaultMediaSrc(creatorId, piece.id)} className="h-16 w-12 rounded object-cover" />
      ))}
    </span>
  );
}

function panelLabel(panel: Exclude<ComposerPanel, null>): string {
  switch (panel) {
    case "guiones":
      return "Panel Guiones";
    case "vault":
      return "Panel Add from media vault";
    case "gif":
      return "Panel GIF";
    case "etiqueta":
      return "Panel Tag other creator";
    case "formato":
      return "Panel Format text";
    case "emojis":
      return "Panel Emojis";
    default: {
      const neverPanel: never = panel;
      return neverPanel;
    }
  }
}

function ComposerPanelBody({
  panel,
  vaultItems,
  ofVault,
  vaultReload,
  creatorId,
  fanKey,
  onReadVault,
  tagCreators,
  tagQuery,
  onTagQuery,
  textSize,
  draft,
  fanTexts,
  fanChoice,
  onFanChoice,
  onDraftTranslated,
  canUndoTranslation,
  onUndoTranslation,
  onVault,
  onTag,
  onFormat,
  onSize,
  onEmoji,
  onClose,
  reading = false,
  thumbPage = { listId: "all", offset: 0 },
  onVaultMore,
  vaultMore = false,
  onOpenFolder,
}: {
  panel: Exclude<ComposerPanel, "guiones" | null>;
  vaultItems: VaultItem[];
  ofVault: Array<{ id: string; title: string; kind: "foto" | "video" | "audio" | "gif" | null }>;
  vaultReload: number;
  creatorId: string;
  fanKey: string | null;
  onReadVault: () => void;
  tagCreators: Array<{ id: string; name: string; handle: string }>;
  tagQuery: string;
  onTagQuery: (value: string) => void;
  textSize: "sm" | "base" | "lg";
  draft: string;
  fanTexts: readonly string[];
  fanChoice: string;
  onFanChoice: (value: string) => void;
  onDraftTranslated: (text: string, original: string) => void;
  canUndoTranslation: boolean;
  onUndoTranslation: () => void;
  onVault: (item: { id: string; title: string; seconds?: number | null; offerLabel?: string | null; dateLabel?: string | null }) => void;
  onTag: (handle: string) => void;
  onFormat: (command: "bold" | "italic" | "foreColor", value?: string) => void;
  onSize: (size: "sm" | "base" | "lg") => void;
  onEmoji: (emoji: string) => void;
  onClose?: () => void;
  reading?: boolean;
  thumbPage?: { listId: string; offset: number };
  onVaultMore?: () => void;
  vaultMore?: boolean;
  onOpenFolder?: (listId: string | null) => void;
}) {
  switch (panel) {
    case "vault": {
      return (
        <div role="region" aria-label="Panel Add from media vault" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {reading ? <p className="px-4 py-2 text-sm text-[#8a96a3]">Leyendo la bóveda de OnlyFans…</p> : null}
          {creatorId && creatorId !== "all" ? (
            <VaultBrowser layout="of" creatorId={creatorId} fanKey={fanKey} reloadToken={vaultReload} thumbPage={thumbPage} pageItems={ofVault} reading={reading} canMore={vaultMore} onAttach={onVault} onClose={onClose} onMore={onVaultMore} onOpenFolder={onOpenFolder} />
          ) : <p className="p-4 text-sm text-[#8a96a3]">Sin datos</p>}
        </div>
      );
    }
    case "gif":
      return (
        <div className="space-y-2">
          <input aria-label="Buscar GIF" placeholder="Buscar GIF" className="h-8 w-full rounded border border-[#e6e8ee] px-2 text-sm" />
          <p className="text-xs text-[#6d7585]">Sin datos. Hace falta una clave de API para buscar GIF.</p>
        </div>
      );
    case "etiqueta": {
      const needle = tagQuery.trim().toLowerCase();
      const visible = tagCreators.filter((creator) => !needle || creator.name.toLowerCase().includes(needle) || creator.handle.toLowerCase().includes(needle));
      return (
        <div role="region" aria-label="Panel Tag other creator" className="flex max-h-[min(60vh,32rem)] min-h-0 flex-col">
          <div className="flex items-center gap-2 border-b border-[#eceff3] px-4 py-3">
            <p className="text-sm font-semibold tracking-wide">ETIQUETA A OTROS CREADORES</p>
            <input aria-label="Buscar creadora" value={tagQuery} placeholder="Buscar" onChange={(event) => onTagQuery(event.target.value)} className="ml-auto h-8 w-28 rounded-full border border-[#e6e8ee] px-3 text-xs" />
          </div>
          <div className="flex gap-2 border-b border-[#eceff3] px-4 py-3">
            <span className="rounded-full bg-[#d7ebff] px-4 py-1.5 text-sm font-medium text-[#0091ea]">Usuario de etiquetas</span>
            <span className="rounded-full bg-[#f2f3f5] px-4 py-1.5 text-sm text-[#8a96a3]">Formulario de publicación</span>
          </div>
          <div className="border-b border-[#eceff3] px-4 py-4 text-sm">
            <p>Agrega un formulario de publicación o etiqueta a otra persona cuando publiques contenido en el que aparezca.</p>
            <p className="mt-2 text-xs text-[#8a96a3]">El uso de contenido de terceros sin permiso legal constituye una violación de nuestra política de uso aceptable.</p>
          </div>
          <div className="min-h-24 flex-1 overflow-y-auto">
            {/^[A-Za-z0-9._]{2,40}$/.test(tagQuery.replace(/^@/, "").trim()) ? (
              <button type="button" className="block w-full px-4 py-3 text-left text-sm hover:bg-[#f4f7fb]" onClick={() => onTag(tagQuery.replace(/^@/, "").trim())}>
                Etiquetar @{tagQuery.replace(/^@/, "").trim()} en OnlyFans
              </button>
            ) : null}
            {visible.length === 0 ? (
              <div className="grid h-full place-items-center px-6 py-16 text-center text-[#b0b6c0]">
                <p className="text-4xl">@</p>
                <p className="mt-3 text-sm">Aún no hay menciones ni etiquetas</p>
                <p className="mt-1 text-xs">Sin datos</p>
              </div>
            ) : (
              <ul>
                {visible.map((creator) => (
                  <li key={creator.id}>
                    <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[#f4f7fb]" onClick={() => onTag(creator.handle)}>
                      <span className="grid h-10 w-10 place-items-center rounded-full bg-[#eef2ff] text-sm">{initialOf(creator.name)}</span>
                      <span>
                        <span className="block text-sm font-medium">{creator.name}</span>
                        <span className="text-xs text-[#8a96a3]">@{creator.handle.replace(/^@/, "")}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex justify-end border-t border-[#eceff3] px-4 py-3">
            <button type="button" className="text-sm font-semibold uppercase tracking-wide text-[#00aff0]" onClick={onClose}>Cerrar</button>
          </div>
        </div>
      );
    }
    case "formato":
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded border border-[#e6e8ee] px-2 py-1 text-xs font-semibold" onMouseDown={(event) => event.preventDefault()} onClick={() => onFormat("bold")}>Negrita</button>
            <button type="button" className="rounded border border-[#e6e8ee] px-2 py-1 text-xs italic" onMouseDown={(event) => event.preventDefault()} onClick={() => onFormat("italic")}>Cursiva</button>
            {(["sm", "base", "lg"] as const).map((size) => (
              <button key={size} type="button" aria-pressed={textSize === size} className="rounded border border-[#e6e8ee] px-2 py-1 text-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onSize(size)}>{size === "sm" ? "Pequeño" : size === "lg" ? "Grande" : "Normal"}</button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1" aria-label="Colores de texto">
            {TEXT_COLORS.map((color) => (
              <button
                key={color.hex}
                type="button"
                aria-label={`Color ${color.name}`}
                title={color.name}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onFormat("foreColor", color.hex)}
                className="h-6 w-6 rounded-full border border-black/10"
                style={{ background: color.hex }}
              />
            ))}
          </div>
        </div>
      );
    case "emojis":
      return (
        <div className="grid gap-0" style={{ gridTemplateColumns: "repeat(14, 32px)" }}>
          {FULL_EMOJIS.map((emoji) => (
            <button key={`full-${emoji}`} type="button" className="grid h-8 w-8 place-items-center text-[20px] leading-none" onClick={() => onEmoji(emoji)}>{emoji}</button>
          ))}
        </div>
      );
    default: {
      const neverPanel: never = panel;
      return neverPanel;
    }
  }
}

function ToolButton({ label, title, onClick, children, active = false }: { label: string; title: string; onClick: () => void; children: ReactNode; active?: boolean }) {
  return (
    <button type="button" aria-label={label} title={title} aria-pressed={active} onClick={onClick} className={`grid h-9 w-9 max-[380px]:w-8 shrink-0 place-items-center rounded-lg ${active ? "bg-[#e7f0ff] text-[#2456c7]" : "text-[#1c2333] hover:bg-[#f3f4f6]"}`}>
      {children}
    </button>
  );
}

function FanFace({ name, url, online, size = "md" }: { name: string; url: string | null; online: boolean | null; size?: "sm" | "md" }) {
  const box = size === "sm" ? "h-8 w-8" : "h-10 w-10";
  return (
    <span className={`relative inline-block shrink-0 ${box}`}>
      {url ? (
        <SfwMedia><img src={url} alt="" className={`${box} rounded-full object-cover`} /></SfwMedia>
      ) : (
        <span className={`grid ${box} place-items-center rounded-full bg-[#eef2ff] ${size === "sm" ? "text-xs font-medium" : "text-sm"}`}>{initialOf(name)}</span>
      )}
      {showOnlineDot(online) ? <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-[#00c853]" aria-label="En línea" /> : null}
    </span>
  );
}

function draftPlain(node: HTMLElement): string {
  return node.innerText.replace(/\u00a0/g, " ").replace(/\n$/, "");
}

function selectionOffsets(root: HTMLElement): { start: number; end: number } {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) {
    const length = draftPlain(root).length;
    return { start: length, end: length };
  }
  const range = selection.getRangeAt(0);
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { start, end: start + range.toString().length };
}

function chatPhase(data: CreatorChatList | null, creatorId: string | null, running: boolean): ChatSyncInput {
  if (!data) return { hasSession: true, loginInProgress: false, status: null, reason: null, running: false };
  const accounts = data.accounts.filter((row) => creatorId == null || row.creatorId === creatorId);
  const metas = data.meta.filter((row) => creatorId == null || row.creatorId === creatorId);
  const account = accounts[0];
  const meta = metas.find((row) => row.status === "error") ?? metas.find((row) => row.status === "ok") ?? metas[0];
  const hasSession = accounts.some((row) => row.hasStorageState && row.status === "active");
  const loginInProgress = accounts.some((row) => row.loginInProgress);
  if (accounts.length > 1 && metas.some((row) => row.status === "ok")) {
    return { hasSession: true, loginInProgress: false, status: "ok", reason: null, running };
  }
  return {
    hasSession: accounts.length === 1 || creatorId != null
      ? Boolean(account?.hasStorageState && account?.status === "active")
      : hasSession,
    loginInProgress,
    status: meta?.status ?? null,
    reason: meta?.reason ?? null,
    running,
  };
}

function syncPhaseLabel(phase: ChatSyncInput): string {
  return chatSyncLabel(phase);
}

function syncAge(iso: string): string {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 1) return "Última sincronización: hace menos de 1 min";
  return `Última sincronización: hace ${mins} min`;
}
