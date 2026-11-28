import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { SmartListInput, SmartListsView } from "./smart-runtime.server";
import type { PpvSuggestion } from "./ppv-suggest";

export type { SmartListsView, SmartFanRow } from "./smart-runtime.server";

export const loadSmartLists = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: SmartListInput) => input)
  .handler(async ({ context, data }): Promise<SmartListsView> => {
    const { smartListsView } = await import("./smart-runtime.server");
    return smartListsView(context.userId, data);
  });

export const loadFanPpv = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; fanKey: string }) => input)
  .handler(async ({ context, data }): Promise<{ suggestion: PpvSuggestion | null }> => {
    const { fanPpvView } = await import("./smart-runtime.server");
    return fanPpvView(context.userId, data);
  });
