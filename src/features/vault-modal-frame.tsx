import { type ReactNode } from "react";
import { X } from "lucide-react";
import { useOverlayEscape } from "@/lib/overlay-escape";
import { VAULT_MODAL_BACKDROP_CLASS, VAULT_MODAL_FRAME_CLASS } from "@/lib/vault-grid";

export function VaultModalFrame({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useOverlayEscape(true, onClose);
  return (
    <div
      className={VAULT_MODAL_BACKDROP_CLASS}
      data-vault-modal-backdrop
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div data-vault-modal className={`relative ${VAULT_MODAL_FRAME_CLASS}`}>
        <button
          type="button"
          aria-label="Cerrar bóveda"
          className="absolute right-3 top-3 z-20 grid h-8 w-8 place-items-center rounded-full text-[#8a96a3] hover:bg-[#f2f3f5]"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
        {children}
      </div>
    </div>
  );
}
