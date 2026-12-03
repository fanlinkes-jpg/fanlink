import { chatSendGate, type SendAccount } from "../send/gate.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { awaitAccountGap, REQUEST_GAP_MS } from "./api-list-pace.ts";
import { sessionForApi, signedHeaders, type SignedChatDeps } from "./of-chat-api.ts";
import { loadSignRules } from "./of-sign.ts";
import {
  listFromBody,
  ofId,
  parseCampaign,
  parseChart,
  parseClaimer,
  parseTrial,
  mergeStatsIntoLink,
  type CreateCampaignInput,
  type CreateTrialInput,
  type GrowthChartSeries,
  type GrowthClaimer,
  type GrowthLink,
  type GrowthLinkMeta,
} from "../../../src/lib/trial-links.ts";

/**
 * Enlaces de prueba y de seguimiento de OnlyFans (módulo 616150 del catálogo OF Manager).
 * - GET    /api2/v2/trials?limit&offset
 * - POST   /api2/v2/trials                         cuerpo {trialLinkName, subscribeDays, subscribeCounts, expireDays?}
 * - PUT    /api2/v2/trials/{id}                    desactiva (sin cuerpo)
 * - DELETE /api2/v2/trials/{id}
 * - GET    /api2/v2/trials/stats?startDate&endDate&limit&offset
 * - GET    /api2/v2/trials/chart?startDate&endDate&stats=1
 * - GET    /api2/v2/trials/share-access
 * - POST   /api2/v2/trials/share-access            cuerpo {trialId, userId}
 * - GET    /api2/v2/campaigns?limit&offset&pagination=1&stats=true&with_deleted=1
 * - POST   /api2/v2/campaigns                      cuerpo {name, campaignCode?}
 * - DELETE /api2/v2/campaigns/{id}
 * - GET    /api2/v2/campaigns/{id}/claimers
 * - GET    /api2/v2/campaigns/chart
 * - GET    /api2/v2/campaigns/share-access
 * - GET    /api2/v2/subscriptions/subscribers?filter[trial_id]=  reclamos de un trial
 * Crear, desactivar, borrar y compartir solo salen con FANLINK_ENABLE_SEND.
 */

export const TRIAL_PAGE = 100;
export const CAMPAIGN_PAGE = 100;
export const CLAIMER_PAGE = 20;
const TRIAL_PAGE_CAP = 20;
const CAMPAIGN_PAGE_CAP = 50;
const CLAIMER_PAGE_CAP = 50;

export function trialsPath(offset: number, limit = TRIAL_PAGE): string {
  return `/api2/v2/trials?limit=${limit}&offset=${offset}`;
}

export function campaignsPath(offset: number, limit = CAMPAIGN_PAGE, withDeleted = true): string {
  const deleted = withDeleted ? "&with_deleted=1&sorting_deleted=0" : "";
  return `/api2/v2/campaigns?limit=${limit}&offset=${offset}&pagination=1&stats=true${deleted}`;
}

export function trialsStatsPath(start: string, end: string, offset = 0, limit = TRIAL_PAGE): string {
  return `/api2/v2/trials/stats?startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}&limit=${limit}&offset=${offset}`;
}

export function trialsChartPath(start: string, end: string): string {
  return `/api2/v2/trials/chart?startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}&stats=1`;
}

export function campaignsChartPath(start: string, end: string): string {
  return `/api2/v2/campaigns/chart?filter[clicks]=clicks&filter[claims]=claims&startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}`;
}

export function trialClaimersPath(trialId: string, offset: number): string {
  return `/api2/v2/subscriptions/subscribers?limit=${CLAIMER_PAGE}&offset=${offset}&format=infinite&filter[trial_id]=${encodeURIComponent(trialId)}`;
}

export function campaignClaimersPath(campaignId: string, offset: number): string {
  const more = offset > 0 ? "true" : "false";
  return `/api2/v2/campaigns/${encodeURIComponent(campaignId)}/claimers?more=${more}&limit=${CLAIMER_PAGE}&offset=${offset}`;
}

export type OfCallResult = { ok: boolean; status: number | null; body: unknown; reason: string | null };

export async function ofJson(
  state: StorageStateFile,
  deps: SignedChatDeps,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body: Record<string, unknown> | null = null,
): Promise<OfCallResult> {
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
  if (response.status === 400) return { ok: false, status: 400, body: data, reason: "OnlyFans rechazó la firma o los datos." };
  if (response.status === 429) return { ok: false, status: 429, body: data, reason: "OnlyFans pide esperar. Inténtalo en unos minutos." };
  if (!response.ok) return { ok: false, status: response.status, body: data, reason: publicReason(data, `OnlyFans respondió ${response.status}.`) };
  return { ok: true, status: response.status, body: data, reason: null };
}

function publicReason(data: unknown, fallback: string): string {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const row = data as Record<string, unknown>;
    for (const key of ["error", "message", "msg"]) {
      if (typeof row[key] === "string" && row[key].trim()) return row[key].trim().slice(0, 180);
    }
  }
  return fallback;
}

async function readPages(
  state: StorageStateFile,
  deps: SignedChatDeps,
  pathAt: (offset: number) => string,
  pageCap: number,
  pageSize: number,
): Promise<{ ok: boolean; rows: unknown[]; reason: string | null }> {
  const rows: unknown[] = [];
  let offset = 0;
  for (let page = 0; page < pageCap; page += 1) {
    const read = await ofJson(state, deps, pathAt(offset), "GET");
    if (!read.ok) return { ok: false, rows, reason: read.reason };
    const listed = listFromBody(read.body);
    rows.push(...listed.rows);
    if (!listed.hasMore || listed.rows.length === 0) return { ok: true, rows, reason: null };
    offset += listed.rows.length || pageSize;
  }
  return { ok: true, rows, reason: null };
}

export function parseTrialList(rows: unknown[], handle: string | null, metaOf?: (id: string) => GrowthLinkMeta | null): GrowthLink[] {
  const out: GrowthLink[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const link = parseTrial(row, handle, metaOf?.(ofId((row as { id?: unknown })?.id) ?? "") ?? null);
    if (!link || seen.has(link.id)) continue;
    seen.add(link.id);
    out.push(link);
  }
  return out;
}

export function parseCampaignList(rows: unknown[], handle: string | null, metaOf?: (id: string) => GrowthLinkMeta | null): GrowthLink[] {
  const out: GrowthLink[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = row && typeof row === "object" && !Array.isArray(row) ? ofId((row as Record<string, unknown>).id) : null;
    const link = parseCampaign(row, handle, id ? metaOf?.(id) ?? null : null);
    if (!link || seen.has(link.id)) continue;
    seen.add(link.id);
    out.push(link);
  }
  return out;
}

export async function fetchTrialLinks(
  state: StorageStateFile,
  deps: SignedChatDeps,
  handle: string | null,
  metaOf?: (id: string) => GrowthLinkMeta | null,
): Promise<{ ok: boolean; links: GrowthLink[]; reason: string | null }> {
  const page = await readPages(state, deps, (offset) => trialsPath(offset), TRIAL_PAGE_CAP, TRIAL_PAGE);
  if (!page.ok && page.rows.length === 0) return { ok: false, links: [], reason: page.reason };
  return { ok: page.ok || page.rows.length > 0, links: parseTrialList(page.rows, handle, metaOf), reason: page.ok ? null : page.reason };
}

export async function fetchTrackingLinks(
  state: StorageStateFile,
  deps: SignedChatDeps,
  handle: string | null,
  metaOf?: (id: string) => GrowthLinkMeta | null,
): Promise<{ ok: boolean; links: GrowthLink[]; reason: string | null }> {
  const page = await readPages(state, deps, (offset) => campaignsPath(offset), CAMPAIGN_PAGE_CAP, CAMPAIGN_PAGE);
  if (!page.ok && page.rows.length === 0) return { ok: false, links: [], reason: page.reason };
  return { ok: page.ok || page.rows.length > 0, links: parseCampaignList(page.rows, handle, metaOf), reason: page.ok ? null : page.reason };
}

export async function fetchTrialStats(
  state: StorageStateFile,
  deps: SignedChatDeps,
  start: string,
  end: string,
): Promise<{ ok: boolean; items: unknown[]; reason: string | null }> {
  const page = await readPages(state, deps, (offset) => trialsStatsPath(start, end, offset), TRIAL_PAGE_CAP, TRIAL_PAGE);
  return { ok: page.ok, items: page.rows, reason: page.reason };
}

export function applyTrialStats(links: GrowthLink[], items: unknown[]): GrowthLink[] {
  const byId = new Map<string, unknown>();
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = ofId((item as Record<string, unknown>).id) ?? ofId((item as Record<string, unknown>).trialId);
    if (id) byId.set(id, item);
  }
  return links.map((link) => (link.kind === "trial" && byId.has(link.id) ? mergeStatsIntoLink(link, byId.get(link.id)) : link));
}

export async function fetchGrowthCharts(
  state: StorageStateFile,
  deps: SignedChatDeps,
  start: string,
  end: string,
  kind?: "trial" | "campaign",
): Promise<{ trials: GrowthChartSeries[]; campaigns: GrowthChartSeries[]; reason: string | null }> {
  const trials = kind === "campaign" ? null : await ofJson(state, deps, trialsChartPath(start, end), "GET");
  const campaigns = kind === "trial" ? null : await ofJson(state, deps, campaignsChartPath(start, end), "GET");
  const reason = trials && !trials.ok ? trials.reason : campaigns && !campaigns.ok ? campaigns.reason : null;
  return {
    trials: trials?.ok ? parseChart(trials.body) : [],
    campaigns: campaigns?.ok ? parseChart(campaigns.body) : [],
    reason,
  };
}

export async function fetchLinkClaimers(
  state: StorageStateFile,
  deps: SignedChatDeps,
  kind: "trial" | "campaign",
  id: string,
): Promise<{ ok: boolean; claimers: GrowthClaimer[]; reason: string | null }> {
  if (!/^\d{1,18}$/.test(id)) return { ok: false, claimers: [], reason: "Ese enlace no es válido." };
  const pathAt = kind === "trial" ? (offset: number) => trialClaimersPath(id, offset) : (offset: number) => campaignClaimersPath(id, offset);
  const page = await readPages(state, deps, pathAt, CLAIMER_PAGE_CAP, CLAIMER_PAGE);
  if (!page.ok && page.rows.length === 0) return { ok: false, claimers: [], reason: page.reason };
  const claimers: GrowthClaimer[] = [];
  const seen = new Set<string>();
  for (const row of page.rows) {
    const item = parseClaimer(row);
    if (!item || seen.has(item.fanKey)) continue;
    seen.add(item.fanKey);
    claimers.push(item);
  }
  return { ok: page.ok || claimers.length > 0, claimers, reason: page.ok ? null : page.reason };
}

export type GrowthWriteResult = { ok: boolean; reason: string | null; wrote: boolean; body: unknown };

export function trialCreateBody(input: CreateTrialInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    trialLinkName: input.name,
    subscribeDays: input.subscribeDays,
    subscribeCounts: input.subscribeCounts,
  };
  if (input.expireDays > 0) body.expireDays = input.expireDays;
  return body;
}

export function campaignCreateBody(input: CreateCampaignInput): Record<string, unknown> {
  const body: Record<string, unknown> = { name: input.name };
  if (input.campaignCode) body.campaignCode = input.campaignCode;
  return body;
}

async function gatedWrite(
  flag: string | undefined,
  account: SendAccount,
  run: () => Promise<OfCallResult>,
): Promise<GrowthWriteResult> {
  const gate = chatSendGate(flag, undefined, account);
  if (!gate.allowed) return { ok: false, reason: gate.reason, wrote: false, body: null };
  const page = await run();
  return { ok: page.ok, reason: page.reason, wrote: page.ok, body: page.body };
}

export async function createTrialLinkOnOf(input: {
  flag: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  trial: CreateTrialInput;
}): Promise<GrowthWriteResult> {
  return gatedWrite(input.flag, input.account, () => ofJson(input.state, input.deps, "/api2/v2/trials", "POST", trialCreateBody(input.trial)));
}

export async function createTrackingLinkOnOf(input: {
  flag: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  campaign: CreateCampaignInput;
}): Promise<GrowthWriteResult> {
  return gatedWrite(input.flag, input.account, () => ofJson(input.state, input.deps, "/api2/v2/campaigns", "POST", campaignCreateBody(input.campaign)));
}

export function deactivatePath(kind: "trial" | "campaign", id: string): { path: string; method: "PUT" | "DELETE" } | null {
  if (!/^\d{1,18}$/.test(id)) return null;
  if (kind === "trial") return { path: `/api2/v2/trials/${id}`, method: "PUT" };
  return { path: `/api2/v2/campaigns/${id}`, method: "DELETE" };
}

export async function deactivateGrowthLinkOnOf(input: {
  flag: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  kind: "trial" | "campaign";
  id: string;
}): Promise<GrowthWriteResult> {
  const target = deactivatePath(input.kind, input.id);
  if (!target) return { ok: false, reason: "Ese enlace no es válido.", wrote: false, body: null };
  return gatedWrite(input.flag, input.account, () => ofJson(input.state, input.deps, target.path, target.method));
}

export async function shareGrowthLinkOnOf(input: {
  flag: string | undefined;
  account: SendAccount;
  state: StorageStateFile;
  deps: SignedChatDeps;
  kind: "trial" | "campaign";
  id: string;
  userId: string;
}): Promise<GrowthWriteResult> {
  if (!/^\d{1,18}$/.test(input.id) || !/^\d{1,18}$/.test(input.userId)) {
    return { ok: false, reason: "El enlace o el usuario no son válidos.", wrote: false, body: null };
  }
  const path = input.kind === "trial" ? "/api2/v2/trials/share-access" : "/api2/v2/campaigns/share-access";
  const body = input.kind === "trial" ? { trialId: Number(input.id), userId: Number(input.userId) } : { campaignId: Number(input.id), userId: Number(input.userId) };
  return gatedWrite(input.flag, input.account, () => ofJson(input.state, input.deps, path, "POST", body));
}

export async function fetchSharedWithMe(
  state: StorageStateFile,
  deps: SignedChatDeps,
  handle: string | null,
  kind?: "trial" | "campaign",
): Promise<{ trials: GrowthLink[]; campaigns: GrowthLink[]; reason: string | null }> {
  const trials = kind === "campaign" ? null : await ofJson(state, deps, "/api2/v2/trials/share-access?limit=100&offset=0&pagination=1", "GET");
  const campaigns = kind === "trial" ? null : await ofJson(state, deps, "/api2/v2/campaigns/share-access?limit=100&offset=0&pagination=1&with_deleted=1&sorting_deleted=1&stats=true", "GET");
  return {
    trials: trials?.ok ? parseTrialList(listFromBody(trials.body).rows, handle) : [],
    campaigns: campaigns?.ok ? parseCampaignList(listFromBody(campaigns.body).rows, handle) : [],
    reason: trials && !trials.ok ? trials.reason : campaigns && !campaigns.ok ? campaigns.reason : null,
  };
}
