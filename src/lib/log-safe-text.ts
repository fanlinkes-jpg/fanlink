/**
 * Redacción de secretos para el log, compartida entre servidor y cliente.
 * Sin node:crypto ni APIs de Node: el registro de errores de la pantalla también lo usa.
 */
const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
/** Dominio con ruta y sin esquema (onlyfans.com/usuario, cdn2.onlyfans.com/files/…): la ruta puede llevar un username o un token. */
const BARE_DOMAIN_URL = /(?<![\w@.-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|es|app|cloud|me|tv|co|dev|xyz)(?::\d+)?\/\S*/gi;
/** Cabeceras que llevan credenciales: se omite toda la línea (Cookie lleva varios pares: auth_id, sess, fp…). */
const SECRET_HEADER_LINE = /\b(set-cookie|cookie|authorization|proxy-authorization)\b[ \t]*[:=][^\n]*/gi;
const BEARER = /\b(bearer|basic)[ \t]+[A-Za-z0-9._~+/=-]+/gi;
/**
 * Nombre secreto: segmentos (`access_token`, `user_session`, `x-bc`), camelCase (`apiKey`, `sessionId`),
 * palabras juntas al principio o al final (`sessionid`, `apikey`, `csrftoken`) y cookies clásicas
 * (`JSESSIONID`, `PHPSESSID`, `sid`, `connect.sid`).
 * Fuertes (token, password, user-id, uid…): se omite el valor con «=», «:» o «%3D».
 * Débiles (session, sess, key, fp, auth, sign, policy, sid): con «=» o «%3D», o entre comillas (JSON);
 * un débil calificado (`apiKey:`, `session_id:`) también con «:»; no «session: expirada», que es texto.
 */
const PAIR_CANDIDATE = /(?<![A-Za-z0-9])["']?[A-Za-z][A-Za-z0-9_.-]*["']?[ \t]*(?:=|:|%3[DdAa])[ \t]*(?:"[^"]*"|'[^']*'|[^\s,;&)\"'}]+)/gi;
const STRONG_WORDS = new Set(["token", "ticket", "cookie", "authorization", "bearer", "password", "passwd", "pwd", "pass", "secret", "signature", "csrf", "authid", "xbc", "uid", "userid"]);
const WEAK_WORDS = new Set(["sess", "session", "key", "fp", "auth", "sign", "policy", "sid"]);
const JOINED_SUFFIXES = new Set(["", "id", "ids", "uid", "uuid"]);
/** Prefijos técnicos al pegar un débil al final (`api`+`key`, `php`+`sess`+`id`). No «monkey» ni «design». */
const TECH_PREFIXES = new Set(["api", "csrf", "php", "js", "j", "x", "auth", "user", "jwt", "access", "http", "sso", "oauth", "wp", "asp", "app", "client", "server", "my", "web", "session", "connect", "id"]);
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

function secretWords(): string[] {
  return [...STRONG_WORDS, ...WEAK_WORDS].sort((a, b) => b.length - a.length);
}

function peelJoined(part: string): string[] {
  const lower = part.toLowerCase();
  for (const word of secretWords()) {
    if (lower === word) return [word];
    if (lower.startsWith(word)) {
      const rest = lower.slice(word.length);
      const camel = part.length > word.length && part[word.length]! >= "A" && part[word.length]! <= "Z";
      if (JOINED_SUFFIXES.has(rest) || camel) return rest ? [word, rest] : [word];
    }
    const idx = lower.indexOf(word);
    if (idx < 0) continue;
    const prefix = lower.slice(0, idx);
    const suffix = lower.slice(idx + word.length);
    const prefixCamel = part.length > prefix.length && part[prefix.length]! >= "A" && part[prefix.length]! <= "Z";
    const suffixOk = JOINED_SUFFIXES.has(suffix);
    const prefixOk = TECH_PREFIXES.has(prefix) || prefixCamel;
    const strong = STRONG_WORDS.has(word);
    // Palabra al final (`apikey`, `csrftoken`) o en medio con sufijo corto (`jsessionid`, `phpsessid`).
    if (suffix === "" && (strong || prefixOk)) return [prefix, word];
    if (idx > 0 && suffixOk && (strong || prefixOk || prefix.length <= 3)) return suffix ? [prefix, word, suffix] : [prefix, word];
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

/** %XX (también el de una doble codificación) y las comillas escapadas de un JSON dentro de un string. */
export function decodeLogEncodings(text: string): string {
  let out = text;
  for (let i = 0; i < 3; i += 1) {
    const next = out.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    if (next === out) break;
    out = next;
  }
  return out.replace(/\\(["\\])/g, "$1");
}

function redactNameValueJson(text: string): string {
  const redact = (_all: string, pre: string, name: string, mid: string, _value: string, end: string) =>
    secretKind(name) ? `${pre}${name}${mid}[omitido]${end}` : _all;
  const redactRev = (_all: string, pre: string, _value: string, mid: string, name: string, end: string) =>
    secretKind(name) ? `${pre}[omitido]${mid}${name}${end}` : _all;
  return text
    .replace(/(["']name["']\s*:\s*["'])([^"']+)(["']\s*,\s*["']value["']\s*:\s*["'])([^"']*)(["'])/gi, redact)
    .replace(/(["']value["']\s*:\s*["'])([^"']*)(["']\s*,\s*["']name["']\s*:\s*["'])([^"']+)(["'])/gi, redactRev);
}

/**
 * Texto libre para el log (mensajes de error): sin URLs (con o sin esquema), sin cabeceras con credenciales, sin pares
 * nombre=valor secretos (corto o largo, en texto, JSON con comillas o %3D, camelCase o palabras juntas, también al final
 * del nombre y tras decodificar %XX), sin Bearer/Basic, sin emails, sin valores copiados por Postgres, sin texto libre
 * de un fan (text=/note= o JSON), con las rutas de la API reducidas a sus palabras conocidas (username e ids salen como
 * «:x»), las rutas de fichero intactas y sin cadenas largas tipo token.
 */
export function logSafeText(text: string): string {
  let out = decodeLogEncodings(text);
  for (const [pattern, replacement] of PG_VALUE_PATTERNS) out = out.replace(pattern, replacement);
  out = out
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
  return redactNameValueJson(out);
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
