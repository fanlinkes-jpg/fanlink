import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";

/**
 * Lupa junto al nombre de la creadora. Al pulsarla se despliega el campo;
 * se cierra con la X o con Escape.
 */
export function ChatListSearch({
  creatorName,
  query,
  onQuery,
}: {
  creatorName: string;
  query: string;
  onQuery: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    onQuery("");
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold uppercase tracking-wide">{creatorName}</h1>
        <button
          type="button"
          aria-label="Buscar un fan"
          aria-expanded={open}
          aria-controls="chat-list-search"
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#6d7585] transition-colors hover:bg-[#eef2ff] ${open ? "bg-[#eef2ff] text-[#2456c7]" : ""}`}
          onClick={() => (open ? close() : setOpen(true))}
        >
          <Search className="h-4 w-4" />
        </button>
      </div>
      {open ? (
        <div id="chat-list-search" role="search" className="flex items-center gap-1 rounded-lg border border-[#e6e8ee] bg-white px-2 focus-within:border-[#3b6cff]">
          <Search className="h-3.5 w-3.5 shrink-0 text-[#8a93a3]" aria-hidden />
          <input
            ref={input}
            aria-label="Buscar un fan"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") close();
            }}
            placeholder="Nombre, apodo o @usuario"
            className="h-8 min-w-0 flex-1 bg-transparent text-sm text-[#1d2433] outline-none placeholder:text-[#8a93a3]"
          />
          <button type="button" aria-label="Cerrar búsqueda" className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[#6d7585] hover:bg-[#eef2ff]" onClick={close}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
