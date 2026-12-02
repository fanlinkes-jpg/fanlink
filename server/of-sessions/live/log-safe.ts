import { createHash } from "node:crypto";

/** Marca corta y estable de un identificador para el log: sirve para comparar entre líneas, no para recuperar el valor. */
export function logMark(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const SECRET_PAIR = /\b(token|ticket|cookie|sess|session|authorization|bearer|password|secret|signature|policy|key)\b\s*[=:]\s*\S+/gi;
const LONG_TOKEN = /[A-Za-z0-9_\-+/=.~]{24,}/g;

/** Texto libre para el log (mensajes de error): sin URLs, sin pares clave=valor secretos y sin cadenas largas tipo token. */
export function logSafeText(text: string): string {
  return text.replace(URL_TEXT, "<url>").replace(SECRET_PAIR, "$1=[omitido]").replace(LONG_TOKEN, "<id>");
}

/** Mensaje de un error para el log: sin URLs, sin pares secretos y sin cadenas largas, y cortado a `max`. */
export function errorLogText(error: unknown, max = 80, fallback = "error"): string {
  return error instanceof Error ? logSafeText(error.message).slice(0, max) : fallback;
}

/** Una URL para el log: solo host y ruta, sin query ni fragmento, y con los segmentos numéricos o largos como «:id». */
export function urlLogShape(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol === "about:") return url.pathname === "blank" ? "about:blank" : "about:otra";
    const path = url.pathname
      .split("/")
      .map((segment) => (/^\d+$/.test(segment) || segment.length > 24 ? ":id" : segment))
      .join("/");
    return `${url.host}${path}`.slice(0, 80);
  } catch {
    return raw === "about:blank" ? "about:blank" : "url-mala";
  }
}
