/**
 * Respuesta recordada unos segundos con una sola ejecución a la vez (single-flight).
 * Varias pestañas que piden lo mismo en el mismo momento comparten una consulta.
 * `epoch` sube cuando se escribe en el chat: lo recordado de antes ya no vale.
 */
export type ShortMemo<T> = {
  get(key: string, load: () => Promise<T>): Promise<T>;
  /** Una escritura hizo viejo lo recordado. */
  invalidate(): void;
  clear(): void;
  readonly size: number;
};

export function createShortMemo<T>(options: { ttlMs: number; now?: () => number; maxEntries?: number }): ShortMemo<T> {
  const now = options.now ?? Date.now;
  const maxEntries = options.maxEntries ?? 50;
  let epoch = 0;
  const entries = new Map<string, { at: number; epoch: number; value: Promise<T> }>();
  return {
    get(key, load) {
      if (options.ttlMs <= 0) return load();
      const at = now();
      const hit = entries.get(key);
      if (hit && hit.epoch === epoch && at - hit.at < options.ttlMs) return hit.value;
      const value = load();
      const entry = { at, epoch, value };
      entries.set(key, entry);
      // Un fallo no se recuerda: el siguiente intento vuelve a cargar.
      value.catch(() => {
        if (entries.get(key) === entry) entries.delete(key);
      });
      if (entries.size > maxEntries) {
        for (const [oldKey, old] of entries) {
          if (old.epoch !== epoch || at - old.at >= options.ttlMs) entries.delete(oldKey);
        }
        while (entries.size > maxEntries) {
          const first = entries.keys().next().value;
          if (first === undefined) break;
          entries.delete(first);
        }
      }
      return value;
    },
    invalidate() {
      epoch += 1;
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}
