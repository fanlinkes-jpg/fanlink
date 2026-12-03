import { useState } from "react";
import { VAULT_THUMB_MISSING, vaultMediaSrc, vaultPieceName } from "@/lib/chat-media";

/** Miniatura de un medio de la bóveda ya elegido, con el interruptor Gratis / De pago y la X. La usan el chat y el masivo. */
export function VaultOfferThumb({
  creatorId,
  mediaId,
  name,
  free,
  seconds,
  dateLabel,
  offerLabel,
  onToggle,
  onRemove,
}: {
  creatorId: string;
  mediaId: string;
  name: string;
  free: boolean;
  seconds: number | null;
  dateLabel: string | null;
  offerLabel: string | null;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <figure className="relative h-28 w-24 shrink-0 overflow-hidden rounded-xl bg-[#d7dee8]">
      {broken || !creatorId ? (
        <span className="grid h-full w-full place-items-center px-1 text-center text-[10px] text-[#5c6570]">{vaultPieceName(name) || VAULT_THUMB_MISSING}</span>
      ) : (
        <img src={vaultMediaSrc(creatorId, mediaId)} alt="" className="h-full w-full object-cover" onError={() => setBroken(true)} />
      )}
      <button
        type="button"
        aria-pressed={!free}
        aria-label={free ? "Gratis. Pulsar para dejarlo de pago" : "De pago. Pulsar para dejarlo gratis"}
        className={`absolute left-1 top-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${free ? "bg-black/70 text-white" : "bg-[#ff5a7a] text-white"}`}
        onClick={onToggle}
      >
        {free ? "Gratis" : (offerLabel ?? "De pago")}
      </button>
      <button type="button" aria-label={`Quitar ${name}`} className="absolute right-1 top-1 grid h-4 w-4 place-items-center rounded-full bg-black/70 text-[10px] text-white" onClick={onRemove}>×</button>
      {seconds != null ? <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] text-white">{formatClip(seconds)}</span> : null}
      {dateLabel ? <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 text-[10px] text-white">{dateLabel}</span> : null}
    </figure>
  );
}

function formatClip(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
