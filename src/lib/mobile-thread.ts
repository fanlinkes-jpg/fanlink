/**
 * Chat en móvil: por debajo de `md` (768 px) el hilo se abre a pantalla completa encima de la lista.
 * El estado vive en la URL (`/mensajes?hilo=1`) para que el «atrás» del navegador vuelva a la lista.
 * En escritorio el parámetro no cambia nada: lista y hilo se ven a la vez.
 */
export const MOBILE_CHAT_QUERY = "(max-width: 767px)";

export type MensajesSearch = { hilo?: 1 };

/** Solo `hilo=1` abre el hilo; cualquier otro valor se ignora. */
export function parseMensajesSearch(search: Record<string, unknown>): MensajesSearch {
  const raw = search.hilo;
  return raw === "1" || raw === 1 || raw === true ? { hilo: 1 } : {};
}

export function isMobileChat(matchMedia: ((query: string) => { matches: boolean }) | undefined): boolean {
  if (!matchMedia) return false;
  try {
    return matchMedia(MOBILE_CHAT_QUERY).matches;
  } catch {
    return false;
  }
}

/** Alto y desplazamiento del hilo móvil según el viewport visual (teclado abierto en iOS). */
export function visualViewportBox(input: { height: number; offsetTop: number } | null): { height: string; top: string } | null {
  if (!input || !(input.height > 0)) return null;
  return { height: `${Math.round(input.height)}px`, top: `${Math.max(0, Math.round(input.offsetTop))}px` };
}
