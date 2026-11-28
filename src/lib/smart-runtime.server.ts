import { getSql } from "@/lib/db";
import { canAccessCreator, canOperateCreator, WorkspaceAccessError, type TeamAccess } from "@/lib/access-policy";
import { ensureStaff } from "@/lib/workspace-store";
import { DEV_USER_ID, authConfigured } from "@/lib/auth/verify.server";
import { loadPaidPpv, loadSmartFans } from "../../server/of-sessions/campaigns/smart-data.ts";
import { INACTIVE_DEFAULT_DAYS, RECOVER_DEFAULT_DAYS, RENEWAL_DEFAULT_DAYS, countGroups, daysSince, fansInGroup, lastInteractionMs, priceTierOf, type PriceTier, type SmartFan, type SmartGroupId, type SmartOptions } from "@/lib/smart-lists";
import { suggestForFan, type PpvSuggestion } from "@/lib/ppv-suggest";

export const LIST_ROW_CAP = 300;

export type SmartListInput = {
  creatorId: string;
  recoverDays?: number;
  inactiveDays?: number;
  renewalDays?: number;
  onlyActive?: boolean;
};

export type SmartFanRow = {
  fanKey: string;
  /** Nombre para mostrar: apodo, o el nombre de OnlyFans. */
  label: string;
  handle: string | null;
  status: "active" | "expired";
  spentCents: number | null;
  tier: PriceTier;
  lastInteractionAt: string | null;
  daysSinceInteraction: number | null;
  expiresAt: string | null;
  renewAuto: boolean | null;
};

export type SmartListsView = {
  creatorId: string;
  totalFans: number;
  recoverDays: number;
  inactiveDays: number;
  renewalDays: number;
  counts: Record<SmartGroupId, { count: number; sinDatos: number }>;
  lists: Record<"recuperar" | "inactivos" | "riesgo", { rows: SmartFanRow[]; total: number; sinDatos: number }>;
};

export function dayCount(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 && n <= 365 ? Math.floor(n) : fallback;
}

export async function accessFor(userId: string): Promise<TeamAccess> {
  const sql = await getSql();
  return ensureStaff(sql, userId, !authConfigured && userId === DEV_USER_ID);
}

/** Campañas: la dueña o quien tenga el permiso, y solo en las creadoras que tiene asignadas. */
export async function assertCampaignCreator(userId: string, creatorId: string): Promise<TeamAccess> {
  const access = await accessFor(userId);
  if (!canOperateCreator(access, creatorId, "campanas") && access.role !== "owner") {
    throw new WorkspaceAccessError("No tienes acceso a las listas de esa creadora.");
  }
  return access;
}

export function optionsOf(input: SmartListInput, now: Date): SmartOptions {
  return {
    now,
    recoverDays: dayCount(input.recoverDays, RECOVER_DEFAULT_DAYS),
    inactiveDays: dayCount(input.inactiveDays, INACTIVE_DEFAULT_DAYS),
    renewalDays: dayCount(input.renewalDays, RENEWAL_DEFAULT_DAYS),
    onlyActive: input.onlyActive === true,
  };
}

export function rowOf(fan: SmartFan, now: Date, withRenewal: boolean): SmartFanRow {
  const last = lastInteractionMs(fan, withRenewal);
  return {
    fanKey: fan.fanKey,
    label: fan.nickname?.trim() || fan.name?.trim() || fan.handle?.trim() || fan.fanKey,
    handle: fan.handle,
    status: fan.status,
    spentCents: fan.spentCents,
    tier: priceTierOf(fan),
    lastInteractionAt: last == null ? null : new Date(last).toISOString(),
    daysSinceInteraction: daysSince(last, now),
    expiresAt: fan.expiresAt,
    renewAuto: fan.renewAuto,
  };
}

export async function smartListsView(userId: string, input: SmartListInput): Promise<SmartListsView> {
  await assertCampaignCreator(userId, input.creatorId);
  const now = new Date();
  const opts = optionsOf(input, now);
  const fans = await loadSmartFans(await getSql(), input.creatorId);
  const pick = (group: "recuperar" | "inactivos" | "riesgo", withRenewal: boolean, order: (a: SmartFanRow, b: SmartFanRow) => number) => {
    const result = fansInGroup(fans, group, opts);
    const rows = result.fans.map((fan) => rowOf(fan, now, withRenewal)).sort(order);
    return { rows: rows.slice(0, LIST_ROW_CAP), total: rows.length, sinDatos: result.sinDatos };
  };
  return {
    creatorId: input.creatorId,
    totalFans: fans.length,
    recoverDays: opts.recoverDays!,
    inactiveDays: opts.inactiveDays!,
    renewalDays: opts.renewalDays!,
    counts: countGroups(fans, opts),
    lists: {
      recuperar: pick("recuperar", false, (a, b) => (b.spentCents ?? 0) - (a.spentCents ?? 0)),
      inactivos: pick("inactivos", true, (a, b) => (b.daysSinceInteraction ?? 0) - (a.daysSinceInteraction ?? 0)),
      riesgo: pick("riesgo", true, (a, b) => String(a.expiresAt ?? "9").localeCompare(String(b.expiresAt ?? "9"))),
    },
  };
}

/** PPV sugerido de un fan para el chat: su máximo y su media pagados de verdad. Solo con acceso a esa creadora. */
export async function fanPpvView(userId: string, input: { creatorId: string; fanKey: string }): Promise<{ suggestion: PpvSuggestion | null }> {
  const access = await accessFor(userId);
  if (!canAccessCreator(access, input.creatorId) || (access.role !== "owner" && !access.perms.includes("mensajes"))) {
    throw new WorkspaceAccessError("No tienes acceso a esa conversación.");
  }
  if (!input.fanKey.trim()) return { suggestion: null };
  return { suggestion: suggestForFan(await loadPaidPpv(await getSql(), input.creatorId), input.fanKey) };
}
