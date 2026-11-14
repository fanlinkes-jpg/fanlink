import { createHash } from "node:crypto";

export type SignRules = {
  staticParam: string;
  format: string;
  checksumIndexes: number[];
  checksumConstants: number[];
  checksumConstant: number;
  appToken: string;
  removeHeaders: string[];
};

const RULES_URL = "https://raw.githubusercontent.com/DATAHOARDERS/dynamic-rules/main/onlyfans.json";
const RULES_TTL_MS = 30 * 60_000;
export const RULES_TIMEOUT_MS = 5_000;
export const JSON_BODY_TIMEOUT_MS = 5_000;

let cached: { rules: SignRules; at: number } | null = null;

export function clearSignRulesCache(): void {
  cached = null;
}

export function parseSignRules(value: unknown): SignRules | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.static_param !== "string" || typeof raw.format !== "string" || typeof raw.app_token !== "string") return null;
  if (!Array.isArray(raw.checksum_indexes) || typeof raw.checksum_constant !== "number") return null;
  const checksumIndexes = raw.checksum_indexes.filter((item): item is number => Number.isInteger(item));
  if (checksumIndexes.length !== raw.checksum_indexes.length) return null;
  const checksumConstants = Array.isArray(raw.checksum_constants)
    ? raw.checksum_constants.filter((item): item is number => Number.isInteger(item))
    : [];
  if (checksumConstants.length > 0 && checksumConstants.length !== checksumIndexes.length) return null;
  const removeHeaders = Array.isArray(raw.remove_headers)
    ? raw.remove_headers.filter((item): item is string => typeof item === "string")
    : [];
  return {
    staticParam: raw.static_param,
    format: raw.format,
    checksumIndexes,
    checksumConstants,
    checksumConstant: raw.checksum_constant,
    appToken: raw.app_token,
    removeHeaders,
  };
}

export async function loadSignRules(fetchImpl: typeof fetch, now: number): Promise<SignRules> {
  if (cached && now - cached.at < RULES_TTL_MS) return cached.rules;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RULES_TIMEOUT_MS);
  try {
    const response = await fetchImpl(RULES_URL, { signal: controller.signal });
    if (!response.ok) throw new Error("no hay reglas de firma");
    const rules = parseSignRules(await readJsonBody(response));
    if (!rules) throw new Error("reglas de firma ilegibles");
    cached = { rules, at: now };
    return rules;
  } finally {
    clearTimeout(timer);
  }
}

/** El cuerpo JSON no hereda el abort del fetch. Este tope sí mantiene el proceso vivo. */
export async function readJsonBody(response: { json(): Promise<unknown> }, ms = JSON_BODY_TIMEOUT_MS): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      response.json(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = new Error("json");
          error.name = "TimeoutError";
          reject(error);
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Firma una ruta. El tiempo va en milisegundos y el id es el de la cuenta. */
export function signOnlyfans(rules: SignRules, pathWithQuery: string, userId: string, timeMs: number): { sign: string; time: string } {
  const time = String(timeMs);
  const hash = createHash("sha1").update([rules.staticParam, time, pathWithQuery, userId].join("\n")).digest("hex");
  const checksum = rules.checksumIndexes.reduce((sum, index) => sum + hash.charCodeAt(index), rules.checksumConstant);
  const sign = rules.format.replace("{}", hash).replace("{:x}", Math.abs(checksum).toString(16));
  return { sign, time };
}
