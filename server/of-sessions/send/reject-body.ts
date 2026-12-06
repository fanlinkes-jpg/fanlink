/**
 * Lista blanca para un rechazo de OnlyFans. Al log solo van el status,
 * error.code y error.message saneado. Un cuerpo que no sea JSON no va
 * ni al log ni al chatter.
 */
import { friendlyOfReason } from "../../../src/lib/of-reject-reason.ts";

const MAX = 150;

/** Palabra por palabra: se queda solo lo que parece lenguaje; todo lo demás sale como «…». */
export function safeText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const words = raw
    .normalize("NFKC")
    .replace(/https?:\/\/\S+/gi, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      if (/[@=%:/\\]/.test(word)) return "…";
      const digits = word.replace(/\D/g, "");
      if (digits.length >= 5) return "…";
      const core = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (!core) return "";
      if (core.length >= 8 && /\d/.test(core) && /\p{L}/u.test(core)) return "…";
      if (core.length >= 20) return "…";
      return word.replace(/[^\p{L}\p{N}.,;!?¿¡()'"$€-]/gu, "");
    })
    .filter(Boolean);
  return words.join(" ").replace(/(…\s*){2,}/g, "… ").trim().slice(0, MAX);
}

function pick(raw: string | null | undefined): { code: string; message: string } | null {
  if (!raw) return null;
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    const error = json?.error;
    const obj = error && typeof error === "object" ? (error as Record<string, unknown>) : null;
    const message = obj ? obj.message : typeof error === "string" ? error : json?.message;
    const code = obj?.code;
    return {
      code: numericRejectCode(code),
      message: safeText(message),
    };
  } catch {
    return null;
  }
}

/** Línea de log: status, code y message saneados. Nunca el cuerpo. */
export function rejectLogLine(status: number, raw: string | null | undefined): string {
  const got = pick(raw);
  return `status=${status} code=${got?.code || "-"} mensaje=${got?.message || "-"}`;
}

/** Motivo para el chatter: solo error.message saneado. */
export function rejectReason(raw: string | null | undefined): string | null {
  const got = pick(raw);
  return got?.message ? friendlyOfReason(`OnlyFans dice: ${got.message}`) : null;
}

function numericRejectCode(code: unknown): string {
  if (typeof code === "number" && Number.isFinite(code)) return String(Math.trunc(code)).slice(0, 20);
  if (typeof code === "string" && /^\d{1,20}$/.test(code.trim())) return code.trim();
  return "";
}
