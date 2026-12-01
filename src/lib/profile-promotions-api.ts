import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { PromoCreateInput } from "../../server/of-sessions/sync/of-promotions-api.ts";
import type { PromoDetailsView, PromoListView, PromoSettings } from "./profile-promotions-runtime.server";

export type { PromoDetailsView, PromoListView, PromoRowView, PromoSettings } from "./profile-promotions-runtime.server";
export type { OfPromotion, PromoClaimer, PromoCreateInput } from "../../server/of-sessions/sync/of-promotions-api.ts";

export const loadProfilePromotions = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; offset?: number; showFinished?: boolean; includeRevenue?: boolean }) => input)
  .handler(async ({ context, data }): Promise<PromoListView> => {
    const { listProfilePromotionsView } = await import("./profile-promotions-runtime.server");
    return listProfilePromotionsView(context.userId, data);
  });

export const loadProfilePromoDetails = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; promoId: string }) => input)
  .handler(async ({ context, data }): Promise<PromoDetailsView> => {
    const { profilePromoDetailsView } = await import("./profile-promotions-runtime.server");
    return profilePromoDetailsView(context.userId, data);
  });

export const saveProfilePromoSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string } & Partial<PromoSettings>) => input)
  .handler(async ({ context, data }): Promise<PromoSettings> => {
    const { writePromoSettingsView } = await import("./profile-promotions-runtime.server");
    return writePromoSettingsView(context.userId, data);
  });

export const createProfilePromotion = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; create: PromoCreateInput }) => input)
  .handler(async ({ context, data }) => {
    const { createProfilePromoView } = await import("./profile-promotions-runtime.server");
    return createProfilePromoView(context.userId, data);
  });

export const finishProfilePromotion = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; promoId: string }) => input)
  .handler(async ({ context, data }) => {
    const { finishProfilePromoView } = await import("./profile-promotions-runtime.server");
    return finishProfilePromoView(context.userId, data);
  });
