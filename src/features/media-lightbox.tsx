import { type ReactNode } from "react";
import { X } from "lucide-react";
import { useOverlayEscape } from "@/lib/overlay-escape";

export function MediaLightbox({
  label,
  closeLabel = "Cerrar vista previa",
  onClose,
  children,
  stageClassName,
}: {
  label: string;
  closeLabel?: string;
  onClose: () => void;
  children: ReactNode;
  stageClassName?: string;
}) {
  useOverlayEscape(true, onClose);
  return (
    <div
      className="fixed inset-0 z-[110] grid place-items-center bg-black/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-media-lightbox
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        type="button"
        aria-label={closeLabel}
        className="absolute right-4 top-4 z-20 grid h-9 w-9 place-items-center rounded-full bg-white/90 text-[#1c2333] shadow"
        onClick={onClose}
      >
        <X className="h-5 w-5" />
      </button>
      <div
        data-preview-stage
        className={stageClassName ?? "relative z-10 max-h-[80vh] max-w-full"}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
