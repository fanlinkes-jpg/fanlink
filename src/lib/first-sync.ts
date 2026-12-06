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


const firstSyncInFlight = new Set<string>();

/** Reclama la primera lectura de una cuenta. Si otra ya está en curso, no se lanza una segunda. */
export function claimFirstSync(accountId: string): boolean {
  if (firstSyncInFlight.has(accountId)) return false;
  firstSyncInFlight.add(accountId);
  return true;
}

export function releaseFirstSync(accountId: string): void {
  firstSyncInFlight.delete(accountId);
}

export function clearFirstSync(): void {
  firstSyncInFlight.clear();
}
