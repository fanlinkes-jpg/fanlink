import { awaitNativeUserAgent } from "../sessions/native-identity.ts";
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
/** Si la descarga falla y hay regla guardada, no se reintenta antes de esto. */
export const RULES_RETRY_MS = 5 * 60_000;
export const JSON_BODY_TIMEOUT_MS = 5_000;

let cached: { rules: SignRules; at: number } | null = null;
let failedAt: number | null = null;
let inflight: Promise<SignRules> | null = null;

export function clearSignRulesCache(): void {
  cached = null;
  failedAt = null;
  inflight = null;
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
  if (Array.isArray(raw.checksum_constants) && checksumConstants.length !== raw.checksum_constants.length) return null;
  if (checksumConstants.length > 0 && checksumConstants.length !== checksumIndexes.length) return null;
  if (checksumConstants.length > 0) {
    const sum = checksumConstants.reduce((total, item) => total + item, 0);
    if (sum !== raw.checksum_constant) return null;
  }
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
  // Toda petición firmada pasa por aquí: con identidad nativa espera al UA real de Chrome (nunca sale como Mac).
  await awaitNativeUserAgent();
  if (cached && now - cached.at < RULES_TTL_MS) return cached.rules;
  if (cached && failedAt != null && now - failedAt < RULES_RETRY_MS) return cached.rules;
  if (!inflight) {
    inflight = downloadSignRules(fetchImpl, now).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/** Cuánto antes de caducar se vuelve a pedir la regla en segundo plano. */
export const RULES_WARM_MARGIN_MS = 10 * 60_000;

/**
 * Pide la regla de firma en segundo plano antes de que caduque, para que un envío o una lectura
 * no paguen la descarga. Un fallo deja la regla guardada y no hace ruido.
 */
export async function warmSignRules(fetchImpl: typeof fetch, now: number): Promise<boolean> {
  if (cached && now - cached.at < RULES_TTL_MS - RULES_WARM_MARGIN_MS) return false;
  if (cached && failedAt != null && now - failedAt < RULES_RETRY_MS) return false;
  if (!inflight) {
    inflight = downloadSignRules(fetchImpl, now).finally(() => {
      inflight = null;
    });
  }
  try {
    await inflight;
    // Si la descarga falló, downloadSignRules devuelve la regla guardada y `cached.at` no cambia.
    return cached?.at === now;
  } catch {
    return false;
  }
}

export function startSignRulesWarmer(fetchImpl: typeof fetch, options: { everyMs?: number; now?: () => number } = {}): () => void {
  const now = options.now ?? Date.now;
  const tick = () => {
    void warmSignRules(fetchImpl, now()).catch(() => undefined);
  };
  tick();
  const timer = setInterval(tick, options.everyMs ?? 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function downloadSignRules(fetchImpl: typeof fetch, now: number): Promise<SignRules> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RULES_TIMEOUT_MS);
  try {
    const response = await fetchImpl(RULES_URL, { signal: controller.signal });
    if (!response.ok) throw new Error("no hay reglas de firma");
    const rules = parseSignRules(await readJsonBody(response));
    if (!rules) throw new Error("reglas de firma ilegibles");
    failedAt = null;
    cached = { rules, at: now };
    return rules;
  } catch (error) {
    if (cached) {
      failedAt = now;
      return cached.rules;
    }
    throw error instanceof Error ? error : new Error("no hay reglas de firma");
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

/**
 * Firma una ruta. El tiempo va en milisegundos.
 *
 * Checksum = suma de charCode(hash[i]) para i en checksum_indexes, más
 * checksum_constant. No se suman checksum_constants: checksum_constant ya
 * es esa suma (DATAHOARDERS/dynamic-rules 48c8c17, 974 = 974).
 *
 * El cuarto campo es el id real de la cuenta, en GET y en POST, con query
 * o sin ella. La cabecera user-id lleva ese mismo id. Lo decidió la sonda
 * del 2026-11-14 02:55 en 3zk7kbr: users/me y users/notifications/count
 * respondieron 200 con las dos variantes.
 *
 * El 401 intermitente visto en el Mac es de la sesión (rotación de sess),
 * no de la suma.
 */
export function signOnlyfans(rules: SignRules, pathWithQuery: string, userId: string, timeMs: number): { sign: string; time: string } {
  const time = String(timeMs);
  const signedUser = signedUserId(userId);
  const hash = createHash("sha1").update([rules.staticParam, time, pathWithQuery, signedUser].join("\n")).digest("hex");
  const checksum = rules.checksumIndexes.reduce((sum, index) => {
    const code = hash.charCodeAt(index);
    return sum + (Number.isFinite(code) ? code : 0);
  }, rules.checksumConstant);
  const sign = rules.format.replace("{}", hash).replace("{:x}", Math.abs(checksum).toString(16));
  return { sign, time };
}

/** Id real de la cuenta. Igual con query y sin ella. */
export function signedUserId(userId: string): string {
  return userId;
}

export function normalizeHeaderName(name: string): string {
  return name.trim().toLowerCase().replaceAll("_", "-");
}
