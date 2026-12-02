import { randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { seesAllCreators, WorkspaceAccessError } from "@/lib/access-policy";
import { accessFor, assertCampaignCreator, optionsOf } from "@/lib/smart-runtime.server";
import { criteriaById } from "../../server/of-sessions/campaigns/fan-lists-store.ts";
import { loadPaidPpv, loadPaymentsSince, loadSmartFans, loadSyncedLists } from "../../server/of-sessions/campaigns/smart-data.ts";
import {
  listMassRows,
  loadAutoHistory,
  loadBoughtItems,
  loadMassHistory,
  loadMassResults,
  loadRecipients,
  cancelMassDraft,
  listMassReportRows,
  loadWizardDraft,
  readDraftMeta,
  recordRecipient,
  saveWizardDraft,
  setRunState,
  type MassResults,
} from "../../server/of-sessions/campaigns/mass-wizard-store.ts";
import { deleteAutoMessage, listAutoMessages, readAutoCreator, saveAutoMessage, type AutoRow } from "../../server/of-sessions/campaigns/auto-message-store.ts";
import { normalizeAuto, validateAuto } from "@/lib/mass/auto";
import { loadSaleContext } from "../../server/of-sessions/sync/vault-store.ts";
import { itemSaleBlocked } from "../../server/of-sessions/sync/vault-block.ts";
import { fillFanTokens, fillMassName } from "@/lib/fan-name";
import { isListGroup, isSmartGroupId, priceTierOf } from "@/lib/smart-lists";
import { suggestForGroup, type PpvSuggestion } from "@/lib/ppv-suggest";
import {
  computeAudience,
  isOfListGroup,
  nextRunState,
  ppvItemsOf,
  summaryOf,
  normalizeWizard,
  trackingOf,
  validateStep,
  type MassAudience,
  type MassCluster,
  type MassListId,
  type MassRow,
  type MassTracking,
  type MassWizard,
  type RunState,
} from "@/lib/mass/wizard";
import { runMassBatch, unverifiedTransport, type RunnerResult } from "@/lib/mass/runner";
import { massSendGate } from "@/lib/mass/gates";
import { massTestLaunchBlock, massTestMaxFans } from "../../server/of-sessions/send/mass-transport.ts";
import { copyNameOf, type MassReportRow } from "@/lib/mass/report";

export type WizardRequest = { creatorId: string; wizard: MassWizard; online?: string[] | null };

export type WizardPreview = {
  recipients: number;
  clusters: Array<MassCluster & { suggestion: PpvSuggestion | null }>;
  drops: MassAudience["drops"];
  missing: string[];
  samples: Array<{ label: string; text: string; missing: string[] }>;
};

function cleanGroups(raw: unknown, lists: ReadonlyMap<string, unknown>, ofKeys: ReadonlySet<string>): MassListId[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (id): id is MassListId =>
      typeof id === "string" &&
      (isSmartGroupId(id) || (isListGroup(id) && lists.has(id.slice(5))) || (isOfListGroup(id) && ofKeys.has(id.slice(3)))),
  );
}

async function ofListKeys(sql: Awaited<ReturnType<typeof getSql>>, creatorId: string): Promise<Set<string>> {
  const rows = await sql.query<{ list_key: string }>("select list_key from of_list_sync where creator_id = $1", [creatorId]);
  return new Set(rows.map((row) => row.list_key));
}

async function audienceFor(userId: string, input: WizardRequest) {
  const access = await assertCampaignCreator(userId, input.creatorId);
  const sql = await getSql();
  const now = new Date();
  const lists = await criteriaById(sql, input.creatorId);
  const raw = normalizeWizard(input.wizard);
  const options = optionsOf({ creatorId: input.creatorId, onlyActive: raw.kind === "prioritario" && raw.audience.onlyActive }, now);
  options.lists = lists;
  options.paymentsSinceMs = await loadPaymentsSince(sql, input.creatorId);
  options.syncedLists = await loadSyncedLists(sql, input.creatorId);
  const ofKeys = await ofListKeys(sql, input.creatorId);
  const wizard: MassWizard = {
    ...raw,
    audience: { ...raw.audience, include: cleanGroups(raw.audience.include, lists, ofKeys), exclude: cleanGroups(raw.audience.exclude, lists, ofKeys) },
  };
  const ppv = ppvItemsOf(wizard);
  const [fans, paid, history, autoHistory, bought] = await Promise.all([
    loadSmartFans(sql, input.creatorId),
    loadPaidPpv(sql, input.creatorId),
    loadMassHistory(sql, input.creatorId, Math.max(wizard.limits.windowHours, wizard.limits.cooldownHours, 1)),
    loadAutoHistory(sql, input.creatorId, wizard.skipAfterAutoHours),
    wizard.excludeBoughtPpv && ppv.length ? loadBoughtItems(sql, input.creatorId, ppv) : Promise.resolve(new Map<string, Set<string>>()),
  ]);
  const onlineKeys = Array.isArray(input.online) ? new Set(input.online.filter((key) => typeof key === "string").slice(0, 5000)) : null;
  const audience = computeAudience(fans, wizard, { options, onlineKeys, history, autoHistory, bought });
  return { access, sql, now, wizard, fans, paid, audience };
}

export async function previewWizardView(userId: string, input: WizardRequest): Promise<WizardPreview> {
  const { audience, fans, paid, wizard } = await audienceFor(userId, input);
  return {
    recipients: audience.recipients.length,
    clusters: audience.clusters.map((cluster) => ({
      ...cluster,
      suggestion: cluster.tier === "sin-gasto" ? null : suggestForGroup(paid, new Set(fans.filter((fan) => priceTierOf(fan) === cluster.tier).map((fan) => fan.fanKey))),
    })),
    drops: audience.drops,
    missing: audience.missing,
    samples: audience.recipients.slice(0, 3).map((fan) => {
      const filled = fillFanTokens(fillMassName((wizard.messages[0]?.body ?? "").slice(0, 2000), fan), fan);
      return { label: fan.nickname?.trim() || fan.name?.trim() || fan.handle?.trim() || fan.fanKey, text: filled.text, missing: filled.missing };
    }),
  };
}

/** Guarda el masivo y una fila «pendiente» por destinatario. No envía nada. */
export async function saveWizardView(userId: string, input: WizardRequest): Promise<{ id: string; recipients: number }> {
  const { access, sql, now, wizard, audience } = await audienceFor(userId, input);
  const errors = validateStep(4, wizard, { now, audience: summaryOf(audience) });
  if (errors.length) throw new WorkspaceAccessError(errors[0]!);
  // Los medios tienen que ser de esta creadora y no estar en NO VENDER (ni colgar de una carpeta que lo esté).
  const media = [...new Set(wizard.messages.flatMap((piece) => piece.vaultIds))];
  if (media.length) {
    const sale = await loadSaleContext(sql, input.creatorId, media);
    if (sale.missing.length) throw new WorkspaceAccessError("Un medio no está en la bóveda de esta creadora.");
    if (sale.sales.some((item) => itemSaleBlocked(item))) throw new WorkspaceAccessError("Un medio está en NO VENDER.");
  }
  const staff = await sql.query<{ display_name: string | null }>("select display_name from staff_profile where user_id = $1", [access.userId]);
  const id = randomUUID();
  await saveWizardDraft(sql, {
    id,
    creatorId: input.creatorId,
    wizard,
    recipients: audience.recipients.map((fan) => ({ fanKey: fan.fanKey, priceCents: wizard.messages[0]?.prices[priceTierOf(fan)] ?? null })),
    createdBy: { id: access.userId, name: staff[0]?.display_name ?? null },
    scheduledAt: wizard.schedule.mode === "fecha" ? wizard.schedule.at : null,
  });
  return { id, recipients: audience.recipients.length };
}

export async function listMassView(userId: string): Promise<{ rows: MassRow[] }> {
  const access = await accessFor(userId);
  const sql = await getSql();
  const rows = await listMassRows(sql, seesAllCreators(access) || access.role === "owner" ? null : access.creatorIds);
  return { rows };
}

async function draftFor(userId: string, id: string) {
  const sql = await getSql();
  const meta = await readDraftMeta(sql, id);
  if (!meta) throw new WorkspaceAccessError("Ese masivo no existe.");
  await assertCampaignCreator(userId, meta.creatorId);
  return { sql, meta };
}

export type TrackingView = MassTracking & { runState: RunState; errors: Array<{ fanKey: string; error: string }>; results: MassResults };

export async function trackingView(userId: string, input: { id: string }): Promise<TrackingView> {
  const { sql, meta } = await draftFor(userId, input.id);
  const [rows, results] = await Promise.all([loadRecipients(sql, input.id), loadMassResults(sql, input.id)]);
  return {
    ...trackingOf(rows.map((row) => row.state)),
    results,
    runState: meta.runState,
    errors: rows.filter((row) => row.state === "fallido" && row.lastError).slice(0, 20).map((row) => ({ fanKey: row.fanKey, error: row.lastError! })),
  };
}

export async function setRunStateView(userId: string, input: { id: string; action: "pausar" | "reanudar" }): Promise<TrackingView> {
  const { sql, meta } = await draftFor(userId, input.id);
  if (input.action !== "pausar" && input.action !== "reanudar") throw new WorkspaceAccessError("Acción no válida.");
  const rows = await loadRecipients(sql, input.id);
  const next = nextRunState(meta.runState, input.action, trackingOf(rows.map((row) => row.state)).pendientes);
  if (!next.ok) throw new WorkspaceAccessError(next.reason);
  await setRunState(sql, input.id, next.state);
  return trackingView(userId, input);
}

/**
 * Lanzar pasa por la compuerta de masivos. Con FANLINK_ENABLE_MASS_SEND apagado no se llama a nada ni se abre sesión.
 * Si la compuerta abre, se enlaza el transporte de mensaje 1:1. Un fan no pasa a enviado sin entrega confirmada.
 */
export async function launchMassView(userId: string, input: { id: string }): Promise<RunnerResult> {
  const { sql, meta } = await draftFor(userId, input.id);
  const rows = await loadRecipients(sql, input.id);
  const env = {
    FANLINK_ENABLE_SEND: process.env.FANLINK_ENABLE_SEND,
    FANLINK_ENABLE_MASS_SEND: process.env.FANLINK_ENABLE_MASS_SEND,
    FANLINK_MASS_TEST_ACCOUNTS: process.env.FANLINK_MASS_TEST_ACCOUNTS,
  };
  const batch = {
    accountId: meta.creatorId,
    env,
    runState: meta.runState,
    recipients: rows.map((row) => ({ fanKey: row.fanKey, state: row.state, priceCents: row.priceCents })),
    isPaused: async () => {
      const current = await readDraftMeta(sql, input.id);
      return current?.runState === "pausado" || current?.runState === "cancelado";
    },
    record: (fanKey: string, state: "pendiente" | "enviado" | "fallido" | "omitido", error: string | null) => recordRecipient(sql, input.id, fanKey, state, error),
  };
  if (!massSendGate(meta.creatorId, env).open) {
    return runMassBatch({ ...batch, deliver: unverifiedTransport });
  }
  const loaded = await loadWizardDraft(sql, input.id);
  if (!loaded) return { status: "bloqueado", reason: "Ese masivo no existe.", attempted: 0 };
  const first = loaded.wizard.messages[0];
  const priced = Boolean(first && (Object.values(first.prices).some((value) => typeof value === "number" && value > 0) || rows.some((row) => row.priceCents && row.priceCents > 0)));
  const cap = massTestLaunchBlock({
    audienceAll: loaded.wizard.audience.all,
    recipients: rows.length,
    priced,
    hasPpv: Boolean(first && first.ppvVaultIds.length > 0),
    maxFans: massTestMaxFans(process.env.FANLINK_MASS_TEST_MAX_FANS),
  });
  if (cap) return { status: "bloqueado", reason: cap, attempted: 0 };
  const { bindLiveMassDeliver } = await import("../../server/of-sessions/send/mass-transport-live.ts");
  const { getOfSessionManager } = await import("@/lib/of-sessions-runtime.server");
  const names = new Map((await loadSmartFans(sql, meta.creatorId)).map((fan) => [fan.fanKey, { name: fan.name ?? null, nickname: fan.nickname ?? null }]));
  const bound = await bindLiveMassDeliver({
    creatorId: meta.creatorId,
    wizard: loaded.wizard,
    sessions: await getOfSessionManager(),
    env: process.env,
    names,
  });
  if (!bound.ok) return { status: "bloqueado", reason: bound.reason, attempted: 0 };
  return runMassBatch({ ...batch, deliver: bound.deliver });
}

export async function listMassReportView(userId: string): Promise<{ rows: MassReportRow[] }> {
  const access = await accessFor(userId);
  const sql = await getSql();
  const rows = await listMassReportRows(sql, seesAllCreators(access) || access.role === "owner" ? null : access.creatorIds);
  return { rows };
}

export async function cancelMassView(userId: string, input: { id: string }): Promise<{ ok: true }> {
  const { sql } = await draftFor(userId, input.id);
  const access = await accessFor(userId);
  const staff = await sql.query<{ display_name: string | null }>("select display_name from staff_profile where user_id = $1", [access.userId]);
  const result = await cancelMassDraft(sql, input.id, { id: access.userId, name: staff[0]?.display_name ?? null });
  if (!result.ok) throw new WorkspaceAccessError(result.reason);
  return { ok: true };
}

export async function copyWizardView(userId: string, input: { id: string }): Promise<{ creatorId: string; wizard: import("@/lib/mass/wizard").MassWizard }> {
  const { sql } = await draftFor(userId, input.id);
  const loaded = await loadWizardDraft(sql, input.id);
  if (!loaded) throw new WorkspaceAccessError("Ese masivo no existe.");
  return { creatorId: loaded.creatorId, wizard: { ...loaded.wizard, name: copyNameOf(loaded.wizard.name) } };
}

// ───────── Mensajes automáticos (fase 1: solo se guardan) ─────────

export async function listAutoView(userId: string): Promise<{ rows: AutoRow[] }> {
  const access = await accessFor(userId);
  const sql = await getSql();
  const rows = await listAutoMessages(sql, seesAllCreators(access) || access.role === "owner" ? null : access.creatorIds);
  return { rows };
}

/** Guarda la plantilla. No activa nada: no hay motor de automáticos. */
export async function saveAutoView(userId: string, input: unknown): Promise<{ id: string }> {
  const auto = normalizeAuto(input);
  const access = await assertCampaignCreator(userId, auto.creatorId);
  const errors = validateAuto(auto);
  if (errors.length) throw new WorkspaceAccessError(errors[0]!);
  const sql = await getSql();
  if (auto.id) {
    const owner = await readAutoCreator(sql, auto.id);
    if (owner && owner !== auto.creatorId) throw new WorkspaceAccessError("Ese automático es de otra creadora.");
  }
  const media = [...new Set(auto.messages.flatMap((piece) => piece.vaultIds))];
  if (media.length) {
    const sale = await loadSaleContext(sql, auto.creatorId, media);
    if (sale.missing.length) throw new WorkspaceAccessError("Un medio no está en la bóveda de esta creadora.");
    if (sale.sales.some((item) => itemSaleBlocked(item))) throw new WorkspaceAccessError("Un medio está en NO VENDER.");
  }
  const staff = await sql.query<{ display_name: string | null }>("select display_name from staff_profile where user_id = $1", [access.userId]);
  const id = auto.id ?? randomUUID();
  await saveAutoMessage(sql, { ...auto, id }, { id: access.userId, name: staff[0]?.display_name ?? null });
  return { id };
}

export async function deleteAutoView(userId: string, input: { id: string }): Promise<{ ok: true }> {
  const sql = await getSql();
  const creatorId = await readAutoCreator(sql, input.id);
  if (!creatorId) throw new WorkspaceAccessError("Ese automático no existe.");
  await assertCampaignCreator(userId, creatorId);
  await deleteAutoMessage(sql, input.id);
  return { ok: true };
}
