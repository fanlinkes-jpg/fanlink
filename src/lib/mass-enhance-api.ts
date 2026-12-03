import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { EnhanceRequest, EnhanceResult } from "@/lib/mass/enhance";

export type { EnhanceResult };

/** ¿Está configurada XAI_API_KEY en el servidor? Solo un sí o un no: la clave no sale del servidor. */
export const enhanceStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<{ enabled: boolean }> => {
    const { enhanceStatusView } = await import("./mass-enhance.server");
    return enhanceStatusView();
  });

/** «Mejorar con IA»: 1-3 variantes de un mensaje de masivo o automático. No guarda ni envía nada. */
export const enhanceCopy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: EnhanceRequest) => input)
  .handler(async ({ context, data }): Promise<EnhanceResult> => {
    const { enhanceCopyView } = await import("./mass-enhance.server");
    return enhanceCopyView(context.userId, data);
  });
