import { randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { canAccessCreator, canOperateCreator, canSeeAgencyEarnings, hasPerm, seesAllCreators, WorkspaceAccessError, type TeamAccess } from "@/lib/access-policy";
import { ensureStaff } from "@/lib/workspace-store";
import { DEV_USER_ID, authConfigured } from "@/lib/auth/verify.server";
import { loadAlertFeed } from "../../server/of-sessions/notify/live-feed.ts";
import type { AlertFeed } from "@/lib/live-alerts";
import { loadFanSpend, loadPaidPpv } from "../../server/of-sessions/campaigns/smart-data.ts";
import { INACTIVE_DEFAULT_DAYS, RECOVER_DEFAULT_DAYS, RENEWAL_DEFAULT_DAYS, type SmartOptions } from "@/lib/smart-lists";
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

// ───────── Avisos en la campana ─────────

export async function alertFeedView(userId: string, input: { since: string | null }): Promise<AlertFeed> {
  const access = await accessFor(userId);
  const sql = await getSql();
  const allowed = hasPerm(access, "mensajes");
  const creatorIds = seesAllCreators(access) ? null : access.creatorIds;
  return loadAlertFeed(sql, { creatorIds: allowed ? creatorIds : [], since: input.since, allowMessages: allowed });
}
