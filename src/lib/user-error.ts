/**
 * Los errores de red, de reinicio del servidor o de librería nunca se enseñan tal cual.
 * Con el servidor reiniciando, el proxy contesta 502/503 sin Content-Type y el cliente de
 * TanStack Start (serverFnFetcher.getResponse) lanza `Error("Invariant failed")` sin más texto.
 */
export const SERVER_RESTART_MESSAGE = "El servidor se está reiniciando. Se reconecta solo en unos segundos.";

const TRANSIENT = [
  /invariant/i,
  /failed to fetch/i,
  /load failed/i,
  /fetch failed/i,
  /networkerror/i,
  /network request failed/i,
  /network connection was lost/i,
  /bad gateway/i,
  /service unavailable/i,
  /gateway time-?out/i,
  /\b50[234]\b/,
  /<html|<!doctype/i,
  /unexpected token|unexpected end of json|is not valid json/i,
  /content-type/i,
  /econnrefused|econnreset|socket hang up/i,
];

const TECHNICAL = [/undefined|is not a function|cannot read|cannot access|not defined|\bnull\b/i, /^(type|range|reference|syntax)error/i, /\bat\s+\S+\s+\(/];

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
