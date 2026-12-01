import { logMark } from "../live/log-safe.ts";
import { noteChatterActivity } from "./idle-refresh.ts";

/**
 * Duración de un serverFn. `cuenta=` es una marca corta (8 hex) del id de
 * creadora o de cuenta, no el valor. Sin rutas, sin query y sin cuerpos.
 */
export async function timedServerFn<T>(name: string, accountKey: string | null | undefined, run: () => Promise<T>): Promise<T> {
  if (accountKey?.trim()) noteChatterActivity(accountKey.trim());
  const started = Date.now();
  let failed = false;
  try {
    return await run();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const who = accountKey?.trim() ? logMark(accountKey.trim()) : "-";
    console.info(`[fanlink:serverfn] fn=${name} cuenta=${who} ms=${Date.now() - started}${failed ? " error=si" : ""}`);
  }
}

export function serverFnLogLine(name: string, accountKey: string | null | undefined, ms: number, failed = false): string {
  const who = accountKey?.trim() ? logMark(accountKey.trim()) : "-";
  return `[fanlink:serverfn] fn=${name} cuenta=${who} ms=${ms}${failed ? " error=si" : ""}`;
}
