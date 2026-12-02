import { createHash } from "node:crypto";

/** Marca corta y estable de un identificador para el log: sirve para comparar entre líneas, no para recuperar el valor. */
export function logMark(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
/** Cabeceras que llevan credenciales: se omite toda la línea (Cookie lleva varios pares: auth_id, sess, fp…). */
const SECRET_HEADER_LINE = /\b(set-cookie|cookie|authorization|proxy-authorization)\b[ \t]*[:=][^\n]*/gi;
const BEARER = /\b(bearer|basic)[ \t]+[A-Za-z0-9._~+/=-]+/gi;
/** Nombre secreto con o sin prefijo y sufijo (access_token, x-bc, auth_id, user_session…): se omite el valor, por corto que sea. */
const SECRET_PAIR = /[A-Za-z0-9_.-]*(?:token|ticket|cookie|sess|session|authorization|bearer|password|passwd|pwd|secret|signature|policy|key|auth[_-]?id|x[_-]?bc|xbc|csrf|sign|fp)[A-Za-z0-9_.-]*[ \t]*[=:][ \t]*(?:"[^"]*"|'[^']*'|[^\s,;&)]+)/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const LONG_TOKEN = /[A-Za-z0-9_\-+/=.~]{24,}/g;
/** Segmentos de ruta que son del propio OnlyFans o del CRM; cualquier otro (username, id, nombre) sale como «:x». */
const PATH_WORDS = /^(api2?|v\d+|my|chats?|users?|subscriptions?|subscribers?|subscribes|lists?|vault|media|notifications?|messages?|posts?|payouts?|payments?|login|me|init|settings|statistics|earnings|promotions?|trials?|queue|stats?|live-view|login-view|vault-media|vault-query|info|read|unread|search|online|active|expired|all)$/i;
const PATH_TEXT = /(?<![\w:/.-])\/(?:[A-Za-z0-9_.~%@+-]+\/?)+/g;

function pathShape(path: string): string {
  return path
    .split("/")
    .map((segment) => (segment === "" || PATH_WORDS.test(segment) ? segment : ":x"))
    .join("/");
}

/**
 * Texto libre para el log (mensajes de error): sin URLs, sin cabeceras con credenciales, sin pares nombre=valor secretos
 * (aunque el valor sea corto), sin Bearer/Basic, sin emails, con las rutas reducidas a sus palabras conocidas
 * (username e ids salen como «:x») y sin cadenas largas tipo token.
 */
export function logSafeText(text: string): string {
  return text
    .replace(URL_TEXT, "<url>")
    .replace(SECRET_HEADER_LINE, "$1: [omitido]")
    .replace(BEARER, "$1 [omitido]")
    .replace(SECRET_PAIR, (match) => `${match.split(/[=:]/)[0]!.trim()}=[omitido]`)
    .replace(EMAIL, "<email>")
    .replace(PATH_TEXT, pathShape)
    .replace(LONG_TOKEN, "<id>");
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
