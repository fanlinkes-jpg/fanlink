import { useState } from "react";
import { AtSign, Check, CheckCheck, Undo2 } from "lucide-react";
import { highlightParts } from "@/lib/chat-find";
import { useAutoTranslate, useComposerLanguage, useTranslateMode } from "@/lib/ui-prefs";
import { MessageTranslateButton, TranslateNotice, TranslateSpinner } from "@/features/translate-ui";
import { useTranslated, useTranslatorSupport } from "@/lib/use-translator";
import { translateNotice } from "@/lib/translator";
import { authorLabel } from "@/lib/composer-tools";
import { bubbleCaption, type OutboundSend } from "@/lib/send-queue";
import { MessageMedia, type MessageSlide } from "@/features/message-media";
import { bubbleBlocks, bubbleText, mediaTags, pricePill, readState, tagLine } from "@/lib/chat-bubble";
import { MessageActionMenu, MessageReplyQuote } from "@/features/message-action-menu";
import { type MessageMenuAction } from "@/lib/message-actions";
import { madridClock, languageLabelOf } from "@/features/chat/chat-format";
import { VaultThumbRow } from "@/features/chat/composer-panel";

export function ThreadMessage({ message, find, watermark, fanLanguage = null, menuBusy, onMenuAction }: { watermark?: string | null; fanLanguage?: string | null; message: {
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
  const tags = tagLine(mediaTags(message.media));
  const text = bubbleText(message.body, slides.length > 0 || pill != null);
  const when = message.sentAt ? madridClock(message.sentAt) : "";
  const read = readState(message);
  const marked = (value: string) => find && find.query
    ? highlightParts(value, find.query).map((part, index) => part.hit ? <mark key={index} className="rounded bg-[#ffe58f] px-0.5">{part.text}</mark> : <span key={index}>{part.text}</span>)
    : value;
  const hasBubble = slides.length > 0 || message.body || pill != null;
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
      <div className={`inline-flex flex-col overflow-hidden rounded-[22px] text-left text-[15px] leading-relaxed text-[#1d2433] shadow-[0_1px_3px_rgba(29,36,51,0.08),0_6px_18px_-8px_rgba(29,36,51,0.12)] ${slides.length > 0 ? "w-[70%] max-w-[380px]" : "max-w-[70%]"} ${message.unsended ? "border border-dashed border-[#b9c6e4] bg-[#f5f7fc] text-[#5b6478] shadow-none" : message.fromFan ? "border border-[#eceff5] bg-white" : "bg-[#e3edff]"} ${find?.active || find?.flash ? "ring-2 ring-[#ffb020] ring-offset-2" : ""}`}>
        <div className={message.unsended ? "flex flex-col opacity-75 saturate-[.55]" : "contents"} data-unsended-content={message.unsended ? "1" : undefined}>
        {message.replyBody ? <MessageReplyQuote body={message.replyBody} /> : null}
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
          <div className="space-y-2 px-4 py-3">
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

export function OutboundBubbleView({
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
      <div className="inline-block max-w-[70%] rounded-3xl bg-[#e3edff] px-4 py-2.5 text-left text-[15px] leading-relaxed shadow-[0_1px_2px_rgba(29,36,51,0.06)]">
        {job.vault.length > 0 ? <VaultThumbRow creatorId={job.creatorId} pieces={job.vault} /> : null}
        {job.body ? <p>{job.body}</p> : null}
      </div>
      {job.priceLabel ? <p className="mt-1 text-[10px] text-[#6d7585]">Precio {job.priceLabel}</p> : null}
      {caption ? <p className="mt-1 text-[10px] text-[#8a5a12]">{caption}</p> : null}
      {job.state === "error" ? (
        <p className="mt-1 flex justify-end gap-2 text-[10px]">
          {job.reason === "Envío en seco" ? null : <button type="button" className="text-[#2456c7]" onClick={onRetry}>Reintentar</button>}
          <button type="button" className="text-[#2456c7]" onClick={onDiscard}>Descartar</button>
          {job.reason === "Envío en seco" ? null : <button type="button" className="text-[#2456c7]" onClick={onRestore}>Recuperar</button>}
        </p>
      ) : null}
      {job.state === "awaiting" && onReview ? (
        <p className="mt-1 flex justify-end text-[10px]">
          <button type="button" className="text-[#2456c7]" onClick={onReview}>Marcar como revisado</button>
        </p>
      ) : null}
    </li>
  );
}
