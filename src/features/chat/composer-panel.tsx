import { initialOf } from "@/lib/initial";
import { type VaultItem } from "@/lib/crm";
import { ComposerTranslationPanel } from "@/features/translate-ui";
import { FULL_EMOJIS, TEXT_COLORS } from "@/lib/composer-tools";
import { vaultMediaSrc } from "@/lib/chat-media";
import { VaultBrowser } from "@/features/vault-browser";

export type ComposerPanel = "guiones" | "vault" | "gif" | "etiqueta" | "formato" | "traduccion" | "emojis" | null;

export type PendingFile = { id: string; url: string | null; name: string; kind: "image" | "video" | "vault"; free?: boolean; seconds?: number | null; offerLabel?: string | null; dateLabel?: string | null };

export function VaultThumbRow({ creatorId, pieces }: { creatorId: string; pieces: Array<{ id: string; name: string }> }) {
  return (
    <span className="mb-1 flex justify-end gap-1">
      {pieces.map((piece) => (
        <img key={piece.id} alt="" src={vaultMediaSrc(creatorId, piece.id)} className="h-16 w-12 rounded object-cover" />
      ))}
    </span>
  );
}

export function panelLabel(panel: Exclude<ComposerPanel, null>): string {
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
    case "traduccion":
      return "Panel Translation";
    case "emojis":
      return "Panel Emojis";
    default: {
      const neverPanel: never = panel;
      return neverPanel;
    }
  }
}

export function ComposerPanelBody({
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
  onOpenFolder?: (listId: string | null) => void;
}) {
  switch (panel) {
    case "vault": {
      return (
        <div role="region" aria-label="Panel Add from media vault" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {reading ? <p className="px-4 py-2 text-sm text-[#8a96a3]">Leyendo la bóveda de OnlyFans…</p> : null}
          {creatorId && creatorId !== "all" ? (
            <VaultBrowser layout="of" creatorId={creatorId} fanKey={fanKey} reloadToken={vaultReload} thumbPage={thumbPage} pageItems={ofVault} reading={reading} onAttach={onVault} onClose={onClose} onMore={onVaultMore} onOpenFolder={onOpenFolder} />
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
    case "traduccion":
      return (
        <ComposerTranslationPanel
          draft={draft}
          fanTexts={fanTexts}
          fanChoice={fanChoice}
          onFanChoice={onFanChoice}
          onTranslated={onDraftTranslated}
          canUndo={canUndoTranslation}
          onUndo={onUndoTranslation}
        />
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
