import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { FanListFansView, FanListPreview, FanListsView } from "./fan-lists-runtime.server";
import type { PpvOrigin, PpvSuggestion } from "./ppv-suggest";

export type { FanListCard, FanListFanRow, FanListFansView, FanListPreview, FanListsView } from "./fan-lists-runtime.server";

export const loadFanLists = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; refresh?: boolean }) => input)
  .handler(async ({ context, data }): Promise<FanListsView> => {
    const { fanListsView } = await import("./fan-lists-runtime.server");
    return fanListsView(context.userId, data);
  });

export const saveFanList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; id?: string | null; name?: string; criteria: unknown }) => input)
  .handler(async ({ context, data }): Promise<FanListsView> => {
    const { saveFanListView } = await import("./fan-lists-runtime.server");
    return saveFanListView(context.userId, data);
  });

export const resetFanList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; id: string }) => input)
  .handler(async ({ context, data }): Promise<FanListsView> => {
    const { resetFanListView } = await import("./fan-lists-runtime.server");
    return resetFanListView(context.userId, data);
  });

export const removeFanList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; id: string }) => input)
  .handler(async ({ context, data }): Promise<FanListsView> => {
    const { deleteFanListView } = await import("./fan-lists-runtime.server");
    return deleteFanListView(context.userId, data);
  });

export const previewFanList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; criteria: unknown }) => input)
  .handler(async ({ context, data }): Promise<FanListPreview> => {
    const { previewFanListView } = await import("./fan-lists-runtime.server");
    return previewFanListView(context.userId, data);
  });

export const setAutofollow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; enabled: boolean }) => input)
  .handler(async ({ context, data }): Promise<FanListsView> => {
    const { setAutofollowView } = await import("./fan-lists-runtime.server");
    return setAutofollowView(context.userId, data);
  });

export const loadFanListFans = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; listId: string }) => input)
  .handler(async ({ context, data }): Promise<FanListFansView> => {
    const { fanListFansView } = await import("./fan-lists-runtime.server");
    return fanListFansView(context.userId, data);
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
