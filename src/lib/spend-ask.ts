/** Mientras no llegue respuesta, un fan no se vuelve a pedir antes de esto (aunque cambie la lista de visibles). */
export const SPEND_ASK_COOLDOWN_MS = 30_000;

/**
 * Fans a pedir ahora y, si alguno sigue en espera, cuántos ms faltan para poder pedirlo.
 * `askedAt` guarda cuándo se pidió cada fan sin respuesta; quien ya tiene respuesta no entra en `ids` de origen.
 */
export function planSpendAsk(
  ids: readonly string[],
  askedAt: ReadonlyMap<string, number>,
  now: number,
  cooldownMs = SPEND_ASK_COOLDOWN_MS,
): { ask: string[]; waitMs: number | null } {
  const ask: string[] = [];
  let waitMs: number | null = null;
  for (const id of ids) {
    const at = askedAt.get(id);
    const left = at == null ? 0 : at + cooldownMs - now;
    if (left <= 0) {
      ask.push(id);
      continue;
    }
    waitMs = waitMs == null ? left : Math.min(waitMs, left);
  }
  return { ask, waitMs };
}
