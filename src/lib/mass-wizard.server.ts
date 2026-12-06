import { createHash, randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { canManageOfSessions, hasPerm, seesAllCreators, WorkspaceAccessError, type TeamAccess } from "@/lib/access-policy";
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
  checkLaunchConfirm,
  openLaunchConfirm,
  readDraftMeta,
  readLaunchLock,
  resolveCheckRecipient,
  saveWizardDraft,
  takeLaunchConfirm,
  setRunState,
  type MassResults,
} from "../../server/of-sessions/campaigns/mass-wizard-store.ts";
import { deleteAutoMessage, listAutoMessages, readAutoCreator, saveAutoMessage, type AutoRow } from "../../server/of-sessions/campaigns/auto-message-store.ts";
import { normalizeAuto, validateAuto } from "@/lib/mass/auto";
import { missingVaultMediaError } from "./mass/media-pick.ts";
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
import { launchNote, plainReason } from "@/lib/mass/runner";
import { bindWizardMassDeliver, LAUNCH_GRACE_MS, massDryRunForced, massPreflight, runMassLaunch, settleOrDetach, type LaunchEnv, type LaunchOutcome } from "../../server/of-sessions/campaigns/mass-launch.ts";
import { copyNameOf, type MassReportRow } from "@/lib/mass/report";
import { unsendMassDraft, type MassUnsendResult } from "../../server/of-sessions/campaigns/mass-unsend.ts";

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
    if (sale.missing.length) throw new WorkspaceAccessError(missingVaultMediaError(sale.missing));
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

/** Lista e informe de masivos: solo la dueña o quien tenga el permiso «campanas» (comprobado en el servidor). */
function assertCampaignsPerm(access: TeamAccess): void {
  if (access.role !== "owner" && !hasPerm(access, "campanas")) throw new WorkspaceAccessError("No tienes acceso a los masivos.");
}

export async function listMassView(userId: string): Promise<{ rows: MassRow[] }> {
  const access = await accessFor(userId);
  assertCampaignsPerm(access);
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

export type CheckRow = { fanKey: string; label: string; error: string | null };

export type TrackingView = MassTracking & {
  runState: RunState;
  errors: Array<{ fanKey: string; error: string }>;
  checks: CheckRow[];
  results: MassResults;
  /** Si hay candado vivo, hasta cuándo (tras una caída, como mucho 10 minutos). */
  lockUntil: string | null;
};

export async function trackingView(userId: string, input: { id: string }): Promise<TrackingView> {
  const { sql, meta } = await draftFor(userId, input.id);
  const [rows, results, lock, fans] = await Promise.all([
    loadRecipients(sql, input.id),
    loadMassResults(sql, input.id),
    readLaunchLock(sql, input.id),
    loadSmartFans(sql, meta.creatorId),
  ]);
  const labels = new Map(fans.map((fan) => [fan.fanKey, fan.nickname?.trim() || fan.name?.trim() || fan.fanKey]));
  return {
    ...trackingOf(rows.map((row) => row.state)),
    results,
    runState: meta.runState,
    lockUntil: lock.until,
    errors: rows.filter((row) => row.state === "fallido" && row.lastError).slice(0, 20).map((row) => ({ fanKey: row.fanKey, error: row.lastError! })),
    checks: rows.filter((row) => row.state === "comprobar").map((row) => ({ fanKey: row.fanKey, label: labels.get(row.fanKey) ?? row.fanKey, error: row.lastError })),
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

function launchEnv(): LaunchEnv {
  return {
    FANLINK_ENABLE_SEND: process.env.FANLINK_ENABLE_SEND,
    FANLINK_ENABLE_MASS_SEND: process.env.FANLINK_ENABLE_MASS_SEND,
    FANLINK_MASS_TEST_ACCOUNTS: process.env.FANLINK_MASS_TEST_ACCOUNTS,
    FANLINK_MASS_TEST_MAX_FANS: process.env.FANLINK_MASS_TEST_MAX_FANS,
    FANLINK_MASS_DRY_RUN: process.env.FANLINK_MASS_DRY_RUN,
  };
}

const LAUNCH_DENIED = "Solo la dueña o un admin pueden enviar un masivo.";
export const PREPARE_CONFIRM_DENIED = "Solo la dueña o un admin pueden preparar o confirmar el envío de un masivo.";
export const RESOLVE_DENIED = "Solo la dueña o un admin pueden marcar si le llegó o no.";
export const NO_SALIO_NEEDS_CONFIRM = "Confirma que no le llegó: si no le llegó, se le podrá volver a escribir en otro masivo. Si le llegó, marca Salió.";

/** Lanzar un masivo (o marcar Salió/No salió): solo la dueña o un admin, y con acceso a esa creadora. */
async function launcherFor(userId: string, id: string, denied = LAUNCH_DENIED) {
  const { sql, meta } = await draftFor(userId, id);
  const access = await accessFor(userId);
  if (!canManageOfSessions(access)) throw new WorkspaceAccessError(denied);
  return { sql, meta, access };
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const NAME_HINT = "En cada fan, {name} se sustituye por su apodo o su nombre.";

export type LaunchPrompt = {
  /** Código de un solo uso para el paso 2 («Sí, enviar»). «Probar sin enviar» no lo gasta. */
  token: string | null;
  expiresAt: string | null;
  fans: number;
  /** Texto del primer mensaje, con {name} resuelto en el primer fan (o la plantilla si no hay). */
  text: string;
  /** Cómo se rellena {name}. */
  nameHint: string;
  /** Por qué no saldría ahora, en español llano. Null si saldría. */
  blocked: string | null;
  /** El servidor solo deja la prueba sin enviar (todo lo que no sea FANLINK_MASS_DRY_RUN=false). */
  dryRunOnly: boolean;
  /** Candado vivo hasta esta hora (caída o envío en curso). */
  lockUntil: string | null;
};

/**
 * Paso 1 de «Enviar ahora»: comprueba todo sin enviar y guarda un código de 2 minutos (solo su hash).
 * La pantalla enseña el resumen y pide confirmar. Sin el paso 2 no sale nada.
 */
export async function prepareMassLaunchView(userId: string, input: { id: string }): Promise<LaunchPrompt> {
  const { sql, access } = await launcherFor(userId, input.id, PREPARE_CONFIRM_DENIED);
  const env = launchEnv();
  const pre = await massPreflight(sql, input.id, env);
  if (!pre) throw new WorkspaceAccessError("Ese masivo no existe.");
  const token = randomUUID();
  const expiresAt = await openLaunchConfirm(sql, input.id, access.userId, hashToken(token));
  const reason = pre.gateReason ?? pre.block;
  const names = new Map((await loadSmartFans(sql, pre.creatorId)).map((fan) => [fan.fanKey, { name: fan.name ?? null, nickname: fan.nickname ?? null }]));
  const first = pre.pending[0];
  const body = (pre.wizard.messages[0]?.body ?? "").slice(0, 500);
  const text = first ? fillMassName(body, names.get(first.fanKey) ?? { name: null, nickname: null }) : body;
  const lock = await readLaunchLock(sql, input.id);
  return {
    token,
    expiresAt,
    fans: pre.pending.length,
    text,
    nameHint: NAME_HINT,
    blocked: reason ? plainReason(reason) : null,
    dryRunOnly: massDryRunForced(env),
    lockUntil: lock.until,
  };
}

export const LAUNCH_STARTED_NOTE = "El masivo ha empezado a enviarse y sigue en segundo plano. Aquí abajo ves cuántos van; no hace falta quedarse en la pantalla ni volver a lanzarlo. Si en un minuto no sube el número de enviados, pulsa «Enviar ahora» otra vez: te dirá el motivo.";

export type LaunchReply = { outcome: LaunchOutcome | { status: "iniciado" }; note: string; who: string[]; sample: string | null };

/**
 * Paso 2: el código vale una vez, para la misma persona y 2 minutos. «prueba» no envía nada y dice a quién iría.
 * «real» pasa por la compuerta, los bloqueos de la prueba y el candado del borrador.
 */
export async function confirmMassLaunchView(userId: string, input: { id: string; token: string; mode: "prueba" | "real" }): Promise<LaunchReply> {
  const { sql, access } = await launcherFor(userId, input.id, PREPARE_CONFIRM_DENIED);
  if (input.mode !== "prueba" && input.mode !== "real") throw new WorkspaceAccessError("Acción no válida.");
  if (typeof input.token !== "string") throw new WorkspaceAccessError("La confirmación ha caducado. Pulsa «Enviar ahora» otra vez.");
  const hash = hashToken(input.token);
  // «Probar sin enviar» no gasta el código: después se puede pulsar «Sí, enviar» con el mismo.
  const ok = input.mode === "prueba"
    ? await checkLaunchConfirm(sql, input.id, access.userId, hash)
    : await takeLaunchConfirm(sql, input.id, access.userId, hash);
  if (!ok) throw new WorkspaceAccessError("La confirmación ha caducado. Pulsa «Enviar ahora» otra vez.");
  const env = launchEnv();
  const work = runMassLaunch(sql, {
    draftId: input.id,
    actorId: access.userId,
    env,
    mode: input.mode,
    names: async (creatorId) => new Map((await loadSmartFans(sql, creatorId)).map((fan) => [fan.fanKey, { name: fan.name ?? null, nickname: fan.nickname ?? null }])),
    // Solo con la compuerta abierta se carga el transporte firmado (y con él la red).
    // La lista de prueba es el UUID de la sesión (account.id), no el creatorId del CRM.
    bind: ({ creatorId, accountId, wizard, names }) => bindWizardMassDeliver({ creatorId, accountId, wizard, names }, env),
    log: (line) => console.info(line),
  });
  // «prueba» acaba al momento. «real» a muchos fans puede durar horas: tras unos segundos sigue solo en el servidor.
  const settled = input.mode === "real"
    ? await settleOrDetach(work, LAUNCH_GRACE_MS, (error) => {
        console.error(`[fanlink:masivo] lanzamiento borrador=${input.id} falló en segundo plano: ${error instanceof Error ? error.message : "error"}`);
      })
    : { done: true as const, value: await work };
  if (!settled.done) return { outcome: { status: "iniciado" }, note: LAUNCH_STARTED_NOTE, who: [], sample: null };
  const outcome = settled.value;
  return {
    outcome,
    note: launchNote(outcome),
    who: outcome.status === "simulado" ? outcome.who : [],
    sample: outcome.status === "simulado" ? outcome.text || null : null,
  };
}

/** «Salió» / «No salió» en un fan por comprobar. Solo la dueña o un admin. «No salió» libera el tope y exige confirmed: true. */
export async function resolveCheckView(userId: string, input: { id: string; fanKey: string; action: "salio" | "no-salio"; confirmed?: boolean }): Promise<TrackingView> {
  const { sql } = await launcherFor(userId, input.id, RESOLVE_DENIED);
  if (input.action === "no-salio" && input.confirmed !== true) throw new WorkspaceAccessError(NO_SALIO_NEEDS_CONFIRM);
  const result = await resolveCheckRecipient(sql, { draftId: input.id, fanKey: input.fanKey, action: input.action });
  if (!result.ok) throw new WorkspaceAccessError(result.reason);
  return trackingView(userId, { id: input.id });
}

export async function listMassReportView(userId: string): Promise<{ rows: MassReportRow[] }> {
  const access = await accessFor(userId);
  assertCampaignsPerm(access);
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

export const UNSEND_DENIED = "Solo la dueña o un admin pueden anular un masivo en OnlyFans.";

/**
 * «Anular envío»: retira en OnlyFans los mensajes ya enviados de este masivo (fan a fan, ruta de anular del chat).
 * Si quedan pendientes, para antes la cola del CRM como «Cancelar». Solo cuenta como anulado lo que OnlyFans confirma.
 */
export async function unsendMassView(userId: string, input: { id: string; confirmed?: boolean }): Promise<MassUnsendResult> {
  const { sql, meta, access } = await launcherFor(userId, input.id, UNSEND_DENIED);
  if (input.confirmed !== true) throw new WorkspaceAccessError("Confirma antes de anular.");
  const staff = await sql.query<{ display_name: string | null }>("select display_name from staff_profile where user_id = $1", [access.userId]);
  const by = { id: access.userId, name: staff[0]?.display_name ?? null };
  const { massUnsendWriter } = await import("@/lib/of-sessions-runtime.server");
  const writer = await massUnsendWriter(meta.creatorId);
  return unsendMassDraft(sql, {
    draftId: input.id,
    by,
    unsend: writer.ok ? writer.unsend : null,
    closedReason: writer.ok ? null : writer.reason,
    afterUnsent: writer.ok ? ({ messageId }) => writer.markChat(messageId, by.id, by.name ?? "un empleado") : undefined,
  });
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
    if (sale.missing.length) throw new WorkspaceAccessError(missingVaultMediaError(sale.missing));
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
