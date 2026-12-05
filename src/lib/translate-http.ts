/** Lógica HTTP de /api/translate, sin dependencias del framework para poder probarla. */
import { createRateLimiter, type RateLimiter } from "./mass/enhance.ts";
import { detectWithGoogle, translateWithGoogle, validLanguage, validTexts, type TranslateDeps } from "./translate-google.ts";

export type TranslateActor = { role: string; perms: readonly string[]; userId: string };

export const TRANSLATE_PER_MINUTE_DEFAULT = 120;
export const TRANSLATE_PER_MINUTE_MAX = 300;
export const TRANSLATE_BUSY_MESSAGE = "El traductor está ocupado. Prueba de nuevo en un momento.";

export function resolveTranslateLimit(raw?: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return TRANSLATE_PER_MINUTE_DEFAULT;
  return Math.min(TRANSLATE_PER_MINUTE_MAX, n);
}

let processLimiter: RateLimiter | null = null;
let processLimit = 0;

/** Un límite por usuario y minuto, en memoria y por proceso. Un reinicio lo pone a cero. */
export function processTranslateLimiter(limit = resolveTranslateLimit(process.env.FANLINK_TRANSLATE_PER_MINUTE)): RateLimiter {
  if (!processLimiter || processLimit !== limit) {
    processLimiter = createRateLimiter({ limit, windowMs: 60_000 });
    processLimit = limit;
  }
  return processLimiter;
}

export type TranslateHttpCtx = {
  session: () => Promise<TranslateActor | null>;
  deps: () => Promise<TranslateDeps>;
  limiter?: RateLimiter;
};

function busyResponse(retryAfterMs: number): Response {
  return Response.json(
    { error: "ritmo", message: TRANSLATE_BUSY_MESSAGE },
    { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) } },
  );
}

function mappedError(error: "sin-clave" | "fallo" | "saturado"): Response {
  if (error === "sin-clave") return Response.json({ error: "sin-clave" }, { status: 503 });
  if (error === "saturado") return Response.json({ error: "saturado", message: TRANSLATE_BUSY_MESSAGE }, { status: 429 });
  return Response.json({ error: "fallo" }, { status: 502 });
}

function takeOrBusy(ctx: TranslateHttpCtx, userId: string): Response | null {
  const limiter = ctx.limiter ?? processTranslateLimiter();
  const taken = limiter.take(userId);
  return taken.ok ? null : busyResponse(taken.retryAfterMs);
}

export async function handleTranslate(request: Request, ctx: TranslateHttpCtx): Promise<Response> {
  const actor = await ctx.session();
  if (!actor) return new Response("Unauthorized", { status: 401 });
  if (actor.role !== "owner" && !actor.perms.includes("mensajes")) return Response.json({ error: "prohibido" }, { status: 403 });
  const deps = await ctx.deps();
  if (request.method === "GET") return Response.json({ configured: Boolean(deps.apiKey) });
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await request.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: "peticion" }, { status: 400 });
  }
  const texts = validTexts(body.texts);
  if (!texts) return Response.json({ error: "peticion" }, { status: 400 });
  if (body.mode === "detect") {
    const busy = takeOrBusy(ctx, actor.userId);
    if (busy) return busy;
    const result = await detectWithGoogle(deps, texts);
    if (!result.ok) return mappedError(result.error);
    return Response.json({ languages: result.languages });
  }
  const target = validLanguage(body.target);
  const source = body.source == null || body.source === "" ? null : validLanguage(body.source);
  if (!target || (body.source != null && body.source !== "" && !source)) return Response.json({ error: "peticion" }, { status: 400 });
  const busy = takeOrBusy(ctx, actor.userId);
  if (busy) return busy;
  const result = await translateWithGoogle(deps, { texts, target, source });
  if (!result.ok) return mappedError(result.error);
  return Response.json({ texts: result.texts, sources: result.sources, source: result.source, same: result.same });
}
