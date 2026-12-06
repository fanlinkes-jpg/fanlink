import { logMark } from "../live/log-safe.ts";

/**
 * Tiempos por tramos de una llamada (refreshOpenThread, readVisibleFanSpend…).
 * Solo guarda nombres de tramo y milisegundos: nada de ids, rutas, textos ni cuerpos.
 * La línea del log lleva `cuenta=` como marca corta (8 hex), igual que `[fanlink:serverfn]`.
 */
export type PhaseTimer = {
  /** Suma `ms` al tramo. */
  add: (name: string, ms: number) => void;
  /** Mide `run` y lo suma al tramo (también si falla). */
  wrap: <T>(name: string, run: () => Promise<T>) => Promise<T>;
  /** Cuenta un hecho (páginas pedidas, peticiones cedidas…). */
  count: (name: string, by?: number) => void;
  /** Texto `a=1 b=2`, en el orden en que apareció cada tramo. */
  line: (fn: string, accountKey: string | null | undefined, extra?: Record<string, string | number>) => string;
  snapshot: () => { ms: Record<string, number>; counts: Record<string, number>; total: number };
};

export function createPhaseTimer(now: () => number = Date.now): PhaseTimer {
  const started = now();
  const ms = new Map<string, number>();
  const counts = new Map<string, number>();
  const add = (name: string, value: number) => {
    ms.set(name, (ms.get(name) ?? 0) + Math.max(0, Math.round(value)));
  };
  return {
    add,
    async wrap(name, run) {
      const at = now();
      try {
        return await run();
      } finally {
        add(name, now() - at);
      }
    },
    count(name, by = 1) {
      counts.set(name, (counts.get(name) ?? 0) + by);
    },
    snapshot() {
      return { ms: Object.fromEntries(ms), counts: Object.fromEntries(counts), total: now() - started };
    },
    line(fn, accountKey, extra = {}) {
      const who = accountKey?.trim() ? logMark(accountKey.trim()) : "-";
      const parts = [`fn=${fn}`, `cuenta=${who}`, `total=${now() - started}`];
      for (const [name, value] of ms) parts.push(`${name}_ms=${value}`);
      for (const [name, value] of counts) parts.push(`${name}=${value}`);
      for (const [name, value] of Object.entries(extra)) parts.push(`${name}=${String(value).replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 24)}`);
      return `[fanlink:fases] ${parts.join(" ")}`;
    },
  };
}
