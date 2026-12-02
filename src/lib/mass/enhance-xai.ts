/**
 * Llamada a xAI para «Mejorar con IA»: POST https://api.x.ai/v1/responses (Responses API, documentada en docs.x.ai).
 * No lee el entorno ni la base de datos: la clave, el modelo y `fetch` llegan por parámetro, así se prueba con una API simulada.
 * La clave nunca se escribe en un log ni se devuelve al navegador. Sin probar contra la API real de Grok.
 */
import {
  buildXaiBody,
  ENHANCE_PER_MINUTE,
  normalizeEnhanceRequest,
  parseXaiVariants,
  type EnhanceResult,
  type RateLimiter,
} from "./enhance.ts";

export const XAI_RESPONSES_URL = "https://api.x.ai/v1/responses";
export const XAI_DEFAULT_MODEL = "grok-4.3";
export const XAI_TIMEOUT_MS = 25_000;

export type XaiFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export type EnhanceDeps = {
  /** XAI_API_KEY del servidor. Vacía o ausente: no hay IA. */
  apiKey: string | undefined;
  /** FANLINK_XAI_MODEL. Vacío: grok-4.3. */
  model?: string | undefined;
  /** Quien pide (id interno del usuario del CRM). Solo sirve para el límite. */
  userKey: string;
  limiter: RateLimiter;
  fetchImpl?: XaiFetch;
  timeoutMs?: number;
  /** Para el log: nunca lleva textos ni la clave. */
  log?: (entry: Record<string, unknown>) => void;
};

export function xaiModel(raw: string | undefined): string {
  const model = raw?.trim();
  return model && /^[A-Za-z0-9._-]{1,64}$/.test(model) ? model : XAI_DEFAULT_MODEL;
}

const fail = (code: Extract<EnhanceResult, { ok: false }>["code"], message: string, retryAfterSec?: number): EnhanceResult => ({ ok: false, code, message, ...(retryAfterSec ? { retryAfterSec } : {}) });

/** Valida, aplica el límite de 10 por usuario y minuto, llama a xAI y devuelve 1-3 variantes o un error en español. */
export async function runEnhance(rawRequest: unknown, deps: EnhanceDeps): Promise<EnhanceResult> {
  const started = Date.now();
  const model = xaiModel(deps.model);
  const done = (result: EnhanceResult, extra: Record<string, unknown> = {}): EnhanceResult => {
    deps.log?.({ ok: result.ok, code: result.ok ? null : result.code, model, ms: Date.now() - started, ...extra });
    return result;
  };
  const apiKey = deps.apiKey?.trim();
  if (!apiKey) return done(fail("sin-clave", "La IA no está configurada en el servidor."));
  const normalized = normalizeEnhanceRequest(rawRequest);
  if (!normalized.ok) return done(fail("no-valido", normalized.message));
  const turn = deps.limiter.take(deps.userKey);
  if (!turn.ok) {
    const seconds = Math.max(1, Math.ceil(turn.retryAfterMs / 1000));
    return done(fail("limite", `Has llegado al límite de ${ENHANCE_PER_MINUTE} usos por minuto. Espera ${seconds} s.`, seconds));
  }
  const doFetch: XaiFetch = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? XAI_TIMEOUT_MS);
  try {
    const response = await doFetch(XAI_RESPONSES_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(buildXaiBody(normalized.req, model)),
      signal: controller.signal,
    });
    if (response.status === 401) return done(fail("clave-invalida", "La IA no está bien configurada. Avisa a quien administra el servidor."), { status: 401 });
    // 403 no siempre es una clave mala: puede ser un permiso, un modelo no habilitado o una cuenta sin crédito.
    if (response.status === 403) return done(fail("permiso", "La IA no está disponible con esta cuenta ahora mismo. Avisa a quien administra el servidor."), { status: 403 });
    if (response.status === 429) return done(fail("xai-limite", "La IA está saturada. Prueba de nuevo en un momento.", 30), { status: 429 });
    if (!response.ok) return done(fail("red", "No se ha podido generar. Inténtalo de nuevo en un momento."), { status: response.status });
    const payload = await response.json();
    const variants = parseXaiVariants(payload, normalized.req.variants);
    const usage = (payload as { usage?: { input_tokens?: unknown; output_tokens?: unknown } } | null)?.usage;
    const tokens = { inputTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : null, outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : null };
    if (!variants) return done(fail("respuesta", "La IA no ha devuelto un texto válido. Inténtalo otra vez."), { status: 200, ...tokens });
    return done({ ok: true, variants, scrubbed: normalized.scrubbed, model }, { status: 200, variants: variants.length, ...tokens });
  } catch {
    return done(fail("red", "No se ha podido generar. Inténtalo de nuevo en un momento."), { status: 0 });
  } finally {
    clearTimeout(timer);
  }
}
