/**
 * Diagnóstico de la bóveda en el servidor. Solo nombres de error, códigos,
 * estados y hosts: nunca URLs firmadas, cookies ni cabeceras.
 */
const seen = new Map<string, number>();
const REPEAT_MS = 5 * 60_000;

/** Misma línea como mucho una vez cada 5 min. */
export function vaultDiag(line: string, now = Date.now(), log: (line: string) => void = console.info): void {
  const last = seen.get(line);
  if (last != null && now - last < REPEAT_MS) return;
  seen.set(line, now);
  if (seen.size > 500) seen.clear();
  log(`[fanlink:vault] ${line}`);
}

export function clearVaultDiag(): void {
  seen.clear();
}

/** `TypeError:ECONNRESET`, `AbortError`, `Error:EACCES`… sin el mensaje (puede llevar la URL). */
export function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return "desconocido";
  const cause = (error as { cause?: unknown }).cause;
  const code = (error as { code?: unknown }).code ?? (cause && typeof cause === "object" ? (cause as { code?: unknown }).code : undefined);
  const name = error.name || "Error";
  return typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? `${name}:${code}` : name;
}

export function hostOf(raw: string): string {
  try {
    return new URL(raw).host || "sin-host";
  } catch {
    return "url-mala";
  }
}

/** Por qué una cuenta no sirve para la bóveda, o null si sirve. */
export function vaultAccountProblem(account: { status: string; hasStorageState: boolean; sessionRejected?: boolean } | undefined): string | null {
  if (!account) return "sin-cuenta";
  if (!account.hasStorageState) return "sin-sesion-guardada";
  if (account.status !== "active") return `estado=${account.status}${account.sessionRejected ? " session_rejected=si" : ""}`;
  return null;
}
