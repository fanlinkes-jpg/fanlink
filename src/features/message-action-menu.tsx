import { Bookmark, Copy, Flag, Heart, Pin, Reply, Undo2, EyeOff } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { messageMenuItems, type MessageMenuAction } from "@/lib/message-actions";

const ICONS: Record<MessageMenuAction, typeof Copy> = {
  copy: Copy,
  like: Heart,
  unlike: Heart,
  reply: Reply,
  bookmark: Bookmark,
  pin: Pin,
  hide: EyeOff,
  report: Flag,
  unsend: Undo2,
};

export function MessageActionMenu({
  fromFan,
  liked,
  busy = false,
  onAction,
}: {
  fromFan: boolean;
  liked: boolean | null;
  busy?: boolean;
  onAction: (action: MessageMenuAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const items = messageMenuItems({ fromFan, liked });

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
                  <Icon className={`h-4 w-4 shrink-0 ${item.action === "unlike" ? "fill-current text-[#e11d48]" : ""}`} aria-hidden />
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
    <p data-testid="message-reply-quote" className="border-l-2 border-[#9db8f5] px-3 py-1.5 text-[13px] italic text-[#3c4a66]">
      “{text}
    </p>
  );
}
