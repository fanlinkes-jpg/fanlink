import { Bookmark, Copy, Flag, Heart, Pin, Reply, Undo2, EyeOff } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { messageMenuItems, type MessageMenuAction, type MessageMenuItem } from "@/lib/message-actions";

/** Mismo corte que el hilo a pantalla completa (`md:` en real-chats). */
const MOBILE_MENU_MQ = "(max-width: 767px)";
const VIEWPORT_PAD = 8;
const POPOVER_WIDTH = 224;

function useMobileMessageMenu() {
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia(MOBILE_MENU_MQ).matches);
  useEffect(() => {
    const media = window.matchMedia(MOBILE_MENU_MQ);
    const sync = () => setMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return mobile;
}

function popoverPosition(anchor: DOMRect, menu: DOMRect, fromFan: boolean): { top: number; left: number } {
  const viewW = window.innerWidth;
  const viewH = window.innerHeight;
  let left = fromFan ? anchor.left : anchor.right - menu.width;
  left = Math.min(Math.max(VIEWPORT_PAD, left), Math.max(VIEWPORT_PAD, viewW - menu.width - VIEWPORT_PAD));
  const below = anchor.bottom + 4;
  const above = anchor.top - menu.height - 4;
  let top = below + menu.height <= viewH - VIEWPORT_PAD ? below : above;
  top = Math.min(Math.max(VIEWPORT_PAD, top), Math.max(VIEWPORT_PAD, viewH - menu.height - VIEWPORT_PAD));
  return { top, left };
}

function MenuItemList({
  items,
  busy,
  compact,
  onChoose,
}: {
  items: MessageMenuItem[];
  busy: boolean;
  compact: boolean;
  onChoose: (action: MessageMenuAction) => void;
}) {
  return (
    <>
      {items.map((item) => {
        const Icon = ICONS[item.action];
        return (
          <div key={item.action}>
            {item.separatorBefore ? <div className="my-1 border-t border-[#eceff5]" role="separator" /> : null}
            <button
              type="button"
              role="menuitem"
              disabled={!item.enabled || busy}
              title={item.hint ?? item.label}
              data-action={item.action}
              className={`flex w-full items-center gap-3 text-left ${
                compact ? "px-3.5 py-2.5 text-[14px]" : "min-h-11 px-4 py-3 text-[16px]"
              } ${
                item.enabled ? (item.danger ? "text-[#c0392b] hover:bg-[#fef4f3]" : "text-[#1d2433] hover:bg-[#f4f7ff]") : "cursor-not-allowed text-[#b0b6c0]"
              } disabled:cursor-not-allowed`}
              onClick={() => {
                if (!item.enabled || busy) return;
                onChoose(item.action);
              }}
            >
              <Icon className={`h-4 w-4 shrink-0 ${item.action === "unlike" ? "fill-current text-[#e11d48]" : item.action === "unbookmark" || item.action === "unpin" ? "fill-current" : ""}`} aria-hidden />
              <span className="flex-1">{item.label}</span>
              {!item.enabled ? <span className="text-[11px] text-[#9aa3b2]">{item.hint}</span> : null}
            </button>
          </div>
        );
      })}
    </>
  );
}

const ICONS: Record<MessageMenuAction, typeof Copy> = {
  copy: Copy,
  like: Heart,
  unlike: Heart,
  reply: Reply,
  bookmark: Bookmark,
  unbookmark: Bookmark,
  pin: Pin,
  unpin: Pin,
  hide: EyeOff,
  report: Flag,
  unsend: Undo2,
};

export function MessageActionMenu({
  fromFan,
  liked,
  pinned = false,
  bookmarked = false,
  unsended = false,
  busy = false,
  onAction,
}: {
  fromFan: boolean;
  liked: boolean | null;
  pinned?: boolean | null;
  bookmarked?: boolean | null;
  unsended?: boolean | null;
  busy?: boolean;
  onAction: (action: MessageMenuAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = messageMenuItems({ fromFan, liked, pinned, bookmarked, unsended });
  const mobile = useMobileMessageMenu();
  const [popover, setPopover] = useState<{ top: number; left: number } | null>(null);
  const canPortal = typeof document !== "undefined";

  function closeMenu() {
    setOpen(false);
  }

  function choose(action: MessageMenuAction) {
    setOpen(false);
    onAction(action);
  }

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (root.current?.contains(target) || menu.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || mobile) {
      setPopover(null);
      return;
    }
    const place = () => {
      const anchor = button.current?.getBoundingClientRect();
      const box = menu.current?.getBoundingClientRect();
      if (!anchor || !box || box.width === 0) return;
      setPopover(popoverPosition(anchor, box, fromFan));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, mobile, fromFan, items.length]);

  useEffect(() => {
    if (!open || !mobile) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open, mobile]);

  const panel = !open || !canPortal ? null : mobile ? (
    <div className="fixed inset-0 z-50" role="presentation" data-testid="message-menu-backdrop" onClick={closeMenu}>
      <div className="absolute inset-0 bg-[#1d2433]/40" />
      <div
        ref={menu}
        role="menu"
        aria-label="Opciones del mensaje"
        data-testid="message-menu"
        className="absolute inset-x-0 bottom-0 rounded-t-2xl bg-white pt-2 shadow-[0_-10px_30px_-12px_rgba(29,36,51,0.35)]"
        style={{ paddingBottom: "max(8px, env(safe-area-inset-bottom))" }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-1 h-1 w-10 rounded-full bg-[#e6e8ee]" aria-hidden />
        <MenuItemList items={items} busy={busy} compact={false} onChoose={choose} />
      </div>
    </div>
  ) : (
    <div
      ref={menu}
      role="menu"
      aria-label="Opciones del mensaje"
      data-testid="message-menu"
      style={{
        position: "fixed",
        top: popover?.top ?? 0,
        left: popover?.left ?? 0,
        width: POPOVER_WIDTH,
        visibility: popover ? "visible" : "hidden",
      }}
      className="z-50 overflow-hidden rounded-2xl border border-[#eceff5] bg-white py-1 shadow-[0_10px_30px_-12px_rgba(29,36,51,0.35)]"
    >
      <MenuItemList items={items} busy={busy} compact={true} onChoose={choose} />
    </div>
  );

  return (
    <div ref={root} className={`relative ${open ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-100"} transition-opacity`}>
      <button
        type="button"
        ref={button}
        aria-label="Opciones del mensaje"
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="message-menu-button"
        className="grid h-8 w-8 place-items-center rounded-full text-[#6d7585] hover:bg-[#f1f4fa] hover:text-[#1d2433]"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="flex h-4 w-4 items-center justify-center text-[18px] leading-none" aria-hidden>⋮</span>
      </button>
      {panel ? createPortal(panel, document.body) : null}
    </div>
  );
}

export function ReplyComposeBar({
  title,
  quote,
  onCancel,
}: {
  title: string;
  quote: string;
  onCancel: () => void;
}) {
  return (
    <div data-testid="reply-compose-bar" className="flex items-center gap-3 border-y border-[#e6e8ee] bg-white px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] text-[#8b909a]">{title}</p>
        <p className="truncate text-[13px] italic text-[#1d2433]">{quote}</p>
      </div>
      <button
        type="button"
        aria-label="Cancelar respuesta"
        onClick={onCancel}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#00aff0] text-white hover:bg-[#0095ce]"
      >
        <span className="text-[16px] leading-none" aria-hidden>×</span>
      </button>
    </div>
  );
}

export function MessageReplyQuote({ body }: { body: string }): ReactNode {
  const text = body.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return (
    <p data-testid="message-reply-quote" className="border-l-2 border-[#9db8f5] px-3 py-1.5 text-[13px] italic text-[#3c4a66] break-words [overflow-wrap:anywhere] [word-break:normal]">
      “{text}
    </p>
  );
}


export type MessageReportReasonOption = { id: string; label: string };

export function MessageUnsendDialog({
  open,
  busy = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#1d2433]/40 px-4" role="presentation" onClick={onCancel}>
      <div
        role="dialog"
        aria-labelledby="unsend-title"
        data-testid="unsend-dialog"
        className="w-full max-w-md rounded-2xl bg-white p-5 shadow-[0_16px_40px_-16px_rgba(29,36,51,0.45)]"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="unsend-title" className="text-[16px] font-semibold text-[#1d2433]">¿Estás seguro de que desea anular el envío de este mensaje?</h2>
        <p className="mt-2 text-[13px] text-[#6d7585]">Solo se puede cancelar un envío propio, como en OnlyFans. Esta acción no se puede deshacer.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="rounded-full px-4 py-2 text-[13px] text-[#6d7585] hover:bg-[#f1f4fa]" onClick={onCancel}>Cancelar</button>
          <button
            type="button"
            disabled={busy}
            data-testid="unsend-confirm"
            className="rounded-full bg-[#c0392b] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#a33025] disabled:opacity-60"
            onClick={onConfirm}
          >
            Sí, anular envío
          </button>
        </div>
      </div>
    </div>
  );
}

export function MessageReportDialog({
  open,
  busy = false,
  reasons,
  loadingReasons = false,
  reasonError = null,
  username,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  busy?: boolean;
  reasons: MessageReportReasonOption[];
  loadingReasons?: boolean;
  reasonError?: string | null;
  username: string;
  onCancel: () => void;
  onConfirm: (input: { reasonId: string; issue: string; signature: boolean; username: string }) => void;
}) {
  const [reasonId, setReasonId] = useState(reasons[0]?.id ?? "");
  const [issue, setIssue] = useState("");
  const [signature, setSignature] = useState(false);
  const [reported, setReported] = useState(username);

  useEffect(() => {
    if (!open) return;
    setReasonId(reasons[0]?.id ?? "");
    setIssue("");
    setSignature(false);
    setReported(username);
  }, [open, reasons, username]);

  if (!open) return null;
  const canSubmit = Boolean(reasonId) && issue.trim().length > 0 && signature && reported.trim().length > 0 && !busy && !loadingReasons;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#1d2433]/40 px-4" role="presentation" onClick={onCancel}>
      <div
        role="dialog"
        aria-labelledby="report-title"
        data-testid="report-dialog"
        className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-[0_16px_40px_-16px_rgba(29,36,51,0.45)]"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="report-title" className="text-[16px] font-semibold text-[#1d2433]">Reportar mensaje</h2>
        <p className="mt-2 text-[13px] text-[#6d7585]">Esto se envía a OnlyFans y afecta a un fan real. Revisa el motivo antes de confirmar.</p>
        {loadingReasons ? <p className="mt-3 text-[13px] text-[#6d7585]">Cargando motivos…</p> : null}
        {reasonError ? <p className="mt-3 text-[13px] text-[#c0392b]">{reasonError}</p> : null}
        {reasons.length > 0 ? (
          <label className="mt-4 block text-[12px] font-medium text-[#6d7585]">
            Motivo
            <select
              className="mt-1 w-full rounded-xl border border-[#eceff5] bg-white px-3 py-2 text-[14px] text-[#1d2433]"
              value={reasonId}
              onChange={(event) => setReasonId(event.target.value)}
              data-testid="report-reason"
            >
              {reasons.map((reason) => (
                <option key={reason.id} value={reason.id}>{reason.label}</option>
              ))}
            </select>
          </label>
        ) : !loadingReasons && !reasonError ? (
          <p className="mt-3 text-[13px] text-[#c0392b]">No se pudieron cargar los motivos. No se enviará el reporte.</p>
        ) : null}
        <label className="mt-3 block text-[12px] font-medium text-[#6d7585]">
          Usuario reportado
          <input
            className="mt-1 w-full rounded-xl border border-[#eceff5] px-3 py-2 text-[14px] text-[#1d2433]"
            value={reported}
            onChange={(event) => setReported(event.target.value)}
          />
        </label>
        <label className="mt-3 block text-[12px] font-medium text-[#6d7585]">
          Describe brevemente el problema
          <textarea
            className="mt-1 min-h-[96px] w-full rounded-xl border border-[#eceff5] px-3 py-2 text-[14px] text-[#1d2433]"
            value={issue}
            onChange={(event) => setIssue(event.target.value)}
            data-testid="report-issue"
          />
        </label>
        <label className="mt-3 flex items-start gap-2 text-[13px] text-[#1d2433]">
          <input type="checkbox" className="mt-1" checked={signature} onChange={(event) => setSignature(event.target.checked)} data-testid="report-signature" />
          <span>Creo de buena fe que la información y las alegaciones que proporciono son precisas y completas.</span>
        </label>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="rounded-full px-4 py-2 text-[13px] text-[#6d7585] hover:bg-[#f1f4fa]" onClick={onCancel}>Cancelar</button>
          <button
            type="button"
            disabled={!canSubmit}
            data-testid="report-confirm"
            className="rounded-full bg-[#c0392b] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#a33025] disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => onConfirm({ reasonId, issue: issue.trim(), signature, username: reported.trim() })}
          >
            Confirmar y reportar
          </button>
        </div>
      </div>
    </div>
  );
}
