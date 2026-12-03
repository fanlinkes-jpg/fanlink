/**
 * Los errores de red, de reinicio del servidor o de librería nunca se enseñan tal cual.
 * Con el servidor reiniciando, el proxy contesta 502/503 sin Content-Type y el cliente de
 * TanStack Start (serverFnFetcher.getResponse) lanza `Error("Invariant failed")` sin más texto.
 */
export const SERVER_RESTART_MESSAGE = "El servidor se está reiniciando. Se reconecta solo en unos segundos.";

export const MAX_ERROR_RETRIES = 5;
export const ERROR_RETRY_BASE_MS = 3_000;
export const ERROR_RETRY_CAP_MS = 30_000;
export const WORKSPACE_POLL_BASE_MS = 4_000;
export const WORKSPACE_POLL_CAP_MS = 30_000;

/** Espera creciente: base, 2×, 3×… hasta el tope. `attempt` empieza en 0. */
export function retryDelayMs(attempt: number, baseMs: number, capMs: number): number {
  const n = Math.max(0, Math.floor(attempt));
  if (baseMs <= 0) return 0;
  return Math.min(capMs, baseMs * (n + 1));
}

export function workspacePollMs(failures: number): number {
  return retryDelayMs(Math.max(0, failures), WORKSPACE_POLL_BASE_MS, WORKSPACE_POLL_CAP_MS);
}

/**
 * Solo fallos de red o de reinicio del proceso, no un «502» suelto en un mensaje
 * de negocio ni un «content-type» de una subida.
 */
const TRANSIENT = [
  /^invariant failed/i,
  /failed to fetch/i,
  /load failed/i,
  /fetch failed/i,
  /networkerror/i,
  /network request failed/i,
  /network connection was lost/i,
  /bad gateway/i,
  /service unavailable/i,
  /gateway time-?out/i,
  /^(?:error[:\s]*)?50[234](?:\s|$)/i,
  /\b50[234]\s+(?:bad gateway|service unavailable|gateway time-?out|error)\b/i,
  /\bstatus(?:\s*code)?\s*[:=]?\s*50[234]\b/i,
  /<html|<!doctype/i,
  /unexpected token ['"<]|unexpected end of json|is not valid json/i,
  /expected content-type header/i,
  /econnrefused|econnreset|socket hang up/i,
];

const TECHNICAL = [/undefined|is not a function|cannot read|cannot access|not defined|\bnull\b/i, /^(type|range|reference|syntax)error/i, /\bat\s+\S+\s+\(/];

const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const SECRET_PAIR = /\b(token|ticket|cookie|sess|session|authorization|bearer|password|secret|signature|policy|key)\b\s*[=:]\s*\S+/gi;
const LONG_TOKEN = /[A-Za-z0-9_\-+/=.~]{24,}/g;

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "";
}

/** Un fallo que se arregla solo al volver el servidor. */
export function isTransientError(error: unknown): boolean {
  const text = errorText(error);
  return TRANSIENT.some((pattern) => pattern.test(text));
}

/** Texto para el chatter: en español y sin jerga. `fallback` ya debe estar en español. */
export function friendlyError(error: unknown, fallback: string): string {
  if (isTransientError(error)) return SERVER_RESTART_MESSAGE;
  const text = errorText(error).trim();
  if (!text || error instanceof TypeError || TECHNICAL.some((pattern) => pattern.test(text))) return fallback;
  return text;
}

/** El error real, sin URLs ni secretos, para el registro de la pantalla de error. */
export function logSafeError(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  const text = errorText(error) || "sin mensaje";
  const safe = text.replace(URL_TEXT, "<url>").replace(SECRET_PAIR, "$1=[omitido]").replace(LONG_TOKEN, "<id>");
  return `${name}: ${safe}`.slice(0, 300);
}

const ERROR_RETRY_STORAGE_KEY = "fanlink:error-retries";

/** Vive fuera del componente: un reset() que lo desmonta no puede volver el recuento a 0. */
let errorRetries = 0;

function readStoredRetries(): number | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(ERROR_RETRY_STORAGE_KEY);
    if (raw == null) return null;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  } catch {
    return null;
  }
}

function writeStoredRetries(n: number): void {
  try {
    if (typeof globalThis.sessionStorage === "undefined") return;
    if (n <= 0) globalThis.sessionStorage.removeItem(ERROR_RETRY_STORAGE_KEY);
    else globalThis.sessionStorage.setItem(ERROR_RETRY_STORAGE_KEY, String(n));
  } catch {
    /* SSR o almacenamiento bloqueado */
  }
}

export function errorRetryCount(): number {
  const stored = readStoredRetries();
  if (stored != null && stored > errorRetries) errorRetries = stored;
  return errorRetries;
}

export function canAutoRetryError(): boolean {
  return errorRetryCount() < MAX_ERROR_RETRIES;
}

/** Reserva un reintento automático. False si ya se llegó al tope. */
export function consumeErrorRetry(): boolean {
  if (!canAutoRetryError()) return false;
  errorRetries += 1;
  writeStoredRetries(errorRetries);
  return true;
}

/** La app cargó bien: el tope vuelve a empezar. */
export function clearErrorRetries(): void {
  errorRetries = 0;
  writeStoredRetries(0);
}
