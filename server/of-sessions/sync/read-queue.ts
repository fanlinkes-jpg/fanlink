/**
 * La primera lectura tras Reconectar no falla por coincidir con la de otra
 * cuenta: espera su turno (hay un solo lector) y reintenta si aun así le
 * tocó «sincronización en curso».
 */
export async function readWhenFree<T extends { alreadyRunning?: boolean }>(
  busy: () => boolean,
  read: () => Promise<T>,
  options: { stepMs?: number; maxWaitMs?: number; attempts?: number; sleep?: (ms: number) => Promise<void>; onWait?: (waitedMs: number) => void } = {},
): Promise<T> {
  const step = options.stepMs ?? 2_000;
  const maxWait = options.maxWaitMs ?? 180_000;
  const attempts = options.attempts ?? 3;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let result: T | null = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let waited = 0;
    while (busy() && waited < maxWait) {
      await sleep(step);
      waited += step;
    }
    if (waited > 0) options.onWait?.(waited);
    result = await read();
    if (!result.alreadyRunning) return result;
  }
  return result as T;
}

/** Espera a que terminen las lecturas o envíos en curso de una cuenta. No lanza otra petición. */
export async function waitUntilAccountIdle(
  busy: () => boolean,
  options: { stepMs?: number; maxWaitMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const step = options.stepMs ?? 2_000;
  const maxWait = options.maxWaitMs ?? 180_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let waited = 0;
  while (busy() && waited < maxWait) {
    await sleep(step);
    waited += step;
  }
  if (busy()) throw new Error("La cuenta sigue ocupada. Inténtalo de nuevo en un momento.");
}
