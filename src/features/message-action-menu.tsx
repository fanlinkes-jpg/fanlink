import { Bookmark, Copy, Flag, Heart, Pin, Reply, Undo2, EyeOff } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { messageMenuItems, type MessageMenuAction } from "@/lib/message-actions";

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
  const items = messageMenuItems({ fromFan, liked, pinned, bookmarked, unsended });

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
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

  return (
    <div ref={root} className={`relative ${open ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"} transition-opacity`}>
      <button
        type="button"
        aria-label="Opciones del mensaje"
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="message-menu-button"
        className="grid h-8 w-8 place-items-center rounded-full text-[#6d7585] hover:bg-[#f1f4fa] hover:text-[#1d2433]"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="flex h-4 w-4 items-center justify-center text-[18px] leading-none" aria-hidden>⋮</span>
      </button>
      {open ? (
        <div
          role="menu"
          data-testid="message-menu"
          className={`absolute z-30 mt-1 w-56 overflow-hidden rounded-2xl border border-[#eceff5] bg-white py-1 shadow-[0_10px_30px_-12px_rgba(29,36,51,0.35)] ${fromFan ? "left-0" : "right-0"}`}
        >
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
                  className={`flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-[14px] ${
                    item.enabled ? (item.danger ? "text-[#c0392b] hover:bg-[#fef4f3]" : "text-[#1d2433] hover:bg-[#f4f7ff]") : "cursor-not-allowed text-[#b0b6c0]"
                  } disabled:cursor-not-allowed`}
                  onClick={() => {
                    if (!item.enabled || busy) return;
                    setOpen(false);
                    onAction(item.action);
                  }}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${item.action === "unlike" ? "fill-current text-[#e11d48]" : item.action === "unbookmark" || item.action === "unpin" ? "fill-current" : ""}`} aria-hidden />
                  <span className="flex-1">{item.label}</span>
                  {!item.enabled ? <span className="text-[11px] text-[#9aa3b2]">{item.hint}</span> : null}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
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
