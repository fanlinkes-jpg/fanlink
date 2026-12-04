/** Lógica HTTP de /api/translate, sin dependencias del framework para poder probarla. */
import { detectWithGoogle, translateWithGoogle, validLanguage, validTexts, type TranslateDeps } from "./translate-google.ts";

export type TranslateActor = { role: string; perms: readonly string[] };

export async function handleTranslate(
  request: Request,
  ctx: { session: () => Promise<TranslateActor>; deps: () => Promise<TranslateDeps> },
): Promise<Response> {
  const actor = await ctx.session();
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
    const result = await detectWithGoogle(deps, texts);
    if (!result.ok) return Response.json({ error: result.error }, { status: result.error === "sin-clave" ? 503 : 502 });
    return Response.json({ languages: result.languages });
  }
  const target = validLanguage(body.target);
  const source = body.source == null || body.source === "" ? null : validLanguage(body.source);
  if (!target || (body.source != null && body.source !== "" && !source)) return Response.json({ error: "peticion" }, { status: 400 });
  const result = await translateWithGoogle(deps, { texts, target, source });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.error === "sin-clave" ? 503 : 502 });
  return Response.json({ texts: result.texts, sources: result.sources, source: result.source, same: result.same });
}
