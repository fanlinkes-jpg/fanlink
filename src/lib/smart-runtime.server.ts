import { randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { canAccessCreator, canOperateCreator, canSeeAgencyEarnings, hasPerm, seesAllCreators, WorkspaceAccessError, type TeamAccess } from "@/lib/access-policy";
import type { CampaignDraftView } from "@/lib/campaign-runtime.server";
import { checkTierPrices, planMass, type MassMode, type MassPlan, type OnlineFanInput, type TierPlan } from "@/lib/mass-plan";
import { ensureStaff } from "@/lib/workspace-store";
import { DEV_USER_ID, authConfigured } from "@/lib/auth/verify.server";
import { loadAlertFeed } from "../../server/of-sessions/notify/live-feed.ts";
import type { AlertFeed } from "@/lib/live-alerts";
import { loadFanSpend, loadPaidPpv, loadSmartFans } from "../../server/of-sessions/campaigns/smart-data.ts";
import { isSmartGroupId, INACTIVE_DEFAULT_DAYS, RECOVER_DEFAULT_DAYS, RENEWAL_DEFAULT_DAYS, countGroups, daysSince, fansInGroup, lastInteractionMs, priceTierOf, type PriceTier, type SmartFan, type SmartGroupId, type SmartOptions } from "@/lib/smart-lists";
import { SPEND_SEGMENTS, spendSegmentOf } from "@/lib/fan-segments";
import { suggestWithFallback, type PpvOrigin, type PpvSuggestion } from "@/lib/ppv-suggest";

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
export async function fanPpvView(
  userId: string,
  input: { creatorId: string; fanKey: string },
): Promise<{ suggestion: PpvSuggestion | null; origin: PpvOrigin | null; segment: string | null }> {
  const access = await accessFor(userId);
  if (!canAccessCreator(access, input.creatorId) || (access.role !== "owner" && !access.perms.includes("mensajes"))) {
    throw new WorkspaceAccessError("No tienes acceso a esa conversación.");
  }
  if (!input.fanKey.trim()) return { suggestion: null, origin: null, segment: null };
  const sql = await getSql();
  const [paid, spend] = await Promise.all([loadPaidPpv(sql, input.creatorId), loadFanSpend(sql, input.creatorId)]);
  const tier = spendSegmentOf(spend.get(input.fanKey));
  const segmentKeys = tier ? new Set([...spend].filter(([, cents]) => spendSegmentOf(cents) === tier).map(([key]) => key)) : null;
  const hint = suggestWithFallback(paid, input.fanKey, segmentKeys);
  return { ...hint, segment: hint.origin === "segmento" && tier ? (SPEND_SEGMENTS.find((item) => item.id === tier)?.label ?? tier) : null };
}

// ───────── Plantillas de copy por servicio ─────────

export const SERVICES = ["sexting", "videollamada", "personalizado", "bundle"] as const;
export type Service = (typeof SERVICES)[number];

export type CopyTemplate = { id: string; service: Service; title: string; body: string; sort: number };

function asService(value: unknown): Service {
  if ((SERVICES as readonly string[]).includes(String(value))) return value as Service;
  throw new WorkspaceAccessError("Servicio no válido.");
}

async function assertAgency(userId: string): Promise<TeamAccess> {
  const access = await accessFor(userId);
  if (!canSeeAgencyEarnings(access)) throw new WorkspaceAccessError("Solo la agencia edita las plantillas.");
  return access;
}

export async function listCopyTemplates(userId: string): Promise<{ templates: CopyTemplate[]; canEdit: boolean }> {
  const access = await accessFor(userId);
  if (!hasPerm(access, "campanas")) throw new WorkspaceAccessError("No tienes acceso a las plantillas.");
  const rows = await (await getSql()).query<{ id: string; service: string; title: string; body: string; sort: number | string }>(
    "select id, service, title, body, sort from mass_copy_template order by sort, title",
  );
  return {
    templates: rows.map((row) => ({ id: row.id, service: asService(row.service), title: row.title, body: row.body, sort: Number(row.sort) })),
    canEdit: canSeeAgencyEarnings(access),
  };
}

export async function saveCopyTemplate(userId: string, input: { id?: string | null; service: string; title: string; body: string }): Promise<{ id: string }> {
  const access = await assertAgency(userId);
  const service = asService(input.service);
  const title = input.title.trim().slice(0, 80);
  const body = input.body.trim().slice(0, 2000);
  if (!title || !body) throw new WorkspaceAccessError("La plantilla necesita título y texto.");
  const sql = await getSql();
  if (input.id) {
    const done = await sql.query<{ id: string }>(
      "update mass_copy_template set service = $2, title = $3, body = $4, updated_by = $5, updated_at = now() where id = $1 returning id",
      [input.id, service, title, body, access.userId],
    );
    if (!done.length) throw new WorkspaceAccessError("Esa plantilla ya no existe.");
    return { id: input.id };
  }
  const id = `tpl-${randomUUID()}`;
  await sql.query(
    "insert into mass_copy_template (id, service, title, body, sort, updated_by) values ($1, $2, $3, $4, 100, $5)",
    [id, service, title, body, access.userId],
  );
  return { id };
}

export async function deleteCopyTemplate(userId: string, input: { id: string }): Promise<{ ok: true }> {
  await assertAgency(userId);
  await (await getSql()).query("delete from mass_copy_template where id = $1", [input.id]);
  return { ok: true };
}

// ───────── Masivo por grupos (general u online) ─────────

export type MassInput = {
  creatorId: string;
  mode: MassMode;
  groups: string[];
  all?: boolean;
  recoverDays?: number;
  inactiveDays?: number;
  onlyActive?: boolean;
  body: string;
  /** Solo en modo online: los fans conectados que acaba de leer la pantalla. */
  online?: OnlineFanInput[];
};

export type MassPreviewView = {
  recipients: number;
  tiers: TierPlan[];
  samples: MassPlan["samples"];
  onlineUnknown: number;
  groupCounts: SmartListsView["counts"];
};

async function planFor(userId: string, input: MassInput) {
  await assertCampaignCreator(userId, input.creatorId);
  if (input.mode !== "general" && input.mode !== "online") throw new WorkspaceAccessError("Modo no válido.");
  const groups = input.groups.filter(isSmartGroupId);
  const now = new Date();
  const options = optionsOf(input, now);
  const sql = await getSql();
  const [fans, paid] = await Promise.all([loadSmartFans(sql, input.creatorId), loadPaidPpv(sql, input.creatorId)]);
  const online = (input.online ?? []).slice(0, 500).filter((item) => typeof item.fanKey === "string" && item.fanKey);
  const plan = planMass({ mode: input.mode, fans, paid, groups, all: input.all === true, options, online, body: input.body.slice(0, 2000) });
  return { plan, groups, fans, options };
}

export async function previewMassView(userId: string, input: MassInput): Promise<MassPreviewView> {
  const { plan, fans, options } = await planFor(userId, input);
  return { recipients: plan.recipients.length, tiers: plan.tiers, samples: plan.samples, onlineUnknown: plan.onlineUnknown, groupCounts: countGroups(fans, options) };
}

export async function saveMassView(
  userId: string,
  input: MassInput & { name: string; vaultIds: string[]; prices: Record<string, unknown>; scheduledAt: string | null; templateId?: string | null; service?: string | null },
): Promise<CampaignDraftView> {
  const { plan, groups, options } = await planFor(userId, input);
  const name = input.name.trim().slice(0, 80);
  const body = input.body.trim().slice(0, 2000);
  if (!name || !body) throw new WorkspaceAccessError("El masivo necesita nombre y texto.");
  if (!input.all && groups.length === 0 && input.mode === "general") throw new WorkspaceAccessError("Elige al menos un grupo de fans.");
  if (plan.recipients.length === 0) throw new WorkspaceAccessError("Nadie cumple esa audiencia ahora.");
  const checked = checkTierPrices(input.prices ?? {});
  if (!checked.ok) throw new WorkspaceAccessError(checked.reason);
  // El masivo online es solo borrador: se evalúa al enviar con los fans conectados en ese momento.
  const scheduledAt = input.mode === "online" ? null : input.scheduledAt;
  if (scheduledAt && !(Date.parse(scheduledAt) > Date.now())) throw new WorkspaceAccessError("La hora programada ya pasó.");
  const service = input.service && (SERVICES as readonly string[]).includes(input.service) ? input.service : null;
  const id = randomUUID();
  const status = scheduledAt ? "scheduled" : "draft";
  const vaultIds = input.vaultIds.slice(0, 12);
  await (await getSql()).query(
    `insert into of_campaign_draft (
       id, creator_id, name, segment, body, price_cents, vault_ids, scheduled_at, recipient_count, status,
       audience_mode, groups, recover_days, only_active, prices_json, template_id, service
     ) values ($1, $2, $3, 'grupos', $4, null, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      id, input.creatorId, name, body, vaultIds.join(","), scheduledAt, plan.recipients.length, status,
      input.mode, input.all ? "todos" : groups.join(","), options.recoverDays, options.onlyActive === true,
      JSON.stringify(checked.prices), input.templateId ?? null, service,
    ],
  );
  return {
    id, creatorId: input.creatorId, name, segment: "active", body, priceCents: null, vaultIds, scheduledAt,
    recipientCount: plan.recipients.length, purchases: null, revenueCents: null, status,
    audienceMode: input.mode, groups: input.all ? ["todos"] : groups, prices: checked.prices as Record<string, number | null>, service,
  };
}

// ───────── Avisos en la campana ─────────

export async function alertFeedView(userId: string, input: { since: string | null }): Promise<AlertFeed> {
  const access = await accessFor(userId);
  const sql = await getSql();
  const allowed = hasPerm(access, "mensajes");
  const creatorIds = seesAllCreators(access) ? null : access.creatorIds;
  return loadAlertFeed(sql, { creatorIds: allowed ? creatorIds : [], since: input.since, allowMessages: allowed });
}
