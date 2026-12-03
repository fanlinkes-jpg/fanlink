import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { MessagePriceDialog } from "@/features/message-price-dialog";
import { VaultBrowser } from "@/features/vault-browser";
import { VaultModalFrame } from "@/features/vault-modal-frame";
import { VaultOfferThumb } from "@/features/vault-offer-thumb";
import { vaultPieceName } from "@/lib/chat-media";
import { readChatVault } from "@/lib/of-sessions";
import { addPickedMedia, isPaidMedia, mediaNeedsPrice, pieceHasPrice, priceAndMarkPaid, priceDialogInitial, removeMedia, setMediaPaid, sharedTierPrice, tiersToPrice, type PickedVault } from "@/lib/mass/media-pick";
import { mergeVaultPage, vaultLoadAllowed } from "@/lib/vault-load";
import { MAX_MEDIA, type MassCluster, type MassPiece } from "@/lib/mass/wizard";

type OfItem = { id: string; title: string; kind: "foto" | "video" | "audio" | "gif" | null };

const PRICE_CLEARED = "Has dejado todos los medios en gratis. El precio se ha quitado.";
const PRICE_NEEDED_FOR_PAID = "Para dejar este medio de pago, pon un precio de 3 a 200 $. Sigue gratis.";
const PRICE_NEEDED = "Pon un precio de 3 a 200 $ o cancela. Para quitar el precio, deja todos los medios en gratis.";
const MIXED_PRICE_WARNING = "Hay precios distintos por tipo de fan. Si guardas, todos quedarán a este precio.";

/**
 * Lectura de la bóveda de OnlyFans para el modal: la misma que el chat (readChatVault, página a página).
 * Solo corre al abrir el modal; con el editor cerrado no lee ni rellena nada.
 */
function useOfVaultPages(creatorId: string, onError: (message: string) => void) {
  const [items, setItems] = useState<OfItem[]>([]);
  const [reload, setReload] = useState(0);
  const [reading, setReading] = useState(false);
  const [thumbPage, setThumbPage] = useState({ listId: "all", offset: 0 });
  const page = useRef({ listId: "all", offset: 0, busy: false });
  const generation = useRef(0);
  const pending = useRef<{ listId: string; offset: number } | null>(null);

  function takePending() {
    const next = pending.current;
    pending.current = null;
    return next;
  }

  async function load(listId = "all", offset = 0): Promise<void> {
    if (!creatorId) return;
    if (!vaultLoadAllowed(page.current, { listId, offset })) {
      pending.current = { listId, offset };
      return;
    }
    pending.current = null;
    const mine = generation.current + 1;
    generation.current = mine;
    page.current = { listId, offset, busy: true };
    setReading(true);
    try {
      const result = await readChatVault({ data: { creatorId, threadKey: "", listId, offset, refresh: offset > 0, purpose: "masivo" } });
      if (mine !== generation.current) return;
      setItems((current) => (offset === 0 ? result.items : mergeVaultPage(current, result.items)));
      setReload((value) => value + 1);
      setThumbPage({ listId, offset });
      const step = result.nextOffset > offset ? result.nextOffset : offset + 40;
      page.current = { listId, offset: result.hasMore ? step : -1, busy: false };
      if (offset === 0 && result.items.length === 0 && result.reason) onError(result.reason);
    } catch (error) {
      if (mine !== generation.current) return;
      page.current = { listId, offset, busy: false };
      if (offset === 0) setItems([]);
      onError(error instanceof Error && error.message ? error.message : "No se ha podido leer la bóveda de OnlyFans.");
    } finally {
      if (mine === generation.current) {
        setReading(false);
        const next = takePending();
        if (next) void load(next.listId, next.offset);
      }
    }
  }

  return {
    items,
    reload,
    reading,
    thumbPage,
    open: () => void load(),
    more: () => void load(page.current.listId, page.current.offset),
    folder: (listId: string | null) => void load(listId ?? "all", 0),
  };
}

function applyChange(onChange: (piece: MassPiece) => void, latest: { current: MassPiece }, change: { piece: MassPiece; clearedPrice: boolean }) {
  latest.current = change.piece;
  onChange(change.piece);
  if (change.clearedPrice) toast.message(PRICE_CLEARED);
}

/**
 * Medios del mensaje: botón «Abrir bóveda» (el mismo modal del chat), miniaturas de lo elegido con quitar,
 * y cada medio gratis o de pago como en el chat. Nada se rellena solo con lo último de la bóveda.
 * El orden en pantalla es el de envío (el de `vaultIds`).
 */
export function MassMediaPicker({ creatorId, piece, clusters, onChange }: { creatorId: string; piece: MassPiece; clusters: MassCluster[] | null; onChange: (piece: MassPiece) => void }) {
  const [open, setOpen] = useState(false);
  const [priceFor, setPriceFor] = useState<string | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const latest = useRef(piece);
  latest.current = piece;
  const vault = useOfVaultPages(creatorId, (message) => toast.error(message));
  const usable = creatorId !== "" && creatorId !== "all";
  const priced = pieceHasPrice(piece);
  const full = piece.vaultIds.length >= MAX_MEDIA;
  const tiers = tiersToPrice(clusters);
  const shared = sharedTierPrice(piece, tiers);
  const priceOpen = priceFor !== null;
  const editingPrice = priceFor === "";

  function openVault() {
    if (!usable) return;
    setOpen(true);
    vault.open();
  }

  function attach(item: PickedVault) {
    setTitles((current) => ({ ...current, [item.id]: item.title }));
    const added = addPickedMedia(latest.current, creatorId, [{ ...item, creatorId: item.creatorId ?? creatorId }]);
    latest.current = added.piece;
    onChange(added.piece);
    if (added.skippedLimit > 0) toast.error(`Como mucho ${MAX_MEDIA} medios. No se han añadido ${added.skippedLimit}.`);
  }

  function toggle(id: string) {
    if (isPaidMedia(piece, id)) {
      applyChange(onChange, latest, setMediaPaid(piece, id, false));
    } else if (mediaNeedsPrice(piece)) {
      setPriceFor(id);
    } else {
      applyChange(onChange, latest, setMediaPaid(piece, id, true));
    }
  }

  return (
    <div className="space-y-2" data-testid="mass-media-picker">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="soft" disabled={!usable || full} onClick={openVault}>Abrir bóveda</Button>
        <span className="text-xs text-muted">
          {piece.vaultIds.length === 0 ? "Sin medios. Elige el contenido en la bóveda." : `${piece.vaultIds.length} de ${MAX_MEDIA} medios`}
        </span>
        {piece.vaultIds.length > 0 ? (
          <button type="button" className="ml-auto rounded-full bg-[#eef6ff] px-2 py-0.5 text-xs font-semibold text-[#2456c7]" onClick={() => setPriceFor("")}>
            {priced ? "Cambiar precio" : "Poner precio"}
          </button>
        ) : null}
      </div>
      {piece.vaultIds.length > 0 ? (
        <div className="flex gap-2 overflow-x-auto rounded-xl bg-[#eef6ff] p-2" aria-label="Medios elegidos" data-testid="mass-media-chosen">
          {piece.vaultIds.map((id) => {
            const free = !isPaidMedia(piece, id);
            return (
              <div key={id} data-media-id={id} data-testid={free ? "mass-media-free-item" : "mass-media-paid-item"}>
                <VaultOfferThumb
                  creatorId={creatorId}
                  mediaId={id}
                  name={vaultPieceName(titles[id] ?? "")}
                  free={free}
                  seconds={null}
                  dateLabel={null}
                  offerLabel={null}
                  onToggle={() => toggle(id)}
                  onRemove={() => applyChange(onChange, latest, removeMedia(piece, id))}
                />
              </div>
            );
          })}
        </div>
      ) : null}
      {open && typeof document !== "undefined" ? createPortal(
        <VaultModalFrame onClose={() => setOpen(false)}>
          <div role="region" aria-label="Panel Add from media vault" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {vault.reading ? <p className="px-4 py-2 text-sm text-[#8a96a3]">Leyendo la bóveda de OnlyFans…</p> : null}
            <VaultBrowser layout="of" creatorId={creatorId} fanKey={null} reloadToken={vault.reload} thumbPage={vault.thumbPage} pageItems={vault.items} reading={vault.reading} onAttach={attach} onClose={() => setOpen(false)} onMore={vault.more} onOpenFolder={vault.folder} />
          </div>
        </VaultModalFrame>,
        document.body,
      ) : null}
      {priceOpen ? (
        <MessagePriceDialog
          initial={editingPrice ? priceDialogInitial(shared.cents) : ""}
          creatorId={creatorId}
          threadKey={null}
          mode="masivo"
          warning={editingPrice && shared.mixed ? MIXED_PRICE_WARNING : null}
          onCancel={() => setPriceFor(null)}
          onSave={(cents) => {
            const target = priceFor;
            // Vacío o 0 es «gratis» en el chat; en el masivo no hay nada que guardar. El diálogo sigue abierto y se avisa.
            if (cents == null || cents <= 0) {
              toast.error(target ? PRICE_NEEDED_FOR_PAID : PRICE_NEEDED);
              return;
            }
            setPriceFor(null);
            if (tiers.length === 0) {
              toast.error("Calcula la audiencia para poner el precio por tipo de fan.");
              return;
            }
            onChange(target ? priceAndMarkPaid(piece, target, cents, tiers) : { ...piece, prices: { ...piece.prices, ...Object.fromEntries(tiers.map((tier) => [tier, cents])) } });
          }}
        />
      ) : null}
    </div>
  );
}
