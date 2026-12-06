import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { CreatorMark } from "@/components/creator-mark";

export type CreatorChipOption = { id: string; name: string; hue: number };

/** Chip desplegable de Vault Pro: avatar, nombre y chevron, sincronizable con el carril. */
export function CreatorChipPicker({
  creator,
  creators,
  avatars,
  onCreator,
}: {
  creator: CreatorChipOption | null;
  creators: readonly CreatorChipOption[];
  avatars: Record<string, string | null | undefined>;
  onCreator: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative w-full md:w-auto" data-testid="creator-chip-picker">
      <button
        type="button"
        aria-label="Creadora"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-h-11 w-full items-center gap-2 rounded-full border border-[#e3e7ef] bg-white pl-1 pr-3 text-sm font-medium hover:border-[#c9d3ea] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 md:h-9 md:min-h-9 md:w-auto"
      >
        {creator ? (
          <>
            <CreatorMark name={creator.name} hue={creator.hue} avatarUrl={avatars[creator.id] ?? null} size="md" />
            <span className="min-w-0 flex-1 truncate md:max-w-[180px] md:flex-none">{creator.name}</span>
          </>
        ) : (
          <span className="flex-1 truncate text-[#8a93a6]">Elige una creadora</span>
        )}
        <ChevronDown className="h-4 w-4 shrink-0 text-[#8a93a6]" aria-hidden="true" />
      </button>
      {open ? (
        <>
          <button type="button" aria-label="Cerrar" className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)} />
          <ul
            role="listbox"
            aria-label="Creadoras"
            className="absolute left-0 right-0 z-40 mt-1 max-h-80 overflow-y-auto rounded-xl border border-[#e7eaf0] bg-white p-1 shadow-xl md:right-auto md:top-11 md:mt-0 md:w-64"
          >
            {creators.map((item) => {
              const active = item.id === creator?.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      onCreator(item.id);
                      setOpen(false);
                    }}
                    className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm md:min-h-0 md:py-1.5 ${active ? "bg-[#eef3ff] font-semibold" : "hover:bg-[#f5f7fb]"}`}
                  >
                    <CreatorMark name={item.name} hue={item.hue} avatarUrl={avatars[item.id] ?? null} size="md" />
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    {active ? <Check className="h-4 w-4 shrink-0 text-[#3b6cff]" aria-hidden="true" /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}
