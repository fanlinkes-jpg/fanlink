/** Si hace falta la lectura al guardar la sesión. Una pausa o una lectura reciente no disparan otra. */
export function shouldKickCreatorRead(input: {
  paused: boolean;
  lastAttemptAt: string | null;
  now: number;
  intervalMs: number;
}): boolean {
  if (input.paused) return false;
  if (!input.lastAttemptAt) return true;
  const at = Date.parse(input.lastAttemptAt);
  if (!Number.isFinite(at)) return true;
  return input.now - at >= input.intervalMs;
}

/** Si una lectura se queda colgada, la marca caduca y un kick posterior puede volver a entrar. */
export const FIRST_SYNC_CLAIM_MS = 20 * 60_000;

const firstSyncInFlight = new Map<string, number>();

/** Reclama la primera lectura de una cuenta. Si otra ya está en curso (y no ha caducado), no se lanza una segunda. */
export function claimFirstSync(accountId: string, now = Date.now()): boolean {
  const at = firstSyncInFlight.get(accountId);
  if (at != null && now - at < FIRST_SYNC_CLAIM_MS) return false;
  firstSyncInFlight.set(accountId, now);
  return true;
}

export function releaseFirstSync(accountId: string): void {
  firstSyncInFlight.delete(accountId);
}

export function clearFirstSync(): void {
  firstSyncInFlight.clear();
}
