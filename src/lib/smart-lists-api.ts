import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { SmartListInput, SmartListsView } from "./smart-runtime.server";
import type { PpvOrigin, PpvSuggestion } from "./ppv-suggest";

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
  .handler(async ({ context, data }): Promise<{ suggestion: PpvSuggestion | null; origin: PpvOrigin | null; segment: string | null }> => {
    const { fanPpvView } = await import("./smart-runtime.server");
    return fanPpvView(context.userId, data);
  });

export type { CopyTemplate, MassInput, MassPreviewView, Service } from "./smart-runtime.server";
import type { CampaignDraftView } from "./campaign-runtime.server";
import type { CopyTemplate, MassInput, MassPreviewView } from "./smart-runtime.server";

export const loadCopyTemplates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ templates: CopyTemplate[]; canEdit: boolean }> => {
    const { listCopyTemplates } = await import("./smart-runtime.server");
    return listCopyTemplates(context.userId);
  });

export const saveTemplate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id?: string | null; service: string; title: string; body: string }) => input)
  .handler(async ({ context, data }): Promise<{ id: string }> => {
    const { saveCopyTemplate } = await import("./smart-runtime.server");
    return saveCopyTemplate(context.userId, data);
  });

export const removeTemplate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string }) => input)
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const { deleteCopyTemplate } = await import("./smart-runtime.server");
    return deleteCopyTemplate(context.userId, data);
  });

export const previewMass = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: MassInput) => input)
  .handler(async ({ context, data }): Promise<MassPreviewView> => {
    const { previewMassView } = await import("./smart-runtime.server");
    return previewMassView(context.userId, data);
  });

export const saveMass = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: MassInput & { name: string; vaultIds: string[]; prices: Record<string, unknown>; scheduledAt: string | null; templateId?: string | null; service?: string | null }) => input,
  )
  .handler(async ({ context, data }): Promise<CampaignDraftView> => {
    const { saveMassView } = await import("./smart-runtime.server");
    return saveMassView(context.userId, data);
  });

import type { AlertFeed } from "./live-alerts";

export const loadAlertFeedFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { since: string | null }) => input)
  .handler(async ({ context, data }): Promise<AlertFeed> => {
    const { alertFeedView } = await import("./smart-runtime.server");
    return alertFeedView(context.userId, data);
  });
