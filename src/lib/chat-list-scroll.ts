/** Distancia al fondo (px) a la que se pide la página siguiente de la lista de chats. */
export const CHAT_LIST_LOAD_DISTANCE_PX = 48;

/** Si una página no responde, se suelta el indicador y se ofrece reintentar. */
export const CHAT_LIST_LOAD_TIMEOUT_MS = 25_000;

/**
 * ¿Hay que pedir la siguiente página? El scroll infinito encadena mientras el chatter
 * sigue al fondo, no ha terminado la lista y no hay un aviso que esperar a reintentar.
 */
export function chatListShouldLoadMore(view: {
  distanceFromBottom: number;
  locked: boolean;
  ended: boolean;
  searching: boolean;
  notice?: string | null;
  clientHeight?: number;
}): boolean {
  if (view.locked || view.ended || view.searching || (view.notice != null && view.notice !== "")) return false;
  if (view.clientHeight != null && view.clientHeight <= 0) return false;
  return view.distanceFromBottom <= CHAT_LIST_LOAD_DISTANCE_PX;
}

export function chatListLoadNotice(result: { ok?: boolean; done?: boolean; reason?: string | null } | null | undefined): {
  ended: boolean;
  notice: string | null;
} {
  if (result?.done) return { ended: true, notice: null };
  if (result && result.ok === false) {
    const reason = result.reason?.trim() ?? "";
    return { ended: false, notice: reason || "No se han podido cargar más conversaciones." };
  }
  return { ended: false, notice: null };
}

export function chatListDistanceFromBottom(node: { scrollHeight: number; scrollTop: number; clientHeight: number }): number {
  return node.scrollHeight - node.scrollTop - node.clientHeight;
}
