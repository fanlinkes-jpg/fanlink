import { useEffect, useState, type RefObject } from "react";

/** Solo guarda "1" / "0": nunca datos del fan. */
export const FAN_CARD_PIN_KEY = "fanlink.fanCardPinned";
/** Ancho mínimo del chat (lista 340 + conversación ~460 + ficha 320) para poder fijar. */
export const FAN_CARD_PIN_MIN_WIDTH = 1120;

function readPinned(): boolean {
  try {
    return window.localStorage.getItem(FAN_CARD_PIN_KEY) === "1";
  } catch {
    return false;
  }
}

export function useFanCardPinned(): [boolean, (next: boolean) => void] {
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    setPinned(readPinned());
  }, []);
  const set = (next: boolean) => {
    setPinned(next);
    try {
      window.localStorage.setItem(FAN_CARD_PIN_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  return [pinned, set];
}

/** ¿Cabe la ficha fija? Desde lg y si el contenedor del chat tiene ancho suficiente. */
export function useFanCardFits(ref: RefObject<HTMLElement | null>): boolean {
  const [fits, setFits] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const lg = window.matchMedia("(min-width: 1024px)");
    const check = () => setFits(lg.matches && node.getBoundingClientRect().width >= FAN_CARD_PIN_MIN_WIDTH);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(node);
    lg.addEventListener("change", check);
    return () => {
      observer.disconnect();
      lg.removeEventListener("change", check);
    };
  }, [ref]);
  return fits;
}
