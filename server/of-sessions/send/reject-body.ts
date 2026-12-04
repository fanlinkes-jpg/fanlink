/**
 * Cuerpo de un rechazo de OnlyFans (status >= 400) para el log y el motivo.
 * Nunca lleva cookies, tokens, firmas ni datos de sesión: se quitan antes de recortar.
 */
const SECRET_KEYS = /^(cookie|set-cookie|sess|auth[_-]?id|authorization|token|access[_-]?token|refresh[_-]?token|csrf|x-bc|x-hash|sign|signature|app-token|user-agent|bcTokenSha|session|st|fp)$/i;
const SECRET_TEXT: Array<[RegExp, string]> = [
  [/\b(sess|auth_id|auth_hash|auth_uid_\w*|fp|st|csrf|x-bc|x-hash|sign|app-token|authorization|cookie|token)\s*[=:]\s*("[^"]*"|[^\s;,&"}]+)/gi, "$1=[oculto]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [oculto]"],
  [/\b[0-9a-f]{32,}\b/gi, "[oculto]"],
  [/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[oculto]"],
];
export const REJECT_BODY_MAX = 1000;

export function redactRejectBody(raw: string | null | undefined): string {
  if (!raw) return "";
  let text = raw;
  try {
    text = JSON.stringify(scrub(JSON.parse(raw)));
  } catch {
    // No es JSON: se limpia como texto.
  }
  for (const [pattern, replacement] of SECRET_TEXT) text = text.replace(pattern, replacement);
  text = text.replace(/\s+/g, " ").trim();
  return text.length > REJECT_BODY_MAX ? `${text.slice(0, REJECT_BODY_MAX)}…` : text;
}

/** Solo el mensaje de error de OnlyFans, corto, para que el chatter vea por qué no salió. */
export function rejectReason(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let message: unknown = null;
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    const error = json?.error;
    message = error && typeof error === "object" ? (error as Record<string, unknown>).message : typeof error === "string" ? error : json?.message;
  } catch {
    return null;
  }
  if (typeof message !== "string") return null;
  const clean = redactRejectBody(JSON.stringify(message)).replace(/^"|"$/g, "").replace(/https?:\/\/\S+/g, "").trim();
  if (!clean) return null;
  return `OnlyFans dice: ${clean.slice(0, 150)}`;
}

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEYS.test(key) ? "[oculto]" : scrub(inner);
  }
  return out;
}
