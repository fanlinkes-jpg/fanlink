/**
 * La capa de Fanlink sobre la pantalla nativa de OnlyFans: qué fan tiene abierto
 * la página y qué avisos le tocan. Funciones puras, sin React.
 */

export type DeskAccount = { creatorId: string; enabled: boolean; reason: string | null };

/** Cuenta que se muestra en directo. Respeta la cuenta elegida en el menú si tiene la vista. */
export function pickLiveCreator(accounts: readonly DeskAccount[], menuCreatorId: string, picked: string | null): string | null {
  const enabled = accounts.filter((account) => account.enabled).map((account) => account.creatorId);
  if (menuCreatorId !== "all") return enabled.includes(menuCreatorId) ? menuCreatorId : null;
  if (picked && enabled.includes(picked)) return picked;
  return enabled[0] ?? null;
}

/** Motivo por el que no hay pantalla nativa para la cuenta del menú, o null si la hay. */
export function liveOffReason(accounts: readonly DeskAccount[], menuCreatorId: string): string | null {
  if (pickLiveCreator(accounts, menuCreatorId, null)) return null;
  const own = accounts.find((account) => account.creatorId === menuCreatorId);
  return own?.reason ?? accounts.find((account) => account.reason)?.reason ?? "Vista en directo desactivada";
}

/** El hilo de nuestra base que corresponde al chat abierto en OnlyFans. */
export function deskThreadFor<T extends { creatorId: string; threadKey: string; fanKey: string | null }>(
  threads: readonly T[],
  creatorId: string | null,
  nativeChat: string | null,
): T | null {
  if (!creatorId || !nativeChat) return null;
  return threads.find((thread) => thread.creatorId === creatorId && (thread.threadKey === nativeChat || thread.fanKey === nativeChat)) ?? null;
}

export type DeskPending = { creatorId: string; threadKey: string | null; status: "pending" | "error"; errorReason: string | null; authorId: string | null };

/** Avisos del fan abierto. «Pendiente de confirmar» siempre se enseña: no se reintenta, pero se ve. */
export function deskNotices(
  pending: readonly DeskPending[],
  thread: { creatorId: string; threadKey: string } | null,
  userId: string | null,
): string[] {
  if (!thread) return [];
  const mine = pending.filter((item) => item.creatorId === thread.creatorId && item.threadKey === thread.threadKey);
  const awaiting = mine.filter((item) => item.errorReason === "Pendiente de confirmar").length;
  const errors = mine.filter((item) => item.status === "error" && item.authorId != null && item.authorId === userId).length;
  const scheduled = mine.filter((item) => item.status === "pending" && item.errorReason !== "Pendiente de confirmar").length;
  const out: string[] = [];
  if (awaiting > 0) out.push(`${awaiting} ${awaiting === 1 ? "envío" : "envíos"} pendiente de confirmar: mira el chat antes de repetirlo.`);
  if (errors > 0) out.push(`${errors} ${errors === 1 ? "envío tuyo no salió" : "envíos tuyos no salieron"}.`);
  if (scheduled > 0) out.push(`${scheduled} ${scheduled === 1 ? "mensaje pendiente" : "mensajes pendientes"} en Fanlink.`);
  return out;
}

/** Precio medio de los PPV que el fan ya compró en este hilo. */
export function ppvAverageCents(messages: ReadonlyArray<{ fromFan: boolean; purchased: boolean | null; priceCents: number | null }>): number | null {
  const paid = messages.flatMap((message) => (
    !message.fromFan && message.purchased === true && message.priceCents != null && message.priceCents > 0 ? [message.priceCents] : []
  ));
  if (paid.length === 0) return null;
  return Math.round(paid.reduce((sum, price) => sum + price, 0) / paid.length);
}
