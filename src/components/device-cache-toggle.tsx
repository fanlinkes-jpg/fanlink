import { useSyncExternalStore } from "react";
import { saveChatsOnDevice, setSaveChatsOnDevice, subscribeSaveChats } from "@/lib/cache-runtime";

const onServer = () => true;

/**
 * «Guardar chats en este dispositivo». Vale solo para este navegador (cada ordenador decide); activado por
 * defecto. Al apagarlo se borran al momento los chats guardados aquí; al cerrar sesión se borra todo.
 */
export function DeviceCacheToggle() {
  const on = useSyncExternalStore(subscribeSaveChats, saveChatsOnDevice, onServer);
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      data-testid="device-save-chats"
      onClick={() => void setSaveChatsOnDevice(!on)}
      className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm text-fg hover:bg-raised"
    >
      <span className="min-w-0">
        <span className="block">Guardar chats en este dispositivo</span>
        <span className="block text-xs text-muted">Abre más rápido. Se borra al cerrar sesión.</span>
      </span>
      <span
        aria-hidden
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-primary" : "bg-line"}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
      </span>
    </button>
  );
}
