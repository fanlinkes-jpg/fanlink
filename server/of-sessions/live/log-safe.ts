import { createHash } from "node:crypto";

/** Marca corta y estable de un identificador para el log: sirve para comparar entre líneas, no para recuperar el valor. */
export function logMark(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
/** Dominio con ruta y sin esquema (onlyfans.com/usuario, cdn2.onlyfans.com/files/…): la ruta puede llevar un username o un token. */
const BARE_DOMAIN_URL = /(?<![\w@.-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|es|app|cloud|me|tv|co|dev|xyz)(?::\d+)?\/\S*/gi;
/** Cabeceras que llevan credenciales: se omite toda la línea (Cookie lleva varios pares: auth_id, sess, fp…). */
const SECRET_HEADER_LINE = /\b(set-cookie|cookie|authorization|proxy-authorization)\b[ \t]*[:=][^\n]*/gi;
const BEARER = /\b(bearer|basic)[ \t]+[A-Za-z0-9._~+/=-]+/gi;
/**
 * Nombre secreto: segmentos (`access_token`, `user_session`, `x-bc`), camelCase (`apiKey`, `sessionId`) y
 * palabras juntas con sufijo corto (`sessionid`, `userid`). Así `keyword:`, `fps:` o `passed:` no se confunden
 * con `key`, `fp` o `pass`.
 * Fuertes (token, password, user-id, uid…): se omite el valor con «=», «:» o «%3D».
 * Débiles (session, sess, key, fp, auth, sign, policy): con «=» o «%3D», o entre comillas (JSON);
 * un débil calificado (`apiKey:`, `session_id:`) también con «:»; no «session: expirada», que es texto.
 */
const PAIR_CANDIDATE = /(?<![A-Za-z0-9])["']?[A-Za-z][A-Za-z0-9_.-]*["']?[ \t]*(?:=|:|%3[DdAa])[ \t]*(?:"[^"]*"|'[^']*'|[^\s,;&)\"'}]+)/gi;
const STRONG_WORDS = new Set(["token", "ticket", "cookie", "authorization", "bearer", "password", "passwd", "pwd", "pass", "secret", "signature", "csrf", "authid", "xbc", "uid", "userid"]);
const WEAK_WORDS = new Set(["sess", "session", "key", "fp", "auth", "sign", "policy"]);
const JOINED_SUFFIXES = new Set(["", "id", "ids", "uid", "uuid"]);
/** Texto libre de un fan en pares text=/note=/caption= o en JSON ("text"|"message"|"body"|…). */
const FAN_TEXT_PAIR = /\b(?:text|note|caption|comment)["']?[ \t]*[=:][ \t]*(?:"[^"]*"|'[^']*'|[^\n;|&]+)/gi;
const FAN_TEXT_JSON = /["'](?:text|message|note|caption|comment|body|content)["'][ \t]*:[ \t]*(?:"[^"]*"|'[^']*')/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const LONG_TOKEN = /[A-Za-z0-9_\-+/=.~]{24,}/g;
/** Valores de fila o de texto que Postgres copia en sus errores: el texto de un fan puede ir ahí. */
const PG_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/(invalid input (?:syntax|value) for (?:type )?[\w ."()]+?: )"[^\n]*"/gi, '$1"<valor>"'],
  [/(malformed (?:array|record) literal: )"[^\n]*"/gi, '$1"<valor>"'],
  [/(value )"[^"]*"( is out of range| too long)/gi, '$1"<valor>"$2'],
  [/(\b(?:at or near|near) )"[^\n]*?"/gi, '$1"<valor>"'],
  [/(Failing row contains )\([^\n]*\)/gi, "$1(<valores>)"],
  [/(Key \([^)]*\)=)\([^\n]*?\)/gi, "$1(<valor>)"],
  [/(DETAIL:\s*)[^\n]*/gi, "$1<detalle omitido>"],
  [/((?:date\/time|timestamp|time|json|jsonb|uuid|bigint|integer|numeric)[\w ]*: )"[^\n]*"/gi, '$1"<valor>"'],
];
/** Segmentos de ruta que son del propio OnlyFans o del CRM; cualquier otro (username, id, nombre) sale como «:x». */
const PATH_WORDS = /^(api2?|v\d+|my|chats?|users?|subscriptions?|subscribers?|subscribes|lists?|vault|media|notifications?|messages?|posts?|payouts?|payments?|login|me|init|settings|statistics|earnings|promotions?|trials?|queue|stats?|live-view|login-view|vault-media|vault-query|info|read|unread|search|online|active|expired|all)$/i;
const PATH_TEXT = /(?<![\w:/.-])\/(?:[A-Za-z0-9_.~%@+-]+\/?)+/g;
/** Rutas de fichero o de carpetas del servidor: no llevan datos de personas y reducirlas a «:x» solo estorba al diagnosticar. */
const FILE_EXT = /\.(?:[cm]?[jt]sx?|json|css|html?|map|log|node|sql|md|env|ya?ml|sh|txt)$/i;
const SERVER_DIR = /^\/(?:workspace|home|usr|app|var|tmp|data|opt|node_modules|proc|etc|srv|dev|run|lib|bin|snap|mnt)(?:\/|$)/;

function pathShape(path: string): string {
  if (FILE_EXT.test(path) || SERVER_DIR.test(path)) return path;
  return path
    .split("/")
    .map((segment) => (segment === "" || PATH_WORDS.test(segment) ? segment : ":x"))
    .join("/");
}

function pairName(match: string): string {
  const name = match.split(/=|:|%3[DdAa]/)[0]!.replace(/["']/g, "").trim();
  return `${name}=[omitido]`;
}

function splitIdent(name: string): string[] {
  return name
    .replace(/['"]/g, "")
    .split(/[_.-]+/)
    .flatMap((seg) => seg.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter(Boolean);
}

function peelJoined(part: string): string[] {
  const lower = part.toLowerCase();
  for (const word of [...STRONG_WORDS, ...WEAK_WORDS]) {
    if (lower === word) return [word];
    if (lower.startsWith(word)) {
      const rest = lower.slice(word.length);
      const camel = part.length > word.length && part[word.length] >= "A" && part[word.length]! <= "Z";
      if (JOINED_SUFFIXES.has(rest) || camel) return rest ? [word, rest] : [word];
    }
  }
  return [part];
}

function secretKind(name: string): "strong" | "weak" | null {
  const cleaned = name.replace(/['"]/g, "").replace(/[_.-]+$/g, "");
  const parts = splitIdent(cleaned).flatMap(peelJoined);
  const lower = parts.map((part) => part.toLowerCase());
  if (lower.includes("uid") || (lower.includes("user") && lower.includes("id")) || (lower.includes("auth") && lower.includes("id")) || (lower.includes("x") && lower.includes("bc"))) {
    return "strong";
  }
  if (lower.some((part) => STRONG_WORDS.has(part))) return "strong";
  if (lower.some((part) => WEAK_WORDS.has(part))) return "weak";
  return null;
}

function isQualifiedName(name: string): boolean {
  const cleaned = name.replace(/['"]/g, "").replace(/[_.-]+$/g, "");
  return splitIdent(cleaned).flatMap(peelJoined).length > 1 || /[_.-]/.test(cleaned) || /[a-z][A-Z]/.test(cleaned);
}

function redactSecretPair(match: string): string {
  const name = match.split(/=|:|%3[DdAa]/)[0]!.replace(/["']/g, "").trim();
  const kind = secretKind(name);
  if (kind === "strong") return pairName(match);
  if (kind !== "weak") return match;
  const joined = match.match(/=|%3[Dd]/i);
  const quoted = /^["']/.test(match.trimStart()) || /^["']/.test(name) || match.includes('":') || match.includes("':");
  // Débil con «=» / %3D, JSON entre comillas, o nombre calificado (apiKey:, session_id:). No «session: expirada».
  if (joined || quoted || (match.includes(":") && isQualifiedName(name))) return pairName(match);
  return match;
}

/**
 * Texto libre para el log (mensajes de error): sin URLs (con o sin esquema), sin cabeceras con credenciales, sin pares
 * nombre=valor secretos (corto o largo, en texto, JSON con comillas o %3D, camelCase o palabras juntas), sin Bearer/Basic,
 * sin emails, sin valores copiados por Postgres, sin texto libre de un fan (text=/note= o JSON), con las rutas de la API
 * reducidas a sus palabras conocidas (username e ids salen como «:x»), las rutas de fichero intactas y sin cadenas
 * largas tipo token.
 */
export function logSafeText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PG_VALUE_PATTERNS) out = out.replace(pattern, replacement);
  return out
    .replace(URL_TEXT, (url) => (/^file:\/\//i.test(url) ? url : "<url>"))
    .replace(BARE_DOMAIN_URL, "<url>")
    .replace(SECRET_HEADER_LINE, "$1: [omitido]")
    .replace(BEARER, "$1 [omitido]")
    .replace(PAIR_CANDIDATE, redactSecretPair)
    .replace(FAN_TEXT_JSON, pairName)
    .replace(FAN_TEXT_PAIR, pairName)
    .replace(EMAIL, "<email>")
    .replace(PATH_TEXT, pathShape)
    .replace(LONG_TOKEN, (token) => (FILE_EXT.test(token) || SERVER_DIR.test(token) ? token : "<id>"));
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
    // Ids numéricos o largos → «:id»; las palabras conocidas de OnlyFans se conservan; un username u otro nombre → «:x».
    const path = url.pathname
      .split("/")
      .map((segment) => (segment === "" || PATH_WORDS.test(segment) ? segment : /^\d+$/.test(segment) || segment.length > 24 ? ":id" : ":x"))
      .join("/");
    return `${url.host}${path}`.slice(0, 80);
  } catch {
    return raw === "about:blank" ? "about:blank" : "url-mala";
  }
}
