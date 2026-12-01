import { canOperateCreator, canSeeAgencyEarnings, WorkspaceAccessError } from "@/lib/access-policy";
import { getSql } from "@/lib/db";
import { accessFor } from "@/lib/smart-runtime.server";
import { getOfSessionManager } from "@/lib/of-sessions-runtime.server";
import { netFetchOf } from "../../server/of-sessions/net/account-net.ts";
import { chatSendGate, type SendAccount } from "../../server/of-sessions/send/gate.ts";
import { signedReadsBlocked, SESSION_EXPIRED_LABEL } from "../../server/of-sessions/sync/session-link.ts";
import { noteAccountBlock } from "../../server/of-sessions/sync/backoff.ts";
import { fanListPath, fetchOfLists, writeFanList, type OfList } from "../../server/of-sessions/sync/fan-lists-api.ts";
import {
  collectPromotionClaimers,
  createOfPromotion,
  fetchOfPromotions,
  finishOfPromotion,
  promotionIsFinished,
  validatePromoCreate,
  type OfPromotion,
  type PromoClaimer,
  type PromoCreateInput,
  type PromoWriteResult,
} from "../../server/of-sessions/sync/of-promotions-api.ts";
import { loadSignRules } from "../../server/of-sessions/sync/of-sign.ts";
import type { Account } from "../../server/of-sessions/types.ts";
import type { SignedChatDeps } from "../../server/of-sessions/sync/of-chat-api.ts";
import type { SessionManager } from "../../server/of-sessions/sessions/session-manager.ts";

export type PromoSettings = {
  autoReactivate: boolean;
  offerExpireDays: number;
  addToList: boolean;
  listId: string | null;
};

export type PromoRowView = {
  creatorId: string;
  creatorName: string;
  promo: OfPromotion;
  revenue: number | null;
  fansWithSpend: number | null;
  claimersLoaded: boolean;
  partialRevenue: boolean;
};

export type PromoListView = {
  creatorId: string | "all";
  sendEnabled: boolean;
  sendReason: string;
  canSeeRevenue: boolean;
  canWrite: boolean;
  reason: string | null;
  notices: string[];
  settings: PromoSettings;
  lists: OfList[];
  rows: PromoRowView[];
  hasMore: boolean;
  nextOffset: number;
  updatedAt: string;
  insights: {
    counted: number;
    windowDays: 365;
    claims: number | null;
    revenue: number | null;
    note: string;
  };
};

export type PromoDetailsView = {
  creatorId: string;
  promo: OfPromotion;
  claimers: PromoClaimer[];
  revenue: number | null;
  fansWithSpend: number;
  partial: boolean;
  reason: string | null;
  canSeeRevenue: boolean;
};

const DEFAULT_SETTINGS: PromoSettings = {
  autoReactivate: false,
  offerExpireDays: 0,
  addToList: false,
  listId: null,
};

const INSIGHT_NOTE = "Los ingresos son la suma del gasto que OnlyFans asocia a cada promoción (filter[promoId]), de hasta 10.000 campañas en los últimos 365 días. No usamos la atribución al último enlace clicado: OnlyFans no la envía en este endpoint.";

function sendAccountOf(account: Account): SendAccount {
  return {
    creatorId: account.creatorId,
    accountId: account.id,
    handle: account.identityHandle,
    userId: account.identityUserId,
    label: account.label,
  };
}

async function assertPromoAccess(userId: string, creatorId: string) {
  const access = await accessFor(userId);
  if (!creatorId || (!canOperateCreator(access, creatorId, "campanas") && access.role !== "owner")) {
    throw new WorkspaceAccessError("No tienes acceso a las promociones de esa creadora.");
  }
  return access;
}

async function visibleCreatorIds(userId: string, requested: string, known: string[]): Promise<string[]> {
  const access = await accessFor(userId);
  if (requested === "all") {
    const ids = known.filter((id) => id && id !== "all" && (access.role === "owner" || canOperateCreator(access, id, "campanas")));
    return ids;
  }
  await assertPromoAccess(userId, requested);
  return [requested];
}

function depsOf(sessions: SessionManager, account: Account): SignedChatDeps {
  return {
    fetch: netFetchOf(sessions, account.id, "api2-lectura"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    accountId: account.id,
    creatorId: account.creatorId,
  };
}

function writeDepsOf(sessions: SessionManager, account: Account): SignedChatDeps {
  return {
    fetch: netFetchOf(sessions, account.id, "api2-envio"),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    accountId: account.id,
    creatorId: account.creatorId,
  };
}

async function accountFor(sessions: SessionManager, creatorId: string): Promise<Account | null> {
  return (await sessions.listAccounts()).find((item) => item.creatorId === creatorId) ?? null;
}

function parseSettings(row: { auto_reactivate: boolean; offer_expire_days: number; add_to_list: boolean; list_id: string | null } | undefined): PromoSettings {
  if (!row) return { ...DEFAULT_SETTINGS };
  const days = Number(row.offer_expire_days);
  return {
    autoReactivate: row.auto_reactivate === true,
    offerExpireDays: Number.isInteger(days) && days >= 0 && days <= 30 ? days : 0,
    addToList: row.add_to_list === true,
    listId: typeof row.list_id === "string" && /^\d{1,18}$/.test(row.list_id) ? row.list_id : null,
  };
}

export async function readPromoSettings(creatorId: string): Promise<PromoSettings> {
  const sql = await getSql();
  const rows = await sql.query<{ auto_reactivate: boolean; offer_expire_days: number; add_to_list: boolean; list_id: string | null }>(
    "select auto_reactivate, offer_expire_days, add_to_list, list_id from profile_promo_settings where creator_id = $1",
    [creatorId],
  ).catch(() => []);
  return parseSettings(rows[0]);
}

export async function writePromoSettingsView(
  userId: string,
  input: { creatorId: string } & Partial<PromoSettings>,
): Promise<PromoSettings> {
  await assertPromoAccess(userId, input.creatorId);
  const current = await readPromoSettings(input.creatorId);
  const next: PromoSettings = {
    autoReactivate: input.autoReactivate ?? current.autoReactivate,
    offerExpireDays: input.offerExpireDays ?? current.offerExpireDays,
    addToList: input.addToList ?? current.addToList,
    listId: input.listId === undefined ? current.listId : input.listId,
  };
  if (!Number.isInteger(next.offerExpireDays) || next.offerExpireDays < 0 || next.offerExpireDays > 30) {
    throw new WorkspaceAccessError("La caducidad de la oferta va de 0 a 30 días.");
  }
  if (next.listId && !/^\d{1,18}$/.test(next.listId)) {
    throw new WorkspaceAccessError("Esa lista no es válida.");
  }
  const sql = await getSql();
  await sql.query(
    `insert into profile_promo_settings (creator_id, auto_reactivate, offer_expire_days, add_to_list, list_id, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (creator_id) do update set
       auto_reactivate = excluded.auto_reactivate,
       offer_expire_days = excluded.offer_expire_days,
       add_to_list = excluded.add_to_list,
       list_id = excluded.list_id,
       updated_at = now()`,
    [input.creatorId, next.autoReactivate, next.offerExpireDays, next.addToList, next.listId],
  );
  return next;
}

async function saveTemplates(creatorId: string, created: OfPromotion[], input: PromoCreateInput): Promise<void> {
  if (created.length === 0) return;
  const sql = await getSql();
  for (const promo of created) {
    const audience = promo.audience === "expired" ? "expired" : promo.audience === "new" ? "new" : input.audience === "expired" ? "expired" : "new";
    await sql.query(
      `insert into profile_promo_template (
         creator_id, of_promo_id, audience, discount, subscribe_days, subscribe_counts, finish_days, free_trial_days, message, created_at
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
       on conflict (creator_id, of_promo_id) do update set
         audience = excluded.audience,
         discount = excluded.discount,
         subscribe_days = excluded.subscribe_days,
         subscribe_counts = excluded.subscribe_counts,
         finish_days = excluded.finish_days,
         free_trial_days = excluded.free_trial_days,
         message = excluded.message`,
      [
        creatorId,
        promo.id,
        audience,
        input.kind === "free_trial" ? 100 : input.discountPercent,
        input.kind === "free_trial" ? (input.freeTrialDays ?? input.subscribeDays) : input.subscribeDays,
        input.offerLimit,
        input.expirationDays,
        input.kind === "free_trial" ? (input.freeTrialDays ?? input.subscribeDays) : null,
        input.message.trim(),
      ],
    );
  }
}

type StoredTemplate = {
  of_promo_id: string;
  audience: string;
  discount: number;
  subscribe_days: number;
  subscribe_counts: number;
  finish_days: number;
  free_trial_days: number | null;
  message: string;
};

async function templateOf(creatorId: string, promoId: string): Promise<StoredTemplate | null> {
  const sql = await getSql();
  const rows = await sql.query<StoredTemplate>(
    "select of_promo_id, audience, discount, subscribe_days, subscribe_counts, finish_days, free_trial_days, message from profile_promo_template where creator_id = $1 and of_promo_id = $2",
    [creatorId, promoId],
  ).catch(() => []);
  return rows[0] ?? null;
}

function createFromTemplate(row: StoredTemplate, expireDays: number): PromoCreateInput {
  const trial = row.discount === 100 || row.free_trial_days != null;
  return {
    audience: row.audience === "expired" ? "expired" : "new",
    kind: trial ? "free_trial" : "discount",
    discountPercent: trial ? 100 : row.discount,
    subscribeDays: row.subscribe_days,
    freeTrialDays: trial ? (row.free_trial_days ?? row.subscribe_days) : undefined,
    offerLimit: row.subscribe_counts,
    expirationDays: expireDays,
    message: row.message,
  };
}

async function maybeReactivate(input: {
  creatorId: string;
  settings: PromoSettings;
  items: OfPromotion[];
  account: Account;
  sessions: SessionManager;
  state: Awaited<ReturnType<SessionManager["readStorageState"]>>;
}): Promise<{ tried: number; wrote: number; reason: string | null }> {
  if (!input.settings.autoReactivate) return { tried: 0, wrote: 0, reason: null };
  const gate = chatSendGate(process.env.FANLINK_ENABLE_SEND);
  if (!gate.allowed) return { tried: 0, wrote: 0, reason: gate.reason };
  const activeKeys = new Set(
    input.items.filter((promo) => !promotionIsFinished(promo)).map((promo) => `${promo.audience}:${promo.kind}:${promo.subscribeDays}:${promo.discountPercent ?? ""}:${promo.message}`),
  );
  let tried = 0;
  let wrote = 0;
  let reason: string | null = null;
  for (const promo of input.items) {
    if (!promotionIsFinished(promo)) continue;
    const stored = await templateOf(input.creatorId, promo.id);
    if (!stored) continue;
    const create = createFromTemplate(stored, input.settings.offerExpireDays);
    const key = `${create.audience}:${create.kind}:${create.subscribeDays}:${create.discountPercent}:${create.message}`;
    if (activeKeys.has(key)) continue;
    tried += 1;
    const result = await createOfPromotion({
      flag: process.env.FANLINK_ENABLE_SEND,
      account: sendAccountOf(input.account),
      state: input.state,
      deps: writeDepsOf(input.sessions, input.account),
      create,
    });
    if (!result.wrote) {
      reason = result.reason;
      break;
    }
    wrote += 1;
    await saveTemplates(input.creatorId, result.created, create);
    for (const row of result.created) {
      activeKeys.add(`${row.audience}:${row.kind}:${row.subscribeDays}:${row.discountPercent ?? create.discountPercent}:${row.message}`);
    }
  }
  return { tried, wrote, reason };
}

async function maybeAddClaimersToList(input: {
  creatorId: string;
  settings: PromoSettings;
  promoId: string;
  claimers: PromoClaimer[];
  account: Account;
  sessions: SessionManager;
  state: Awaited<ReturnType<SessionManager["readStorageState"]>>;
}): Promise<{ added: number; reason: string | null }> {
  if (!input.settings.addToList || !input.settings.listId) return { added: 0, reason: null };
  const gate = chatSendGate(process.env.FANLINK_ENABLE_SEND);
  if (!gate.allowed) return { added: 0, reason: gate.reason };
  const sql = await getSql();
  let added = 0;
  for (const fan of input.claimers) {
    if (!/^\d{1,18}$/.test(fan.fanKey)) continue;
    const already = await sql.query<{ fan_key: string }>(
      "select fan_key from profile_promo_list_added where creator_id = $1 and of_promo_id = $2 and fan_key = $3 and list_id = $4",
      [input.creatorId, input.promoId, fan.fanKey, input.settings.listId],
    ).catch(() => []);
    if (already[0]) continue;
    const written = await writeFanList({
      flag: process.env.FANLINK_ENABLE_SEND,
      allowlist: process.env.FANLINK_SEND_ALLOW_ACCOUNTS,
      account: sendAccountOf(input.account),
      state: input.state,
      deps: writeDepsOf(input.sessions, input.account),
      listId: input.settings.listId,
      fanId: fan.fanKey,
      add: true,
    });
    if (!written.wrote) return { added, reason: written.reason };
    await sql.query(
      `insert into profile_promo_list_added (creator_id, of_promo_id, fan_key, list_id, added_at)
       values ($1,$2,$3,$4, now()) on conflict do nothing`,
      [input.creatorId, input.promoId, fan.fanKey, input.settings.listId],
    );
    added += 1;
  }
  return { added, reason: null };
}

function insightsOf(rows: PromoRowView[], canSeeRevenue: boolean, now = new Date()): PromoListView["insights"] {
  const windowStart = now.getTime() - 365 * 24 * 60 * 60 * 1000;
  const inWindow = rows.filter((row) => {
    if (!row.promo.createdAt) return true;
    const at = new Date(row.promo.createdAt).getTime();
    return !Number.isNaN(at) && at >= windowStart;
  }).slice(0, 10_000);
  const claims = inWindow.reduce((sum, row) => (row.promo.claimsCount == null ? sum : sum + row.promo.claimsCount), 0);
  const anyClaims = inWindow.some((row) => row.promo.claimsCount != null);
  const revenues = inWindow.filter((row) => row.claimersLoaded && row.revenue != null).map((row) => row.revenue!);
  return {
    counted: inWindow.length,
    windowDays: 365,
    claims: anyClaims ? claims : null,
    revenue: canSeeRevenue && revenues.length > 0 ? revenues.reduce((a, b) => a + b, 0) : canSeeRevenue ? (inWindow.every((row) => row.claimersLoaded) && inWindow.length > 0 ? 0 : null) : null,
    note: INSIGHT_NOTE,
  };
}

export async function listProfilePromotionsView(
  userId: string,
  input: { creatorId: string; offset?: number; showFinished?: boolean; includeRevenue?: boolean },
): Promise<PromoListView> {
  const sessions = await getOfSessionManager();
  const accounts = await sessions.listAccounts();
  const known = accounts.flatMap((account) => (account.creatorId ? [account.creatorId] : []));
  const wanted = await visibleCreatorIds(userId, input.creatorId, known);
  const access = await accessFor(userId);
  const canSeeRevenue = canSeeAgencyEarnings(access);
  const gate = chatSendGate(process.env.FANLINK_ENABLE_SEND);
  const showFinished = input.showFinished === true;
  const offset = Number.isInteger(input.offset) && (input.offset ?? 0) >= 0 ? input.offset ?? 0 : 0;

  if (wanted.length === 0) {
    return emptyView(input.creatorId, gate, canSeeRevenue, "No hay creadoras con sesión.");
  }

  const notices: string[] = [];
  const rows: PromoRowView[] = [];
  let reason: string | null = null;
  let hasMore = false;
  let nextOffset = offset;
  let settings = { ...DEFAULT_SETTINGS };
  let lists: OfList[] = [];
  const rules = await loadSignRules(fetch, Date.now()).catch(() => undefined);

  const targets = input.creatorId === "all" ? wanted : wanted.slice(0, 1);
  for (const creatorId of targets) {
    const account = await accountFor(sessions, creatorId);
    if (!account) {
      notices.push(`${creatorId}: sin cuenta de OnlyFans.`);
      continue;
    }
    if (signedReadsBlocked(account)) {
      notices.push(`${creatorId}: ${SESSION_EXPIRED_LABEL}`);
      reason = reason ?? SESSION_EXPIRED_LABEL;
      continue;
    }
    let state;
    try {
      state = await sessions.readStorageState(account.id);
    } catch {
      notices.push(`${creatorId}: la sesión no está lista.`);
      continue;
    }
    const deps = { ...depsOf(sessions, account), rules };
    const epoch = sessions.sessionGeneration(account.id);
    const page = await fetchOfPromotions(state, deps, input.creatorId === "all" ? 0 : offset);
    if (page.status === 401) {
      sessions.noteApiSessionRejected(account.id, epoch);
      notices.push(`${creatorId}: ${SESSION_EXPIRED_LABEL}`);
      reason = reason ?? SESSION_EXPIRED_LABEL;
      continue;
    }
    if (page.status === 429) {
      noteAccountBlock(account.id, "429");
      reason = page.reason;
      break;
    }
    if (!page.ok) {
      reason = page.reason;
      continue;
    }
    settings = await readPromoSettings(creatorId);
    if (input.creatorId !== "all") {
      const ofLists = await fetchOfLists(state, deps);
      if (ofLists.ok) lists = ofLists.lists;
      const reactivated = await maybeReactivate({ creatorId, settings, items: page.items, account, sessions, state });
      if (reactivated.wrote > 0) {
        const again = await fetchOfPromotions(state, deps, offset);
        if (again.ok) {
          page.items = again.items;
          page.hasMore = again.hasMore;
          page.nextOffset = again.nextOffset;
        }
      } else if (reactivated.reason && settings.autoReactivate) {
        notices.push(reactivated.reason);
      }
    }
    const visible = showFinished ? page.items : page.items.filter((promo) => !promotionIsFinished(promo));
    for (const promo of visible) {
      const row: PromoRowView = {
        creatorId,
        creatorName: account.label || account.identityName || account.identityHandle || creatorId,
        promo,
        revenue: null,
        fansWithSpend: null,
        claimersLoaded: false,
        partialRevenue: false,
      };
      if (input.includeRevenue && canSeeRevenue) {
        const claimers = await collectPromotionClaimers(state, deps, promo.id);
        if (claimers.ok) {
          row.revenue = claimers.revenue;
          row.fansWithSpend = claimers.list.length;
          row.claimersLoaded = true;
          row.partialRevenue = claimers.partial;
          if (settings.addToList && settings.listId) {
            const added = await maybeAddClaimersToList({ creatorId, settings, promoId: promo.id, claimers: claimers.list, account, sessions, state });
            if (added.reason) notices.push(added.reason);
          }
        }
      }
      rows.push(row);
    }
    hasMore = page.hasMore;
    nextOffset = page.nextOffset;
    if (input.creatorId !== "all") break;
  }

  return {
    creatorId: input.creatorId === "all" ? "all" : (targets[0] ?? input.creatorId),
    sendEnabled: gate.allowed,
    sendReason: gate.allowed ? "" : gate.reason,
    canSeeRevenue,
    canWrite: gate.allowed,
    reason,
    notices,
    settings: input.creatorId === "all" ? DEFAULT_SETTINGS : settings,
    lists,
    rows,
    hasMore,
    nextOffset,
    updatedAt: new Date().toISOString(),
    insights: insightsOf(rows, canSeeRevenue),
  };
}

function emptyView(creatorId: string, gate: { allowed: boolean; reason: string }, canSeeRevenue: boolean, reason: string): PromoListView {
  return {
    creatorId,
    sendEnabled: gate.allowed,
    sendReason: gate.allowed ? "" : gate.reason,
    canSeeRevenue,
    canWrite: gate.allowed,
    reason,
    notices: [],
    settings: DEFAULT_SETTINGS,
    lists: [],
    rows: [],
    hasMore: false,
    nextOffset: 0,
    updatedAt: new Date().toISOString(),
    insights: { counted: 0, windowDays: 365, claims: null, revenue: null, note: INSIGHT_NOTE },
  };
}

export async function profilePromoDetailsView(
  userId: string,
  input: { creatorId: string; promoId: string },
): Promise<PromoDetailsView> {
  await assertPromoAccess(userId, input.creatorId);
  const access = await accessFor(userId);
  const canSee = canSeeAgencyEarnings(access);
  const sessions = await getOfSessionManager();
  const account = await accountFor(sessions, input.creatorId);
  if (!account) return { creatorId: input.creatorId, promo: missingPromo(input.promoId), claimers: [], revenue: null, fansWithSpend: 0, partial: false, reason: "Sin datos", canSeeRevenue: canSee };
  if (signedReadsBlocked(account)) {
    return { creatorId: input.creatorId, promo: missingPromo(input.promoId), claimers: [], revenue: null, fansWithSpend: 0, partial: false, reason: SESSION_EXPIRED_LABEL, canSeeRevenue: canSee };
  }
  const state = await sessions.readStorageState(account.id);
  const deps = depsOf(sessions, account);
  const list = await fetchOfPromotions(state, deps, 0);
  const promo = findPromo(list.items, input.promoId);
  const claimers = await collectPromotionClaimers(state, deps, input.promoId);
  if (claimers.ok) {
    const settings = await readPromoSettings(input.creatorId);
    await maybeAddClaimersToList({ creatorId: input.creatorId, settings, promoId: input.promoId, claimers: claimers.list, account, sessions, state });
  }
  return {
    creatorId: input.creatorId,
    promo: promo ?? missingPromo(input.promoId),
    claimers: claimers.ok ? claimers.list : [],
    revenue: canSee ? claimers.revenue : null,
    fansWithSpend: claimers.ok ? claimers.list.filter((fan) => (fan.totalSpend ?? 0) > 0).length : 0,
    partial: claimers.partial,
    reason: claimers.ok ? (promo ? null : "No está en la página actual de promociones.") : claimers.reason,
    canSeeRevenue: canSee,
  };
}

function missingPromo(id: string): OfPromotion {
  return {
    id,
    message: "",
    rawMessage: "",
    audience: "unknown",
    kind: "unknown",
    price: null,
    discountPercent: null,
    subscribeDays: null,
    subscribeCounts: null,
    claimsCount: null,
    canClaim: null,
    hasRelatedPromo: false,
    isFinished: false,
    createdAt: null,
    finishedAt: null,
  };
}

function findPromo(items: OfPromotion[], id: string): OfPromotion | null {
  return items.find((item) => item.id === id) ?? null;
}

export async function createProfilePromoView(userId: string, input: { creatorId: string; create: PromoCreateInput }): Promise<{ ok: boolean; reason: string | null; created: OfPromotion[] }> {
  await assertPromoAccess(userId, input.creatorId);
  const built = validatePromoCreate(input.create);
  if (!built.ok) return { ok: false, reason: built.reason, created: [] };
  const sessions = await getOfSessionManager();
  const account = await accountFor(sessions, input.creatorId);
  if (!account) return { ok: false, reason: "Sin datos", created: [] };
  const state = await sessions.readStorageState(account.id);
  const result = await createOfPromotion({
    flag: process.env.FANLINK_ENABLE_SEND,
    account: sendAccountOf(account),
    state,
    deps: writeDepsOf(sessions, account),
    create: input.create,
  });
  if (result.wrote) await saveTemplates(input.creatorId, result.created, input.create);
  return { ok: result.ok, reason: result.reason, created: result.created };
}

export async function finishProfilePromoView(userId: string, input: { creatorId: string; promoId: string }): Promise<PromoWriteResult> {
  await assertPromoAccess(userId, input.creatorId);
  const sessions = await getOfSessionManager();
  const account = await accountFor(sessions, input.creatorId);
  if (!account) return { ok: false, wrote: false, reason: "Sin datos", status: null, created: [] };
  const state = await sessions.readStorageState(account.id);
  return finishOfPromotion({
    flag: process.env.FANLINK_ENABLE_SEND,
    account: sendAccountOf(account),
    state,
    deps: writeDepsOf(sessions, account),
    promoId: input.promoId,
  });
}

