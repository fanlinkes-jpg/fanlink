import { getSql } from "@/lib/db";
import { WorkspaceAccessError, canOperateCreator, canSeeAgencyEarnings, type TeamAccess } from "@/lib/access-policy";
import { accessFor } from "@/lib/smart-runtime.server";
import { getOfSessionManager } from "@/lib/of-sessions-runtime.server";
import { withAccountApiUi } from "../../server/of-sessions/sync/api-list-pace.ts";
import type { SendAccount } from "../../server/of-sessions/send/gate.ts";
import {
  applyTrialStats,
  createTrackingLinkOnOf,
  createTrialLinkOnOf,
  deactivateGrowthLinkOnOf,
  fetchGrowthCharts,
  fetchLinkClaimers,
  fetchSharedWithMe,
  fetchTrackingLinks,
  fetchTrialLinks,
  fetchTrialStats,
  shareGrowthLinkOnOf,
} from "../../server/of-sessions/sync/of-trial-links-api.ts";
import {
  applyMeta,
  attributeLastClick,
  cleanPromoCost,
  cleanSource,
  cleanTags,
  parseCampaign,
  parseTrial,
  validateCreateCampaign,
  validateCreateTrial,
  type CreateCampaignInput,
  type CreateTrialInput,
  type GrowthChartSeries,
  type GrowthClaimer,
  type GrowthLink,
  type GrowthLinkKind,
  type GrowthLinkMeta,
  type SpendEvent,
} from "@/lib/trial-links";

export type GrowthLinksView = {
  creatorId: string;
  handle: string | null;
  timezone: "Europe/Madrid";
  canSeeMoney: boolean;
  sendEnabled: boolean;
  sendReason: string | null;
  links: GrowthLink[];
  sharedWithMe: GrowthLink[];
  charts: { trials: GrowthChartSeries[]; campaigns: GrowthChartSeries[] };
  range: { start: string; end: string };
  fetchedAt: string;
  reason: string | null;
};

export type GrowthLinkDetailsView = {
  link: GrowthLink | null;
  claimers: Array<GrowthClaimer & { spentGrossCents: number | null; spentNetCents: number | null }>;
  reason: string | null;
};

export type GrowthWriteView = { ok: boolean; reason: string | null; wrote: boolean };

function sendEnabled(): boolean {
  return (process.env.FANLINK_ENABLE_SEND ?? "").trim().toLowerCase() === "true";
}

async function assertLinksAccess(userId: string, creatorId: string): Promise<TeamAccess> {
  const access = await accessFor(userId);
  if (!creatorId || (!canOperateCreator(access, creatorId, "campanas") && access.role !== "owner")) {
    throw new WorkspaceAccessError("No tienes acceso a los enlaces de esa creadora.");
  }
  return access;
}

function asSendAccount(account: { creatorId: string | null; id: string; identityHandle: string | null; identityUserId: string | null; label: string | null }): SendAccount {
  return {
    creatorId: account.creatorId,
    accountId: account.id,
    handle: account.identityHandle,
    userId: account.identityUserId,
    label: account.label,
  };
}

async function sessionOf(creatorId: string) {
  const sessions = await getOfSessionManager();
  const account = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
  if (!account) return { ok: false as const, reason: "Sin cuenta de OnlyFans para esta creadora." };
  let state;
  try {
    state = await sessions.readStorageState(account.id);
  } catch {
    return { ok: false as const, reason: "La sesión de OnlyFans no está lista." };
  }
  const handle = account.identityHandle?.replace(/^@/, "").trim() || null;
  const deps = {
    fetch: sessions.netFetch(account.id, "api2-lectura"),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    minGapMs: 1_500,
    accountId: account.id,
  };
  return { ok: true as const, account, state, handle, deps, sessions };
}

async function loadMeta(creatorId: string): Promise<Map<string, GrowthLinkMeta>> {
  const sql = await getSql();
  const rows = await sql.query<{ kind: string; of_id: string; source: string | null; tags: unknown; promo_cost_cents: number | null }>(
    "select kind, of_id, source, tags, promo_cost_cents from of_growth_link_meta where creator_id = $1",
    [creatorId],
  );
  const map = new Map<string, GrowthLinkMeta>();
  for (const row of rows) {
    map.set(`${row.kind}:${row.of_id}`, {
      source: row.source,
      tags: Array.isArray(row.tags) ? row.tags.filter((item): item is string => typeof item === "string") : [],
      promoCostCents: row.promo_cost_cents,
    });
  }
  return map;
}

async function saveMeta(creatorId: string, kind: GrowthLinkKind, ofId: string, input: { source?: string | null; tags?: string[]; promoCostCents?: number | null }) {
  const sql = await getSql();
  await sql.query(
    `insert into of_growth_link_meta (creator_id, kind, of_id, source, tags, promo_cost_cents, updated_at)
     values ($1, $2, $3, $4, $5::jsonb, $6, now())
     on conflict (creator_id, kind, of_id) do update set
       source = excluded.source,
       tags = excluded.tags,
       promo_cost_cents = excluded.promo_cost_cents,
       updated_at = now()`,
    [creatorId, kind, ofId, cleanSource(input.source), JSON.stringify(cleanTags(input.tags ?? [])), cleanPromoCost(input.promoCostCents)],
  );
}

function metaGetter(map: Map<string, GrowthLinkMeta>, kind: GrowthLinkKind) {
  return (id: string) => map.get(`${kind}:${id}`) ?? null;
}

function rangeOrDefault(start?: string | null, end?: string | null): { start: string; end: string } {
  const endDate = end && /^\d{4}-\d{2}-\d{2}/.test(end) ? end.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const startDate = start && /^\d{4}-\d{2}-\d{2}/.test(start)
    ? start.slice(0, 10)
    : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { start: `${startDate} 00:00:00`, end: `${endDate} 23:59:59` };
}

export async function growthLinksView(
  userId: string,
  input: { creatorId: string; kind?: GrowthLinkKind; start?: string | null; end?: string | null },
): Promise<GrowthLinksView> {
  const access = await assertLinksAccess(userId, input.creatorId);
  const canSeeMoney = canSeeAgencyEarnings(access);
  const range = rangeOrDefault(input.start, input.end);
  const empty: GrowthLinksView = {
    creatorId: input.creatorId,
    handle: null,
    timezone: "Europe/Madrid",
    canSeeMoney,
    sendEnabled: sendEnabled(),
    sendReason: sendEnabled() ? null : "Envío real desactivado",
    links: [],
    sharedWithMe: [],
    charts: { trials: [], campaigns: [] },
    range: { start: range.start.slice(0, 10), end: range.end.slice(0, 10) },
    fetchedAt: new Date().toISOString(),
    reason: null,
  };
  const session = await sessionOf(input.creatorId);
  if (!session.ok) return { ...empty, reason: session.reason };
  const meta = await loadMeta(input.creatorId);
  // Cada pantalla lee solo lo suyo: prueba gratuita = /trials (+ stats); seguimiento = /campaigns.
  const wantTrials = input.kind !== "campaign";
  const wantCampaigns = input.kind !== "trial";
  const skipped = { ok: true, links: [] as GrowthLink[], reason: null as string | null };
  const packed = await withAccountApiUi(session.account.id, async () => {
    const trials = wantTrials ? await fetchTrialLinks(session.state, session.deps, session.handle, metaGetter(meta, "trial")) : skipped;
    const campaigns = wantCampaigns ? await fetchTrackingLinks(session.state, session.deps, session.handle, metaGetter(meta, "campaign")) : skipped;
    const stats = wantTrials && trials.ok ? await fetchTrialStats(session.state, session.deps, range.start, range.end) : { ok: false, items: [], reason: trials.reason };
    const screen = input.kind === "trial" || input.kind === "campaign" ? input.kind : undefined;
    const charts = await fetchGrowthCharts(session.state, session.deps, range.start, range.end, screen);
    const shared = await fetchSharedWithMe(session.state, session.deps, session.handle, screen);
    return { trials, campaigns, stats, charts, shared };
  });
  let trialLinks = packed.trials.links.map((link) => applyMeta(link, meta.get(`trial:${link.id}`)));
  if (packed.stats.ok) trialLinks = applyTrialStats(trialLinks, packed.stats.items).map((link) => applyMeta(link, meta.get(`trial:${link.id}`)));
  const campaignLinks = packed.campaigns.links.map((link) => applyMeta(link, meta.get(`campaign:${link.id}`)));
  const links = [...trialLinks, ...campaignLinks];
  const reasons = [packed.trials.reason, packed.campaigns.reason].filter(Boolean);
  const sharedWithMe = input.kind === "trial"
    ? packed.shared.trials
    : input.kind === "campaign"
      ? packed.shared.campaigns
      : [...packed.shared.trials, ...packed.shared.campaigns];
  return {
    ...empty,
    handle: session.handle,
    links: canSeeMoney ? links : links.map(hideMoney),
    sharedWithMe,
    charts: packed.charts,
    fetchedAt: new Date().toISOString(),
    reason: reasons[0] ?? packed.charts.reason ?? packed.shared.reason,
  };
}

function hideMoney(link: GrowthLink): GrowthLink {
  return { ...link, earningsGrossCents: null, earningsNetCents: null, promoCostCents: null };
}

async function loadFanSpendEvents(creatorId: string, fanKeys: string[]): Promise<SpendEvent[]> {
  if (fanKeys.length === 0) return [];
  const sql = await getSql();
  const rows = await sql.query<{ fan_key: string; occurred_at: string; gross_cents: number; net_cents: number | null }>(
    `select fan_key, occurred_at::text as occurred_at, gross_cents, net_cents
     from of_transaction
     where creator_id = $1 and fan_key = any($2::text[])
     order by occurred_at asc`,
    [creatorId, fanKeys],
  );
  return rows
    .filter((row) => row.fan_key && row.occurred_at)
    .map((row) => ({
      fanKey: row.fan_key,
      at: row.occurred_at,
      grossCents: Number(row.gross_cents) || 0,
      netCents: row.net_cents == null ? null : Number(row.net_cents),
    }));
}

export async function growthLinkDetailsView(
  userId: string,
  input: { creatorId: string; kind: GrowthLinkKind; id: string },
): Promise<GrowthLinkDetailsView> {
  const access = await assertLinksAccess(userId, input.creatorId);
  if (!/^\d{1,18}$/.test(input.id) || (input.kind !== "trial" && input.kind !== "campaign")) {
    return { link: null, claimers: [], reason: "Ese enlace no es válido." };
  }
  const session = await sessionOf(input.creatorId);
  if (!session.ok) return { link: null, claimers: [], reason: session.reason };
  const meta = (await loadMeta(input.creatorId)).get(`${input.kind}:${input.id}`) ?? null;
  const packed = await withAccountApiUi(session.account.id, async () => {
    const links = input.kind === "trial"
      ? await fetchTrialLinks(session.state, session.deps, session.handle)
      : await fetchTrackingLinks(session.state, session.deps, session.handle);
    const claimers = await fetchLinkClaimers(session.state, session.deps, input.kind, input.id);
    return { links, claimers };
  });
  const found = packed.links.links.find((link) => link.id === input.id && link.kind === input.kind) ?? null;
  const link = found ? applyMeta(found, meta) : null;
  const spends = await loadFanSpendEvents(input.creatorId, packed.claimers.claimers.map((row) => row.fanKey));
  const attributed = attributeLastClick(
    packed.claimers.claimers.map((row) => ({ fanKey: row.fanKey, linkKey: `${input.kind}:${input.id}`, at: row.claimedAt })),
    spends,
  );
  const byFanGross = new Map<string, { gross: number; net: number | null }>();
  for (const spend of spends) {
    const prev = byFanGross.get(spend.fanKey) ?? { gross: 0, net: 0 };
    prev.gross += spend.grossCents;
    prev.net = spend.netCents == null || prev.net == null ? null : prev.net + spend.netCents;
    byFanGross.set(spend.fanKey, prev);
  }
  // Last-click: if the fan only has this claim in this request, the attributed map holds the spend for this link.
  const earnings = attributed.get(`${input.kind}:${input.id}`);
  const claimed = packed.claimers.claimers.map((row) => {
    const pot = byFanGross.get(row.fanKey);
    const used = earnings ? pot : null;
    return { ...row, spentGrossCents: used ? pot!.gross : pot ? pot.gross : null, spentNetCents: used ? pot?.net ?? null : pot?.net ?? null };
  });
  const withMoney = link && earnings
    ? { ...link, earningsGrossCents: earnings.grossCents, earningsNetCents: earnings.netCents }
    : link;
  const visible = withMoney && !canSeeAgencyEarnings(access) ? hideMoney(withMoney) : withMoney;
  const claimers = canSeeAgencyEarnings(access)
    ? claimed
    : claimed.map((row) => ({ ...row, spentGrossCents: null, spentNetCents: null }));
  return { link: visible, claimers, reason: packed.claimers.reason ?? packed.links.reason };
}

async function writeSession(userId: string, creatorId: string) {
  await assertLinksAccess(userId, creatorId);
  const session = await sessionOf(creatorId);
  if (!session.ok) return session;
  const writeDeps = {
    ...session.deps,
    fetch: session.sessions.netFetch(session.account.id, "api2-envio"),
  };
  return { ...session, deps: writeDeps };
}

export async function createGrowthLinkView(
  userId: string,
  input: { creatorId: string; kind: GrowthLinkKind; trial?: unknown; campaign?: unknown },
): Promise<GrowthWriteView & { link: GrowthLink | null }> {
  await assertLinksAccess(userId, input.creatorId);
  if (input.kind === "trial") {
    const parsed = validateCreateTrial(input.trial);
    if (!parsed.ok) return { ok: false, reason: parsed.reason, wrote: false, link: null };
    return createTrial(userId, input.creatorId, parsed.value);
  }
  const parsed = validateCreateCampaign(input.campaign);
  if (!parsed.ok) return { ok: false, reason: parsed.reason, wrote: false, link: null };
  return createCampaign(userId, input.creatorId, parsed.value);
}

async function createTrial(userId: string, creatorId: string, trial: CreateTrialInput) {
  const session = await writeSession(userId, creatorId);
  if (!session.ok) return { ok: false, reason: session.reason, wrote: false, link: null };
  const result = await withAccountApiUi(session.account.id, () => createTrialLinkOnOf({
    flag: process.env.FANLINK_ENABLE_SEND,
    account: asSendAccount(session.account),
    state: session.state,
    deps: session.deps,
    trial,
  }));
  if (!result.ok) return { ok: false, reason: result.reason, wrote: result.wrote, link: null };
  const link = parseTrial(result.body, session.handle);
  if (link) await saveMeta(creatorId, "trial", link.id, trial);
  return { ok: true, reason: null, wrote: true, link: link ? applyMeta(link, { source: trial.source ?? null, tags: trial.tags ?? [], promoCostCents: trial.promoCostCents ?? null }) : null };
}

async function createCampaign(userId: string, creatorId: string, campaign: CreateCampaignInput) {
  const session = await writeSession(userId, creatorId);
  if (!session.ok) return { ok: false, reason: session.reason, wrote: false, link: null };
  const result = await withAccountApiUi(session.account.id, () => createTrackingLinkOnOf({
    flag: process.env.FANLINK_ENABLE_SEND,
    account: asSendAccount(session.account),
    state: session.state,
    deps: session.deps,
    campaign,
  }));
  if (!result.ok) return { ok: false, reason: result.reason, wrote: result.wrote, link: null };
  const link = parseCampaign(result.body, session.handle);
  if (link) await saveMeta(creatorId, "campaign", link.id, campaign);
  return { ok: true, reason: null, wrote: true, link: link ? applyMeta(link, { source: campaign.source ?? null, tags: campaign.tags ?? [], promoCostCents: campaign.promoCostCents ?? null }) : null };
}

export async function deactivateGrowthLinkView(
  userId: string,
  input: { creatorId: string; kind: GrowthLinkKind; id: string },
): Promise<GrowthWriteView> {
  await assertLinksAccess(userId, input.creatorId);
  const session = await writeSession(userId, input.creatorId);
  if (!session.ok) return { ok: false, reason: session.reason, wrote: false };
  return withAccountApiUi(session.account.id, () => deactivateGrowthLinkOnOf({
    flag: process.env.FANLINK_ENABLE_SEND,
    account: asSendAccount(session.account),
    state: session.state,
    deps: session.deps,
    kind: input.kind,
    id: input.id,
  }));
}

export async function shareGrowthLinkView(
  userId: string,
  input: { creatorId: string; kind: GrowthLinkKind; id: string; userId: string },
): Promise<GrowthWriteView> {
  await assertLinksAccess(userId, input.creatorId);
  const session = await writeSession(userId, input.creatorId);
  if (!session.ok) return { ok: false, reason: session.reason, wrote: false };
  return withAccountApiUi(session.account.id, () => shareGrowthLinkOnOf({
    flag: process.env.FANLINK_ENABLE_SEND,
    account: asSendAccount(session.account),
    state: session.state,
    deps: session.deps,
    kind: input.kind,
    id: input.id,
    userId: input.userId,
  }));
}

export async function saveGrowthLinkMetaView(
  userId: string,
  input: { creatorId: string; kind: GrowthLinkKind; id: string; source?: string | null; tags?: string[]; promoCostCents?: number | null },
): Promise<GrowthWriteView> {
  await assertLinksAccess(userId, input.creatorId);
  if (!/^\d{1,18}$/.test(input.id) || (input.kind !== "trial" && input.kind !== "campaign")) {
    return { ok: false, reason: "Ese enlace no es válido.", wrote: false };
  }
  await saveMeta(input.creatorId, input.kind, input.id, input);
  return { ok: true, reason: null, wrote: false };
}
