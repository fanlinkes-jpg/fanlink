const tails = new Map<string, Promise<void>>();

/** Una petición firmada a la vez por cuenta: lista, notificaciones y el envío a fans en línea. */
export function withAccountApi<T>(accountId: string, run: () => Promise<T>): Promise<T> {
  const previous = tails.get(accountId) ?? Promise.resolve();
  const next = previous.then(run, run);
  tails.set(accountId, next.then(() => undefined, () => undefined));
  return next;
}

export function clearAccountApiLock(): void {
  tails.clear();
}
