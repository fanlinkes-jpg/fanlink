import { createHash } from "node:crypto";
import { env } from "@/lib/env.server";
import { assertCampaignCreator } from "@/lib/smart-runtime.server";
import { createRateLimiter, ENHANCE_PER_MINUTE, type EnhanceResult } from "@/lib/mass/enhance";
import { runEnhance } from "@/lib/mass/enhance-xai";

/** Una sola instancia por proceso: 10 usos por usuario y minuto. */
const limiter = createRateLimiter({ limit: ENHANCE_PER_MINUTE, windowMs: 60_000 });

/** ¿Hay clave de xAI en el servidor? Sin ella el botón «Mejorar con IA» no se enseña. La clave nunca sale de aquí. */
export function enhanceStatusView(): { enabled: boolean } {
  return { enabled: Boolean(env("XAI_API_KEY")) };
}

/** Comprueba el permiso de campañas sobre la creadora y pide las variantes a Grok. No guarda ni envía nada. */
export async function enhanceCopyView(userId: string, input: unknown): Promise<EnhanceResult> {
  const creatorId = (input && typeof input === "object" ? (input as { creatorId?: unknown }).creatorId : null);
  if (typeof creatorId !== "string" || !creatorId.trim()) return { ok: false, code: "no-valido", message: "Falta la creadora." };
  await assertCampaignCreator(userId, creatorId.trim());
  return runEnhance(input, {
    apiKey: env("XAI_API_KEY"),
    model: env("FANLINK_XAI_MODEL"),
    userKey: userId,
    limiter,
    log: (entry) => console.info("[fanlink:ia]", { user: createHash("sha256").update(userId).digest("hex").slice(0, 8), ...entry }),
  });
}
