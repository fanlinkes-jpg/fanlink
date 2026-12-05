/** Ancho mínimo de cada tarjeta. La cuadrícula añade o quita columnas con auto-fill. */
export const VAULT_GRID_MIN_COL = 140;
export const VAULT_GRID_GAP = 12;

/** Tope del modal de la bóveda del chat, en píxeles CSS, con 1 rem de margen a cada lado. */
export const VAULT_MODAL_MAX_WIDTH = 1200;
export const VAULT_MODAL_MAX_HEIGHT = 900;
export const VAULT_MODAL_MARGIN_PX = 16;

/** Tamaño del modal para que quepa siempre en la ventana, centrado y sin desbordar. */
export function vaultModalBox(viewportWidth: number, viewportHeight: number): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(VAULT_MODAL_MAX_WIDTH, viewportWidth - VAULT_MODAL_MARGIN_PX * 2)),
    height: Math.max(0, Math.min(VAULT_MODAL_MAX_HEIGHT, viewportHeight - VAULT_MODAL_MARGIN_PX * 2)),
  };
}

/** Columnas que caben en el ancho de la cuadrícula (auto-fill / minmax). */
export function vaultGridColumns(width: number, minCol = VAULT_GRID_MIN_COL, gap = VAULT_GRID_GAP): number {
  if (width <= 0) return 1;
  return Math.max(1, Math.floor((width + gap) / (minCol + gap)));
}

export const VAULT_GRID_CLASS = [
  "grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-4 pb-4",
  "grid-cols-[repeat(auto-fill,minmax(140px,1fr))]",
].join(" ");

export const VAULT_MODAL_FRAME_CLASS = [
  "flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[#e6e8ee] bg-white shadow-xl",
  "h-[min(900px,calc(100dvh-2rem))] w-[min(1200px,calc(100vw-2rem))]",
  "max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)]",
  // Móvil: pantalla completa, sin márgenes ni esquinas.
  "max-md:h-dvh max-md:max-h-dvh max-md:w-screen max-md:max-w-none max-md:rounded-none max-md:border-0",
].join(" ");

export const VAULT_MODAL_BACKDROP_CLASS = "fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4 max-md:p-0";
