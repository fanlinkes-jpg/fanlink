import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { AutofollowBoard } from "./auto-follow";

export type { AutofollowBoard, AutofollowRow, FollowCounts } from "./auto-follow";

export const loadAutofollowBoard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorIds: string[] }) => input)
  .handler(async ({ context, data }): Promise<AutofollowBoard> => {
    const { autofollowBoardView } = await import("./auto-follow-runtime.server");
    return autofollowBoardView(context.userId, data.creatorIds);
  });

export const setAutofollowFlag = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; enabled: boolean }) => input)
  .handler(async ({ context, data }): Promise<AutofollowBoard> => {
    const { setAutofollowFlagView } = await import("./auto-follow-runtime.server");
    return setAutofollowFlagView(context.userId, data);
  });
