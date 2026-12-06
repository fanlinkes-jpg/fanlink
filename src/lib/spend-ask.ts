/** Mientras no llegue respuesta, un fan no se vuelve a pedir antes de esto (aunque cambie la lista de visibles). */
export const SPEND_ASK_COOLDOWN_MS = 30_000;

/** Clave del plazo de 30 s: misma creadora y mismo fan. Un id suelto cruzaría cuentas. */
export function spendAskKey(creatorId: string, fanId: string): string {
  return `${creatorId}:${fanId}`;
}

/**
 * Fans a pedir ahora y, si alguno sigue en espera, cuántos ms faltan para poder pedirlo.
 * `askedAt` guarda cuándo se pidió cada clave sin respuesta; quien ya tiene respuesta no entra en `ids` de origen.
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

/** Igual que `planSpendAsk`, pero el mapa va por `creadora:fan`. Devuelve ids de fan, no las claves. */
export function planCreatorSpendAsk(
  creatorId: string,
  ids: readonly string[],
  askedAt: ReadonlyMap<string, number>,
  now: number,
  cooldownMs = SPEND_ASK_COOLDOWN_MS,
): { ask: string[]; waitMs: number | null } {
  const ask: string[] = [];
  let waitMs: number | null = null;
  for (const id of ids) {
    const at = askedAt.get(spendAskKey(creatorId, id));
    const left = at == null ? 0 : at + cooldownMs - now;
    if (left <= 0) {
      ask.push(id);
      continue;
    }
    waitMs = waitMs == null ? left : Math.min(waitMs, left);
  }
  return { ask, waitMs };
}

export function rememberSpendAsks(
  askedAt: Map<string, number>,
  creatorId: string,
  ids: readonly string[],
  now: number,
): void {
  for (const id of ids) askedAt.set(spendAskKey(creatorId, id), now);
}

export function forgetSpendAsks(askedAt: Map<string, number>, creatorId: string, ids: readonly string[]): void {
  for (const id of ids) askedAt.delete(spendAskKey(creatorId, id));
}

/** Al cambiar de creadora se olvida el plazo: las claves son de esa cuenta. */
export function resetSpendAsksOnCreatorChange(
  askedAt: Map<string, number>,
  previousCreator: string | null,
  nextCreator: string | null,
): void {
  if (previousCreator != null && previousCreator !== nextCreator) askedAt.clear();
}
