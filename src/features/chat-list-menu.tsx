import { ArrowUpDown } from "lucide-react";
import { useState } from "react";
import { chatListViewChanges, type ChatListOrder, type ChatListView } from "@/lib/chat-list-view";

/**
 * Menú de orden y filtros de la lista de chats (estilo Infloww). Interfaz mínima: el diseño fino lo hace Diseño
 * sobre este mismo contrato de props. Sin datos técnicos a la vista.
 */
export function chatListOrderLabel(order: ChatListOrder): string {
  return order === "oldest" ? "Más antiguos primero" : "Más recientes primero";
}

export function ChatListMenu({
  view,
  onView,
  selecting,
  onSelecting,
  onMarkAll,
  markAllBusy = false,
  canMarkAll = true,
}: {
  view: ChatListView;
  onView: (next: ChatListView) => void;
  selecting: boolean;
  onSelecting: (next: boolean) => void;
  /** Marca como leídos todos los chats de la creadora elegida. Escribe en OnlyFans. */
  onMarkAll: () => void;
  markAllBusy?: boolean;
  canMarkAll?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const changes = chatListViewChanges(view);
  const close = () => {
    setOpen(false);
    setConfirming(false);
  };
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-[#6d7585]">
      <span>{chatListOrderLabel(view.order)}</span>
      <span className="relative inline-block">
        <button
          type="button"
          aria-label="Orden y filtros de la lista"
          aria-haspopup="menu"
          aria-expanded={open}
          title="Orden y filtros"
          className="relative rounded p-1 text-[#6d7585] hover:bg-[#f3f4f6] hover:text-[#1d2433]"
          onClick={() => { setOpen((value) => !value); setConfirming(false); }}
        >
          <ArrowUpDown className="h-4 w-4" />
          {changes > 0 ? <span aria-hidden="true" className="absolute right-0 top-0 h-2 w-2 rounded-full bg-[#3b6cff]" /> : null}
        </button>
        {open ? (
          <>
            <button type="button" aria-label="Cerrar el menú de la lista" className="fixed inset-0 z-20 cursor-default" onClick={close} />
            <div role="menu" aria-label="Orden y filtros" className="absolute right-0 z-30 mt-1 w-64 rounded-lg border border-[#e6e8ee] bg-white py-1 text-left text-xs text-[#1d2433] shadow-lg">
              <div role="radiogroup" aria-label="Orden" className="border-b border-[#e6e8ee] pb-1">
                {(["newest", "oldest"] as const).map((order) => (
                  <label key={order} className="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-[#f4f7ff]">
                    <input type="radio" name="chat-list-order" checked={view.order === order} onChange={() => onView({ ...view, order })} />
                    {chatListOrderLabel(order)}
                  </label>
                ))}
              </div>
              <div className="border-b border-[#e6e8ee] py-1">
                <label className="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-[#f4f7ff]">
                  <input type="checkbox" checked={view.hideMuted} onChange={(event) => onView({ ...view, hideMuted: event.target.checked })} />
                  Ocultar chats silenciados
                </label>
                <label className="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-[#f4f7ff]">
                  <input type="checkbox" checked={view.hideCreators} onChange={(event) => onView({ ...view, hideCreators: event.target.checked })} />
                  Ocultar chats con creadoras
                </label>
              </div>
              {confirming ? (
                <div className="space-y-2 border-b border-[#e6e8ee] px-3 py-2">
                  <p>¿Marcar todos los chats de esta cuenta como leídos?</p>
                  <div className="flex gap-2">
                    <button type="button" className="rounded-full bg-[#3b6cff] px-3 py-1 text-white" onClick={() => { close(); onMarkAll(); }}>Sí, marcar</button>
                    <button type="button" className="rounded-full bg-[#f3f4f6] px-3 py-1 text-[#6d7585]" onClick={() => setConfirming(false)}>No</button>
                  </div>
                </div>
              ) : (
                <button type="button" role="menuitem" disabled={markAllBusy || !canMarkAll} className="block w-full px-3 py-2 text-left hover:bg-[#f4f7ff] disabled:cursor-not-allowed disabled:text-[#a3aab8]" onClick={() => setConfirming(true)}>
                  {markAllBusy ? "Marcando…" : "Marcar todo como leído"}
                </button>
              )}
              <button type="button" role="menuitem" className="block w-full border-t border-[#e6e8ee] px-3 py-2 text-left hover:bg-[#f4f7ff]" onClick={() => { close(); onSelecting(!selecting); }}>
                {selecting ? "Cancelar selección" : "Seleccionar"}
              </button>
            </div>
          </>
        ) : null}
      </span>
    </div>
  );
}

/** Barra de la selección múltiple: cuántos chats hay elegidos y la acción de marcarlos como leídos. */
export function ChatListSelectionBar({
  count,
  busy,
  onMarkRead,
  onCancel,
}: {
  count: number;
  busy: boolean;
  onMarkRead: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-[#6d7585]" role="toolbar" aria-label="Selección de chats">
      <span>{count === 0 ? "Elige chats" : count === 1 ? "1 chat elegido" : `${count} chats elegidos`}</span>
      <span className="flex gap-2">
        <button type="button" disabled={count === 0 || busy} className="rounded-full bg-[#3b6cff] px-3 py-1 text-white disabled:bg-[#c9d3f5]" onClick={onMarkRead}>{busy ? "Marcando…" : "Marcar como leídos"}</button>
        <button type="button" className="rounded-full bg-[#f3f4f6] px-3 py-1" onClick={onCancel}>Cancelar</button>
      </span>
    </div>
  );
}
