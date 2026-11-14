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

/** El cuerpo JSON no hereda el abort del fetch. Al cumplirse el tope se cancela la lectura. */
export async function readJsonBody(
  response: { json(): Promise<unknown>; body?: { cancel(): Promise<void> } | null },
  ms = JSON_BODY_TIMEOUT_MS,
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const job = response.json().then(
    (value) => value,
    (error: unknown) => {
      if (settled) return undefined;
      throw error;
    },
  );
  try {
    return await Promise.race([
      job,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void response.body?.cancel().catch(() => undefined);
          const error = new Error("json");
          error.name = "TimeoutError";
          reject(error);
        }, ms);
      }),
    ]);
  } finally {
    settled = true;
    if (timer) clearTimeout(timer);
  }
}

export function pathHasQuery(pathWithQuery: string): boolean {
  return pathWithQuery.includes("?");
}

export function normalizeHeaderName(name: string): string {
  return name.trim().toLowerCase().replaceAll("_", "-");
}

export function headerRemoved(rules: SignRules, name: string): boolean {
  const needle = normalizeHeaderName(name);
  return rules.removeHeaders.some((item) => normalizeHeaderName(item) === needle);
}

/**
 * Regla A, acordada tras probe:sign en el Mac (cuenta 3zk7kbr): el id real
 * entra en el hash y la cabecera user-id se manda en todas las rutas,
 * también en POST /api2/v2/chats/{id}/messages. remove_headers no quita
 * user-id. El cuerpo del POST no entra en el hash.
 */
export function signedUserId(_rules: SignRules, _pathWithQuery: string, userId: string): string {
  return userId;
}

/** Quita las cabeceras de remove_headers en rutas sin query, menos user-id. */
export function applyRouteHeaderRules(rules: SignRules, pathWithQuery: string, headers: Record<string, string>): Record<string, string> {
  const next = { ...headers };
  if (!pathHasQuery(pathWithQuery)) {
    for (const name of rules.removeHeaders) {
      const key = normalizeHeaderName(name);
      if (key === "user-id") continue;
      delete next[key];
    }
  }
  if (headers["user-id"]) next["user-id"] = headers["user-id"];
  return next;
}

/** Firma una ruta. El tiempo va en milisegundos y el id es el de la cuenta. */
export function signOnlyfans(rules: SignRules, pathWithQuery: string, userId: string, timeMs: number): { sign: string; time: string } {
  const time = String(timeMs);
  const signedUser = signedUserId(rules, pathWithQuery, userId);
  const hash = createHash("sha1").update([rules.staticParam, time, pathWithQuery, signedUser].join("\n")).digest("hex");
  const checksum = rules.checksumIndexes.reduce((sum, index) => sum + hash.charCodeAt(index), rules.checksumConstant);
  const sign = rules.format.replace("{}", hash).replace("{:x}", Math.abs(checksum).toString(16));
  return { sign, time };
}
