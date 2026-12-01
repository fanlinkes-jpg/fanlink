import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { VaultProStats } from "../../server/of-sessions/sync/vault-pro-stats.ts";
import type { VaultWriteResult } from "../../server/of-sessions/send/vault-pro-write.ts";

export type { VaultProStats, VaultWriteResult };

export type VaultProGate = {
  realSend: boolean;
  uploadEnabled: boolean;
  reason: string | null;
  connected: boolean;
};

export type VaultProFan = {
  threadKey: string;
  fanKey: string | null;
  handle: string | null;
  name: string | null;
  spentCents: number | null;
  lastMessageAt: string | null;
  online: boolean | null;
};

export const readVaultProStats = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => ({ creatorId: String(input.creatorId ?? "") }))
  .handler(async ({ context, data }): Promise<VaultProStats> => {
    const { vaultProStatsView } = await import("./vault-pro-runtime.server");
    return vaultProStatsView(context.userId, data);
  });

export const readVaultProGate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string }) => ({ creatorId: String(input.creatorId ?? "") }))
  .handler(async ({ context, data }): Promise<VaultProGate> => {
    const { vaultProGateView } = await import("./vault-pro-runtime.server");
    return vaultProGateView(context.userId, data);
  });

export const searchVaultProFans = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; query: string }) => ({ creatorId: String(input.creatorId ?? ""), query: String(input.query ?? "").slice(0, 80) }))
  .handler(async ({ context, data }): Promise<{ fans: VaultProFan[] }> => {
    const { vaultProFansView } = await import("./vault-pro-runtime.server");
    return vaultProFansView(context.userId, data);
  });

export const writeVaultPro = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { creatorId: string; action: unknown }) => ({ creatorId: String(input.creatorId ?? ""), action: input.action }))
  .handler(async ({ context, data }): Promise<VaultWriteResult> => {
    const { vaultProWriteView } = await import("./vault-pro-runtime.server");
    return vaultProWriteView(context.userId, data);
  });

export const sendVaultProMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: {
    creatorId: string;
    fanKey: string | null;
    threadKey: string;
    body: string;
    priceCents: number | null;
    uploadIds: string[];
    tagHandle: string | null;
    clientId?: string;
  }) => ({
    creatorId: String(input.creatorId ?? ""),
    fanKey: typeof input.fanKey === "string" ? input.fanKey : null,
    threadKey: String(input.threadKey ?? ""),
    body: String(input.body ?? "").slice(0, 2_000),
    priceCents: typeof input.priceCents === "number" && Number.isFinite(input.priceCents) ? Math.round(input.priceCents) : null,
    uploadIds: Array.isArray(input.uploadIds) ? input.uploadIds.filter((id): id is string => typeof id === "string").slice(0, 40) : [],
    tagHandle: typeof input.tagHandle === "string" ? input.tagHandle : null,
    clientId: typeof input.clientId === "string" ? input.clientId : undefined,
  }))
  .handler(async ({ context, data }) => {
    const { vaultProSendView } = await import("./vault-pro-runtime.server");
    return vaultProSendView(context.userId, data);
  });

export const discardVaultProUploads = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { uploadIds: string[] }) => ({ uploadIds: Array.isArray(input.uploadIds) ? input.uploadIds.filter((id): id is string => typeof id === "string") : [] }))
  .handler(async ({ context, data }) => {
    const { vaultProDiscardUploadsView } = await import("./vault-pro-runtime.server");
    return vaultProDiscardUploadsView(context.userId, data);
  });
