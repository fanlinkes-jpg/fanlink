import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Folder } from "lucide-react";
import { SfwMedia } from "@/components/sfw-media";

/** Carpeta de la bóveda en móvil. `count` es null cuando la API no da recuento. */
export type FolderTile = {
  key: string;
  name: string;
  count: string | null;
  /** URL de la miniatura de portada; null = icono de carpeta. */
  coverSrc: string | null;
  /** Acciones propias de la carpeta (Vault Pro: renombrar o borrar). */
  menu?: ReactNode;
};

const BRAND = "#3b6cff";

/** Portada: la miniatura si carga; si no, un icono de carpeta con el estilo de la marca. */
function FolderCover({ src, className = "" }: { src: string | null; className?: string }) {
  const [missing, setMissing] = useState(false);
  useEffect(() => setMissing(false), [src]);
  if (!src || missing) {
    return (
      <span className={`grid place-items-center bg-gradient-to-br from-[#eef3ff] to-[#dfe7ff] text-[#3b6cff] ${className}`}>
        <Folder className="h-10 w-10" strokeWidth={1.6} />
      </span>
    );
  }
  return (
    <SfwMedia className={`block ${className}`}>
      <img src={src} alt="" loading="lazy" onError={() => setMissing(true)} className="h-full w-full object-cover" />
    </SfwMedia>
  );
}

/** Primera vista de la bóveda en móvil: carpetas en cuadrícula (2 columnas; 3 desde 600 px). */
export function FolderGrid({ tiles, onOpen, empty }: { tiles: readonly FolderTile[]; onOpen: (key: string) => void; empty?: string | null }) {
  return (
    <div data-folder-grid className="grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-y-auto p-4 min-[600px]:grid-cols-3 md:hidden">
      {tiles.map((tile) => (
        <div key={tile.key} className="relative">
          <button
            type="button"
            onClick={() => onOpen(tile.key)}
            className="flex min-h-11 w-full flex-col overflow-hidden rounded-2xl border border-[#e3e7ef] bg-white text-left shadow-sm active:scale-[0.98]"
          >
            <FolderCover src={tile.coverSrc} className="aspect-[4/3] w-full" />
            <span className="block px-3 pb-3 pt-2">
              <span className="line-clamp-2 break-words text-sm font-semibold leading-5 text-[#141a2a] [hyphens:none]">{tile.name}</span>
              {tile.count ? <span className="mt-0.5 block text-xs tabular-nums text-[#5c6570]">{tile.count}</span> : null}
            </span>
          </button>
          {tile.menu ? <div className="absolute right-1.5 top-1.5">{tile.menu}</div> : null}
        </div>
      ))}
      {tiles.length === 0 && empty ? <p className="col-span-full text-sm text-[#5c6570]">{empty}</p> : null}
    </div>
  );
}

/** Fila fija sobre los medios: volver a la cuadrícula y chips de carpetas con la activa a la vista. */
export function FolderChips({ tiles, activeKey, onOpen, onBack }: { tiles: readonly FolderTile[]; activeKey: string; onOpen: (key: string) => void; onBack: () => void }) {
  const row = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const box = row.current;
    const chip = box?.querySelector<HTMLElement>("[data-active-chip]");
    if (!box || !chip) return;
    const target = chip.offsetLeft - (box.clientWidth - chip.offsetWidth) / 2;
    box.scrollTo({ left: Math.max(0, target), behavior: "smooth" });
  }, [activeKey, tiles.length]);
  return (
    <div data-folder-chips className="flex shrink-0 items-center gap-2 border-b border-[#eceff3] bg-white py-2 pl-2 md:hidden">
      <button
        type="button"
        aria-label="Volver a las carpetas"
        onClick={onBack}
        className="flex h-11 shrink-0 items-center gap-1 rounded-full bg-[#f1f3f8] pl-2 pr-3 text-sm font-semibold text-[#141a2a]"
      >
        <ChevronLeft className="h-5 w-5" /> Carpetas
      </button>
      <div ref={row} className="relative flex min-w-0 flex-1 gap-2 overflow-x-auto pr-4 [scrollbar-width:none]">
        {tiles.map((tile) => {
          const active = tile.key === activeKey;
          return (
            <button
              key={tile.key}
              type="button"
              aria-pressed={active}
              {...(active ? { "data-active-chip": "" } : {})}
              onClick={() => onOpen(tile.key)}
              className={`h-11 shrink-0 whitespace-nowrap rounded-full px-4 text-sm font-medium ${active ? "font-semibold text-white" : "bg-[#f2f3f5] text-[#1c2333]"}`}
              style={active ? { background: BRAND } : undefined}
            >
              {tile.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
