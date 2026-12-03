import { chatSendGate, type SendAccount } from "../send/gate.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import { sessionForApi, signedHeaders, type SignedChatDeps } from "./of-chat-api.ts";
import { loadSignRules } from "./of-sign.ts";
import {
  CLAIMER_PAGE_CAP,
  CREATE_PROMOTIONS_PATH,
  parseClaimersPage,
  parseCreatedPromotions,
  parsePromotionsPage,
  promotionClaimersPath,
  promotionFinishPath,
  promotionsPath,
  sumClaimerRevenue,
  validatePromoCreate,
  type OfPromotion,
  type PromoClaimer,
  type PromoClaimersResult,
  type PromoCreateInput,
  type PromoListResult,
  type PromoWriteResult,
} from "../../../src/lib/profile-promotions-model.ts";

export {
  CLAIMER_PAGE_CAP,
  CREATE_PROMOTIONS_PATH,
  DISCOUNT_PERCENTS,
  PROMO_LIST_CAP,
  PROMOTIONS_PAGE,
  parseAudience,
  parseClaimer,
  parseClaimersPage,
  parseCreatedPromotions,
  parseKind,
  parsePromotion,
  parsePromotionsPage,
  promotionClaimersPath,
  promotionFinishPath,
  promotionIsFinished,
  promotionsPath,
  sumClaimerRevenue,
  validatePromoCreate,
} from "../../../src/lib/profile-promotions-model.ts";

export type {
  OfPromotion,
  PromoAudience,
  PromoClaimer,
  PromoClaimersResult,
  PromoCreateInput,
  PromoKind,
  PromoListResult,
  PromoWriteResult,
} from "../../../src/lib/profile-promotions-model.ts";

/**
 * Lecturas y escrituras firmadas de promociones de perfil.
 * GET /api2/v2/promotions y GET /api2/v2/subscriptions/subscribers?filter[promoId]=
 * POST /api2/v2/promotions y POST /api2/v2/promotions/{id}/finish (candado FANLINK_ENABLE_SEND).
 */

type CallResult = { ok: boolean; status: number | null; body: unknown; reason: string | null };

async function call(
  state: StorageStateFile,
  deps: SignedChatDeps,
  path: string,
  method: "GET" | "POST" | "DELETE",
  body: Record<string, unknown> | null = null,
): Promise<CallResult> {
  const auth = sessionForApi(state, deps.now());
  if ("reason" in auth) return { ok: false, status: null, body: null, reason: "La sesión de OnlyFans no está lista." };
  const rules = deps.rules ?? await loadSignRules(deps.fetch, deps.now());
  if (deps.accountId && deps.sleep) await awaitAccountGap(deps.accountId, deps.now, deps.sleep, deps.minGapMs ?? REQUEST_GAP_MS);
  const headers: Record<string, string> = { ...signedHeaders(rules, path, auth, deps.now()) };
  if (body) headers["content-type"] = "application/json";
  const response = await deps.fetch(`https://onlyfans.com${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (response.status === 401) return { ok: false, status: 401, body: data, reason: "OnlyFans ha rechazado la sesión. Pulsa Reconectar." };
  if (response.status === 400) return { ok: false, status: 400, body: data, reason: "OnlyFans rechazó la petición." };
  if (response.status === 429) return { ok: false, status: 429, body: data, reason: "OnlyFans pide esperar. Inténtalo en unos minutos." };
  if (!response.ok) return { ok: false, status: response.status, body: data, reason: `OnlyFans respondió ${response.status}.` };
  return { ok: true, status: response.status, body: data, reason: null };
}

export async function fetchOfPromotions(
  state: StorageStateFile,
  deps: SignedChatDeps,
  offset = 0,
): Promise<PromoListResult> {
  const path = promotionsPath(offset);
  if (!path) return { ok: false, reason: "La página no es válida.", status: null, items: [], hasMore: false, nextOffset: offset };
  const page = await call(state, deps, path, "GET");
  if (!page.ok) return { ok: false, reason: page.reason, status: page.status, items: [], hasMore: false, nextOffset: offset };
  const parsed = parsePromotionsPage(page.body, offset);
  return { ok: true, reason: null, status: page.status, items: parsed.items, hasMore: parsed.hasMore, nextOffset: parsed.nextOffset };
}

export async function fetchPromotionClaimers(
  state: StorageStateFile,
  deps: SignedChatDeps,
  promoId: string,
  offset = 0,
): Promise<PromoClaimersResult> {
  const path = promotionClaimersPath(promoId, offset);
  if (!path) return { ok: false, reason: "Esa promoción no es válida.", status: null, list: [], hasMore: false, revenue: null, fansWithSpend: 0, partial: false };
  const page = await call(state, deps, path, "GET");
  if (!page.ok) return { ok: false, reason: page.reason, status: page.status, list: [], hasMore: false, revenue: null, fansWithSpend: 0, partial: false };
  const parsed = parseClaimersPage(page.body);
  const totals = sumClaimerRevenue(parsed.list);
  return {
    ok: true,
    reason: null,
    status: page.status,
    list: parsed.list,
    hasMore: parsed.hasMore,
    revenue: totals.revenue,
    fansWithSpend: totals.fansWithSpend,
    partial: parsed.hasMore,
  };
}

/** Recorre páginas de reclamos con el hueco de la cuenta. Se corta en CLAIMER_PAGE_CAP. */
export async function collectPromotionClaimers(
  state: StorageStateFile,
  deps: SignedChatDeps,
  promoId: string,
): Promise<PromoClaimersResult> {
  const all: PromoClaimer[] = [];
  let offset = 0;
  let pages = 0;
  let hasMore = true;
  let status: number | null = null;
  while (hasMore && pages < CLAIMER_PAGE_CAP) {
    const page = await fetchPromotionClaimers(state, deps, promoId, offset);
    status = page.status;
    if (!page.ok) {
      if (all.length === 0) return page;
      const totals = sumClaimerRevenue(all);
      return { ok: true, reason: page.reason, status, list: all, hasMore: true, revenue: totals.revenue, fansWithSpend: totals.fansWithSpend, partial: true };
    }
    all.push(...page.list.filter((fan) => !all.some((row) => row.fanKey === fan.fanKey)));
    hasMore = page.hasMore && page.list.length > 0;
    offset += page.list.length;
    pages += 1;
    if (!hasMore) break;
  }
  const totals = sumClaimerRevenue(all);
  return {
    ok: true,
    reason: null,
    status,
    list: all,
    hasMore,
    revenue: totals.revenue,
    fansWithSpend: totals.fansWithSpend,
    partial: hasMore,
  };
}

export async function createOfPromotion(input: {
  flag: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  create: PromoCreateInput;
}): Promise<PromoWriteResult> {
  const gate = chatSendGate(input.flag);
  if (!gate.allowed) return { ok: false, wrote: false, reason: gate.reason, status: null, created: [] };
  const built = validatePromoCreate(input.create);
  if (!built.ok) return { ok: false, wrote: false, reason: built.reason, status: null, created: [] };
  const page = await call(input.state, input.deps, CREATE_PROMOTIONS_PATH, "POST", built.body);
  if (!page.ok) return { ok: false, wrote: false, reason: page.reason, status: page.status, created: [] };
  const created = parseCreatedPromotions(page.body);
  return { ok: true, wrote: true, reason: null, status: page.status, created };
}

export async function finishOfPromotion(input: {
  flag: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  promoId: string;
}): Promise<PromoWriteResult> {
  const gate = chatSendGate(input.flag);
  if (!gate.allowed) return { ok: false, wrote: false, reason: gate.reason, status: null, created: [] };
  const path = promotionFinishPath(input.promoId);
  if (!path) return { ok: false, wrote: false, reason: "Esa promoción no es válida.", status: null, created: [] };
  const page = await call(input.state, input.deps, path, "POST");
  if (!page.ok) return { ok: false, wrote: false, reason: page.reason, status: page.status, created: [] };
  return { ok: true, wrote: true, reason: null, status: page.status, created: [] };
}

