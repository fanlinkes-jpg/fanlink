import { initialOf } from "@/lib/initial";
import { type ReactNode } from "react";
import { SfwMedia } from "@/components/sfw-media";
import { showOnlineDot } from "@/lib/online-dot";

/** Confirmación antes de tocar algo en OnlyFans. `danger` pinta el botón en rojo (bloquear, restringir, denunciar). */
export function ConfirmModal({ title, text, confirm, danger, busy, error, onCancel, onConfirm }: { title: string; text: string; confirm: string; danger?: boolean; busy: boolean; error: string | null; onCancel: () => void; onConfirm: () => void }) {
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

export function FanLink({ item, href, copied, onCopy }: { item: string; href: string | null; copied: boolean; onCopy: (href: string) => void }) {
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

export function ToolButton({ label, title, onClick, children, active = false }: { label: string; title: string; onClick: () => void; children: ReactNode; active?: boolean }) {
  return (
    <button type="button" aria-label={label} title={title} aria-pressed={active} onClick={onClick} className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${active ? "bg-[#e7f0ff] text-[#2456c7]" : "text-[#1c2333] hover:bg-[#f3f4f6]"}`}>
      {children}
    </button>
  );
}

export function FanFace({ name, url, online, size = "md" }: { name: string; url: string | null; online: boolean | null; size?: "sm" | "md" }) {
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
