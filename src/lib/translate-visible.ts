import { useEffect, useRef, useState } from "react";

/**
 * Al abrir un chat solo se traducen los últimos mensajes del fan (de abajo hacia arriba). El resto se
 * traduce según la persona sube y los va viendo: nunca se pide la traducción de un mensaje que no se ha
 * visto. Con 80 mensajes, abrir pide 4, no 80. Todo esto solo con «Traducir la conversación» activado
 * arriba (apagado por defecto): apagado, no se pide nada.
 */
export const TRANSLATE_OPEN_COUNT = 4;

/** Claves de los últimos `count` mensajes del fan con texto, del más nuevo hacia arriba. Orden de entrada: antiguo → nuevo. */
export function recentFanKeys(messages: ReadonlyArray<{ messageKey: string; fromFan: boolean; body: string }>, count = TRANSLATE_OPEN_COUNT): Set<string> {
  return new Set(messages.filter((message) => message.fromFan && message.body.trim() !== "").slice(-count).map((message) => message.messageKey));
}

/** Un mensaje se traduce si es de los últimos del fan, o si ya se vio en pantalla tras mover la lista. */
export function mayTranslate(input: { recent: boolean; seen: boolean; moved: boolean }): boolean {
  return input.recent || (input.moved && input.seen);
}

/** ¿Se pide la traducción de este mensaje? Apagado arriba, no; el icono del propio mensaje es una orden explícita. */
export function shouldTranslate(input: { auto: boolean; override: "on" | "off" | null; allowed: boolean }): boolean {
  return input.override ? input.override === "on" : input.auto && input.allowed;
}

/**
 * Para un mensaje: `ref` va en su elemento. Marca «visto» cuando entra en pantalla (IntersectionObserver, sin
 * margen) y lo recuerda. `allowed` dice si ya se puede pedir su traducción.
 */
export function useTranslateGate(recent: boolean, moved: boolean): { ref: React.RefObject<HTMLLIElement | null>; allowed: boolean } {
  const ref = useRef<HTMLLIElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || recent || typeof IntersectionObserver === "undefined") return;
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen, recent]);
  // Una vez permitido sigue permitido: un mensaje nuevo desplaza «los últimos» y no debe quitar traducciones ya hechas.
  const granted = useRef(false);
  if (mayTranslate({ recent, seen, moved })) granted.current = true;
  return { ref, allowed: granted.current };
}
