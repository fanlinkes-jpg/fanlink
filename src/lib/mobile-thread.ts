/**
 * Chat en móvil: por debajo de `md` (768 px) el hilo se abre a pantalla completa encima de la lista.
 * El estado vive en la URL (`/mensajes?hilo=1`) para que el «atrás» del navegador vuelva a la lista; la ficha del fan añade `&ficha=1` y «atrás» la cierra y deja el hilo.
 * En escritorio el parámetro no cambia nada: lista y hilo se ven a la vez.
 */
export const MOBILE_CHAT_QUERY = "(max-width: 767px)";

export type MensajesSearch = { hilo?: 1; ficha?: 1 };

const isOn = (raw: unknown) => raw === "1" || raw === 1 || raw === true;

/** Solo `hilo=1` abre el hilo; `ficha=1` abre además la ficha del fan y solo vale dentro de un hilo. Cualquier otro valor se ignora. */
export function parseMensajesSearch(search: Record<string, unknown>): MensajesSearch {
  if (!isOn(search.hilo)) return {};
  return isOn(search.ficha) ? { hilo: 1, ficha: 1 } : { hilo: 1 };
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

/**
 * Padding inferior del composer en el hilo móvil.
 * El hilo se recorta al viewport visual (teclado o barra de Safari). Si ese recorte
 * ya deja el hilo por encima de la zona segura, no se vuelve a sumar
 * env(safe-area-inset-bottom) (en un iPhone son ~34 px + 34 px ≈ 70 px de hueco).
 * Solo se añade el solape real con la barra de inicio, como mínimo 8 px.
 */
export function visibleSafeAreaBottom(input: {
  visualHeight: number;
  visualTop: number;
  innerHeight: number;
  screenHeight: number;
  safeBottom: number;
}): number {
  const min = 8;
  if (!(input.safeBottom > 0) || !(input.visualHeight > 0)) return min;
  const threadBottom = Math.max(0, input.visualTop) + input.visualHeight;
  const looksLikeDeviceScreen = input.screenHeight <= 1024 && input.screenHeight >= input.innerHeight;
  const physical = looksLikeDeviceScreen ? input.screenHeight : input.innerHeight;
  const overlap = Math.max(0, threadBottom - (physical - input.safeBottom));
  if (overlap <= 0) return min;
  return Math.max(min, Math.min(input.safeBottom, overlap));
}

/** Lee env(safe-area-inset-bottom) en píxeles (0 si el navegador no tiene zona segura). `data-sim-safe-bottom` solo sirve para emularla en capturas. */
export function measureSafeAreaBottom(doc: Document): number {
  const sim = doc.documentElement.getAttribute("data-sim-safe-bottom");
  if (sim != null && sim !== "") {
    const value = Number(sim);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const probe = doc.createElement("div");
  probe.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:env(safe-area-inset-bottom,0px);pointer-events:none;visibility:hidden";
  doc.body.append(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height;
}
