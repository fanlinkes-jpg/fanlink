import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { GrowthLinkDetailsView, GrowthLinksView, GrowthWriteView } from "./trial-links-runtime.server";
import type { GrowthLink, GrowthLinkKind } from "./trial-links";

export type { GrowthLinkDetailsView, GrowthLinksView, GrowthWriteView };
export type { GrowthChartSeries, GrowthClaimer, GrowthLink, GrowthLinkKind } from "./trial-links";

export const loadGrowthLinks = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; kind?: GrowthLinkKind; start?: string | null; end?: string | null }) => input)
  .handler(async ({ context, data }): Promise<GrowthLinksView> => {
    const { growthLinksView } = await import("./trial-links-runtime.server");
    return growthLinksView(context.userId, data);
  });

export const loadGrowthLinkDetails = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; kind: GrowthLinkKind; id: string }) => input)
  .handler(async ({ context, data }): Promise<GrowthLinkDetailsView> => {
    const { growthLinkDetailsView } = await import("./trial-links-runtime.server");
    return growthLinkDetailsView(context.userId, data);
  });

export const createGrowthLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; kind: GrowthLinkKind; trial?: unknown; campaign?: unknown }) => input)
  .handler(async ({ context, data }): Promise<GrowthWriteView & { link: GrowthLink | null }> => {
    const { createGrowthLinkView } = await import("./trial-links-runtime.server");
    return createGrowthLinkView(context.userId, data);
  });

export const deactivateGrowthLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; kind: GrowthLinkKind; id: string }) => input)
  .handler(async ({ context, data }): Promise<GrowthWriteView> => {
    const { deactivateGrowthLinkView } = await import("./trial-links-runtime.server");
    return deactivateGrowthLinkView(context.userId, data);
  });

export const shareGrowthLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; kind: GrowthLinkKind; id: string; userId: string }) => input)
  .handler(async ({ context, data }): Promise<GrowthWriteView> => {
    const { shareGrowthLinkView } = await import("./trial-links-runtime.server");
    return shareGrowthLinkView(context.userId, data);
  });

export const saveGrowthLinkMeta = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; kind: GrowthLinkKind; id: string; source?: string | null; tags?: string[]; promoCostCents?: number | null }) => input)
  .handler(async ({ context, data }): Promise<GrowthWriteView> => {
    const { saveGrowthLinkMetaView } = await import("./trial-links-runtime.server");
    return saveGrowthLinkMetaView(context.userId, data);
  });
