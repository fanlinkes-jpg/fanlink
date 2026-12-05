// SIN imports: lo carga el navegador desde real-chats.tsx. Si aquí se importa algo de servidor
// (chat-store, live/debug, send/…), el bundle del cliente arrastra playwright y la lista de chats no se pinta.

/** Texto para el chatter mientras el hilo sigue trayendo lo que falta. */
export const OPEN_THREAD_GAP_NOTICE = "Trayendo mensajes que faltan de esta conversación…";

/** Aviso en el hilo: nada técnico, y no tapa el de «Cargando mensajes anteriores…». */
export function openThreadGapBanner(openGap: string | null, openThread: string | null, olderBusy: boolean): string | null {
  if (olderBusy) return "Cargando mensajes anteriores…";
  if (openGap != null && openGap === openThread) return OPEN_THREAD_GAP_NOTICE;
  return null;
}
