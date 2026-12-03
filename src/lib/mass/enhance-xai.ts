/**
 * Llamada a xAI para «Mejorar con IA»: POST https://api.x.ai/v1/responses (Responses API, documentada en docs.x.ai).
 * No lee el entorno ni la base de datos: la clave, el modelo y `fetch` llegan por parámetro, así se prueba con una API simulada.
 * La clave nunca se escribe en un log ni se devuelve al navegador. Sin probar contra la API real de Grok.
 */
import {
  buildXaiBody,
  draftRequiresName,
  ENHANCE_PER_MINUTE,
  keepVariantsWithName,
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

type UsageTokens = { inputTokens: number | null; outputTokens: number | null };

/** Suma los tokens de los dos intentos (un reintento no debe borrar los del primero). */
export function addUsageTokens(a: UsageTokens, b?: UsageTokens | null): UsageTokens {
  const add = (x: number | null, y: number | null | undefined) => (x == null && y == null ? null : (x ?? 0) + (y ?? 0));
  return { inputTokens: add(a.inputTokens, b?.inputTokens), outputTokens: add(a.outputTokens, b?.outputTokens) };
}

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
  const body = JSON.stringify(buildXaiBody(normalized.req, model));
  const callOnce = async (): Promise<{ kind: "fail"; result: EnhanceResult; extra: Record<string, unknown> } | { kind: "ok"; payload: unknown; tokens: { inputTokens: number | null; outputTokens: number | null } }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? XAI_TIMEOUT_MS);
    try {
      const response = await doFetch(XAI_RESPONSES_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body,
        signal: controller.signal,
      });
      if (response.status === 401) return { kind: "fail", result: fail("clave-invalida", "La IA no está bien configurada. Avisa a quien administra el servidor."), extra: { status: 401 } };
      // 403 no siempre es una clave mala: puede ser un permiso, un modelo no habilitado o una cuenta sin crédito.
      if (response.status === 403) return { kind: "fail", result: fail("permiso", "La IA no está disponible con esta cuenta ahora mismo. Avisa a quien administra el servidor."), extra: { status: 403 } };
      if (response.status === 429) return { kind: "fail", result: fail("xai-limite", "La IA está saturada. Prueba de nuevo en un momento.", 30), extra: { status: 429 } };
      if (!response.ok) return { kind: "fail", result: fail("red", "No se ha podido generar. Inténtalo de nuevo en un momento."), extra: { status: response.status } };
      const payload = await response.json();
      const usage = (payload as { usage?: { input_tokens?: unknown; output_tokens?: unknown } } | null)?.usage;
      const tokens = { inputTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : null, outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : null };
      return { kind: "ok", payload, tokens };
    } catch {
      return { kind: "fail", result: fail("red", "No se ha podido generar. Inténtalo de nuevo en un momento."), extra: { status: 0 } };
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await callOnce();
  if (first.kind === "fail") return done(first.result, first.extra);

  const needsName = draftRequiresName(normalized.req.draft);
  const read = (payload: unknown) => {
    const parsed = parseXaiVariants(payload, normalized.req.variants);
    return parsed ? keepVariantsWithName(parsed, normalized.req.draft) : null;
  };
  let variants = read(first.payload);
  let tokens = first.tokens;
  let attempts = 1;
  // Si el borrador lleva {name} y no queda ninguna variante que lo conserve, se reintenta una vez (mismo clic: no gasta otro cupo).
  if (needsName && !variants?.length && parseXaiVariants(first.payload, normalized.req.variants)) {
    const second = await callOnce();
    attempts = 2;
    if (second.kind === "fail") return done(second.result, { ...second.extra, attempts, ...addUsageTokens(tokens) });
    variants = read(second.payload);
    tokens = addUsageTokens(tokens, second.tokens);
    if (!variants?.length) return done(fail("sin-nombre", "No he podido dejar el nombre del fan en las ideas. Inténtalo otra vez."), { status: 200, attempts, ...tokens });
    return done({ ok: true, variants, scrubbed: normalized.scrubbed, model }, { status: 200, variants: variants.length, attempts, ...tokens });
  }
  if (!variants?.length) return done(fail("respuesta", "La IA no ha devuelto un texto válido. Inténtalo otra vez."), { status: 200, attempts, ...tokens });
  return done({ ok: true, variants, scrubbed: normalized.scrubbed, model }, { status: 200, variants: variants.length, attempts, ...tokens });
}
