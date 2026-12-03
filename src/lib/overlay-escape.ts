import { useEffect, useRef } from "react";

type CloseFn = () => void;

const stack: CloseFn[] = [];
let listening = false;

function onKey(event: KeyboardEvent): void {
  handleOverlayEscape(event);
}

function ensureListener(): void {
  if (listening || typeof window === "undefined") return;
  window.addEventListener("keydown", onKey, true);
  listening = true;
}

/** Cierra el overlay más reciente. En captura, para que gane a la vista en vivo u otros listeners. */
export function handleOverlayEscape(event: { key: string; preventDefault(): void; stopImmediatePropagation(): void }): boolean {
  if (event.key !== "Escape") return false;
  const close = stack.pop();
  if (!close) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  close();
  return true;
}

/** Empila un cierre. El último en abrirse (el visor sobre el modal) es el primero en cerrarse. */
export function pushOverlayEscape(close: CloseFn): () => void {
  ensureListener();
  stack.push(close);
  return () => {
    const index = stack.lastIndexOf(close);
    if (index >= 0) stack.splice(index, 1);
  };
}

export function useOverlayEscape(active: boolean, close: CloseFn): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    return pushOverlayEscape(() => closeRef.current());
  }, [active]);
}
