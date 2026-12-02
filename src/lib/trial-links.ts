/** Enlaces de prueba gratuita y de seguimiento de OnlyFans: formas, filtros y exportación. */

export const TRIAL_SUBSCRIBE_DAYS = [1, 3, 7, 14, 30, 90, 180, 360] as const;
export const TRIAL_CLAIM_LIMITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 50, 100] as const;
export const LINK_KINDS = ["trial", "campaign"] as const;
export type GrowthLinkKind = (typeof LINK_KINDS)[number];

export type GrowthLinkMeta = {
  source: string | null;
  tags: string[];
  promoCostCents: number | null;
};

export type GrowthLink = {
  kind: GrowthLinkKind;
  id: string;
  name: string;
  code: string | null;
  url: string | null;
  createdAt: string | null;
  expiredAt: string | null;
  isFinished: boolean;
  /** Límite de reclamos. 0 = sin límite. Null si OnlyFans no lo ha dado. */
  claimLimit: number | null;
  claims: number | null;
  clicks: number | null;
  /** Reclamos que se han convertido en suscripción (enlaces de seguimiento). */
  subscribers: number | null;
  subscribeDays: number | null;
  earningsGrossCents: number | null;
  earningsNetCents: number | null;
  source: string | null;
  tags: string[];
  promoCostCents: number | null;
  sharedWith: Array<{ id: string; name: string | null; username: string | null }>;
};

export type GrowthLinkFilters = {
  query: string;
  kind: "all" | GrowthLinkKind;
  source: string;
  tag: string;
  createdFrom: string | null;
  createdTo: string | null;
  showDisabled: boolean;
};

export type GrowthChartSeries = {
  key: string;
  label: string;
  total: number | null;
  points: Array<{ date: string; value: number }>;
};

export type GrowthClaimer = {
  fanKey: string;
  name: string | null;
  username: string | null;
  claimedAt: string | null;
};

export type LinkEarnings = {
  grossCents: number;
  netCents: number | null;
  netMissing: number;
  fansWhoSpent: number;
};

const MONEY_KEYS = [
  "revenue", "earnings", "income", "spent", "spend", "amount", "totalSpent", "total_spent",
  "gross", "grossAmount", "gross_amount", "profit", "total", "summ", "totalSumm",
] as const;
const NET_KEYS = ["net", "netRevenue", "netEarnings", "netAmount", "net_amount", "netSumm"] as const;

export function ofCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    if ("count" in row) return ofCount(row.count);
  }
  return null;
}

/** Importes de OnlyFans en dólares → céntimos. Si el nombre lleva «cents», se deja tal cual. */
export function ofMoneyCents(value: unknown, key = ""): number | null {
  if (value == null) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  if (/cent/i.test(key)) return Math.round(n);
  return Math.round(n * 100);
}

export function ofText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text ? text : null;
}

export function ofId(value: unknown): string | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return String(value);
  if (typeof value === "string" && /^\d{1,18}$/.test(value.trim())) return value.trim();
  return null;
}

function first(row: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (key in row && row[key] != null) return row[key];
  }
  return undefined;
}

function moneyFrom(row: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    if (key in row && row[key] != null) {
      const cents = ofMoneyCents(row[key], key);
      if (cents != null) return cents;
    }
  }
  return null;
}

export function parseSharedWith(value: unknown): GrowthLink["sharedWith"] {
  if (!Array.isArray(value)) return [];
  const out: GrowthLink["sharedWith"] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const id = ofId(row.id) ?? ofId(row.userId);
    if (!id) continue;
    out.push({
      id,
      name: ofText(row.name) ?? ofText(row.displayName),
      username: ofText(row.username),
    });
  }
  return out;
}

function creatorHandle(handle: string | null | undefined): string | null {
  const user = handle?.replace(/^@/, "").trim() ?? "";
  return user && /^[A-Za-z0-9._-]{2,60}$/.test(user) ? user : null;
}

export function trialUrl(handle: string | null | undefined, code: string | null, given: string | null): string | null {
  if (given && /^https:\/\/onlyfans\.com\/[^\s]+$/i.test(given)) return given;
  const user = creatorHandle(handle);
  const token = code?.trim() ?? "";
  if (user && token && /^[A-Za-z0-9_-]{1,64}$/.test(token)) return `https://onlyfans.com/${user}/trial/${token}`;
  return given;
}

export function trackingUrl(handle: string | null | undefined, code: string | number | null): string | null {
  const user = creatorHandle(handle);
  if (!user || code == null || code === "") return null;
  const token = String(code).trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(token)) return null;
  return `https://onlyfans.com/${user}/c${token}`;
}

function emptyMeta(): Pick<GrowthLink, "source" | "tags" | "promoCostCents" | "earningsGrossCents" | "earningsNetCents"> {
  return { source: null, tags: [], promoCostCents: null, earningsGrossCents: null, earningsNetCents: null };
}

export function parseTrial(raw: unknown, handle?: string | null, meta?: GrowthLinkMeta | null): GrowthLink | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const id = ofId(first(row, ["id", "trialId"]));
  if (!id) return null;
  const code = ofText(first(row, ["code", "trialCode"])) ;
  const givenUrl = ofText(first(row, ["url", "shareUrl", "link"]));
  const name = ofText(first(row, ["trialLinkName", "name", "title"])) ?? code ?? `Enlace ${id}`;
  return {
    kind: "trial",
    id,
    name,
    code,
    url: trialUrl(handle, code, givenUrl),
    createdAt: ofText(row.createdAt) ?? ofText(row.created_at),
    expiredAt: ofText(row.expiredAt) ?? ofText(row.expired_at),
    isFinished: row.isFinished === true || row.is_finished === true,
    claimLimit: ofCount(first(row, ["subscribeCounts", "subscribe_counts"])),
    claims: ofCount(first(row, ["claimCounts", "claimsCount", "usedCount", "allClaimCounts"])),
    clicks: ofCount(first(row, ["clicksCounts", "clickCounts", "clicks", "countTransitions"])),
    subscribers: ofCount(first(row, ["subscribersCount", "countSubscribers"])),
    subscribeDays: ofCount(first(row, ["subscribeDays", "subscribe_days"])),
    ...emptyMeta(),
    earningsGrossCents: moneyFrom(row, MONEY_KEYS),
    earningsNetCents: moneyFrom(row, NET_KEYS),
    source: meta?.source ?? null,
    tags: meta?.tags ?? [],
    promoCostCents: meta?.promoCostCents ?? null,
    sharedWith: parseSharedWith(row.sharedWith),
  };
}

export function parseCampaign(raw: unknown, handle?: string | null, meta?: GrowthLinkMeta | null): GrowthLink | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const id = ofId(first(row, ["id", "campaignId"]));
  if (!id) return null;
  const codeValue = first(row, ["campaignCode", "code"]);
  const code = codeValue == null ? null : String(codeValue).trim() || null;
  const name = ofText(first(row, ["campaignName", "name", "title"])) ?? (code ? `c${code}` : `Enlace ${id}`);
  return {
    kind: "campaign",
    id,
    name,
    code,
    url: ofText(first(row, ["url", "shareUrl", "link"])) ?? trackingUrl(handle, code),
    createdAt: ofText(row.createdAt) ?? ofText(row.created_at),
    expiredAt: ofText(row.endDate) ?? ofText(row.expiredAt),
    isFinished: row.isDeleted === true || row.isFinished === true,
    claimLimit: null,
    claims: ofCount(first(row, ["countSubscribers", "claimCounts", "claimsCount", "subscribersCount"])),
    clicks: ofCount(first(row, ["countTransitions", "clicksCounts", "clickCounts", "clicks"])),
    subscribers: ofCount(first(row, ["countSubscribers", "subscribersCount"])),
    subscribeDays: null,
    ...emptyMeta(),
    earningsGrossCents: moneyFrom(row, MONEY_KEYS),
    earningsNetCents: moneyFrom(row, NET_KEYS),
    source: meta?.source ?? null,
    tags: meta?.tags ?? [],
    promoCostCents: meta?.promoCostCents ?? null,
    sharedWith: parseSharedWith(row.sharedWith),
  };
}

export function listFromBody(body: unknown): { rows: unknown[]; hasMore: boolean } {
  if (Array.isArray(body)) return { rows: body, hasMore: false };
  if (body && typeof body === "object") {
    const row = body as Record<string, unknown>;
    const inner = row.data && typeof row.data === "object" && !Array.isArray(row.data) ? row.data as Record<string, unknown> : row;
    const rows = Array.isArray(inner.list) ? inner.list : Array.isArray(inner.items) ? inner.items : Array.isArray(row.list) ? row.list : [];
    return { rows, hasMore: inner.hasMore === true || row.hasMore === true };
  }
  return { rows: [], hasMore: false };
}

function chartPoints(value: unknown): Array<{ date: string; value: number }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ date: string; value: number }> = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const date = ofText(first(row, ["date", "day", "label", "x"])) ?? "";
    const amount = ofCount(first(row, ["value", "count", "total", "y", "amount", "claims", "clicks"]));
    if (!date || amount == null) continue;
    out.push({ date, value: amount });
  }
  return out;
}

function chartSeries(row: unknown, key: string, label: string): GrowthChartSeries | null {
  if (row == null) return null;
  if (Array.isArray(row)) {
    const points = chartPoints(row);
    return { key, label, total: points.reduce((sum, p) => sum + p.value, 0), points };
  }
  if (typeof row !== "object") return null;
  const obj = row as Record<string, unknown>;
  const points = chartPoints(obj.chart ?? obj.items ?? obj.list ?? obj.data);
  const total = ofCount(obj.total);
  if (points.length === 0 && total == null) return null;
  return { key, label, total, points };
}

/** /trials/chart y /campaigns/chart: solo series que OnlyFans ha enviado de verdad. */
export function parseChart(body: unknown): GrowthChartSeries[] {
  const root = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  const data = root && root.data && typeof root.data === "object" && !Array.isArray(root.data) ? root.data as Record<string, unknown> : root;
  if (!data) return [];
  const series: GrowthChartSeries[] = [];
  const claims = chartSeries(data.claims, "claims", "Reclamos");
  const offers = chartSeries(data.offers, "offers", "Ofertas");
  const clicks = chartSeries(data.clicks, "clicks", "Clics");
  if (claims) series.push(claims);
  if (offers) series.push(offers);
  if (clicks) series.push(clicks);
  if (series.length === 0) {
    const loose = chartSeries(data, "valores", "Valores");
    if (loose && loose.points.length) series.push(loose);
  }
  return series;
}

/** Total de suscriptores del gráfico de seguimiento. No usa la serie «claims» (reclamos de prueba gratuita). Sin serie de suscriptores: «Sin datos». */
export function trackingSubscribersDisplay(series: readonly GrowthChartSeries[]): string {
  const item = series.find((row) => row.key === "subscribers" || row.key === "subscribes");
  return item?.total != null ? String(item.total) : "Sin datos";
}

export function parseClaimer(raw: unknown): GrowthClaimer | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const user = row.user && typeof row.user === "object" && !Array.isArray(row.user) ? row.user as Record<string, unknown> : row;
  const fanKey = ofId(first(user, ["id", "userId", "fanId"])) ?? ofId(first(row, ["id", "userId"]));
  if (!fanKey) return null;
  return {
    fanKey,
    name: ofText(first(user, ["name", "displayName"])) ?? ofText(row.name),
    username: ofText(user.username) ?? ofText(row.username),
    claimedAt: ofText(first(row, ["subscribedOn", "claimedAt", "createdAt", "joinDate", "date"])) ?? ofText(first(user, ["subscribedOn", "subscribedAt"])),
  };
}

export function mergeStatsIntoLink(link: GrowthLink, stats: unknown): GrowthLink {
  if (!stats || typeof stats !== "object" || Array.isArray(stats)) return link;
  const row = stats as Record<string, unknown>;
  const claims = ofCount(first(row, ["claimCounts", "claimsCount", "usedCount", "claims"]));
  const clicks = ofCount(first(row, ["clicksCounts", "clickCounts", "clicks"]));
  const gross = moneyFrom(row, MONEY_KEYS);
  const net = moneyFrom(row, NET_KEYS);
  return {
    ...link,
    claims: claims ?? link.claims,
    clicks: clicks ?? link.clicks,
    earningsGrossCents: gross ?? link.earningsGrossCents,
    earningsNetCents: net ?? link.earningsNetCents,
  };
}

export function applyMeta(link: GrowthLink, meta: GrowthLinkMeta | null | undefined): GrowthLink {
  if (!meta) return link;
  return {
    ...link,
    source: meta.source,
    tags: meta.tags,
    promoCostCents: meta.promoCostCents,
  };
}

function dayStamp(iso: string | null): string | null {
  if (!iso) return null;
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1]!;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

export function filterLinks(links: GrowthLink[], filters: GrowthLinkFilters): GrowthLink[] {
  const query = filters.query.trim().toLowerCase();
  const source = filters.source.trim().toLowerCase();
  const tag = filters.tag.trim().toLowerCase();
  return links.filter((link) => {
    if (filters.kind !== "all" && link.kind !== filters.kind) return false;
    if (!filters.showDisabled && link.isFinished) return false;
    if (query) {
      const hay = `${link.name} ${link.code ?? ""} ${link.url ?? ""}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    if (source && (link.source ?? "").toLowerCase() !== source) return false;
    if (tag && !link.tags.some((item) => item.toLowerCase() === tag)) return false;
    const created = dayStamp(link.createdAt);
    if (filters.createdFrom && created && created < filters.createdFrom) return false;
    if (filters.createdTo && created && created > filters.createdTo) return false;
    if ((filters.createdFrom || filters.createdTo) && !created) return false;
    return true;
  });
}

export function uniqueSources(links: GrowthLink[]): string[] {
  return [...new Set(links.map((link) => link.source).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b, "es"));
}

export function uniqueTags(links: GrowthLink[]): string[] {
  return [...new Set(links.flatMap((link) => link.tags))].sort((a, b) => a.localeCompare(b, "es"));
}

export function spendPerClaim(earningsCents: number | null, claims: number | null): number | null {
  if (earningsCents == null || claims == null || claims <= 0) return null;
  return Math.round(earningsCents / claims);
}

export function formatDayMadrid(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) {
    const day = dayStamp(iso);
    return day ? day.split("-").reverse().join("/") : "—";
  }
  return new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric" }).format(t);
}

export function formatMoneyCents(cents: number | null, hide = false): string {
  if (hide || cents == null) return "—";
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

export function linksToCsv(links: GrowthLink[], opts: { net: boolean; showMoney: boolean }): string {
  const headers = [
    "Tipo", "Nombre", "Código", "URL", "Fecha de creación", "Estado", "Reclamos", "Clics",
    "Gasto/reclamo", "Coste promo", "Ganancias", "Fuente", "Etiquetas",
  ];
  const lines = [headers.join(",")];
  for (const link of links) {
    const earnings = opts.net ? (link.earningsNetCents ?? link.earningsGrossCents) : link.earningsGrossCents;
    const cells = [
      link.kind === "trial" ? "Prueba gratuita" : "Seguimiento",
      link.name,
      link.code ?? "",
      link.url ?? "",
      formatDayMadrid(link.createdAt),
      link.isFinished ? "Desactivado" : "Activo",
      link.claims == null ? "" : String(link.claims),
      link.clicks == null ? "" : String(link.clicks),
      formatMoneyCents(spendPerClaim(opts.showMoney ? earnings : null, link.claims), !opts.showMoney),
      formatMoneyCents(link.promoCostCents, !opts.showMoney),
      formatMoneyCents(opts.showMoney ? earnings : null, !opts.showMoney),
      link.source ?? "",
      link.tags.join("; "),
    ];
    lines.push(cells.map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export type CreateTrialInput = {
  name: string;
  subscribeDays: number;
  subscribeCounts: number;
  expireDays: number;
  source?: string | null;
  tags?: string[];
  promoCostCents?: number | null;
};

export type CreateCampaignInput = {
  name: string;
  campaignCode?: string | null;
  source?: string | null;
  tags?: string[];
  promoCostCents?: number | null;
};

export function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const tag = item.trim().slice(0, 40);
    if (tag && !out.some((row) => row.toLowerCase() === tag.toLowerCase())) out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

export function cleanSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().slice(0, 80);
  return text || null;
}

export function cleanPromoCost(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 99_999_999) return null;
  return Math.round(n);
}

export function validateCreateTrial(input: unknown): { ok: true; value: CreateTrialInput } | { ok: false; reason: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "Datos no válidos." };
  const row = input as Record<string, unknown>;
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!name) return { ok: false, reason: "El nombre del enlace es obligatorio." };
  if (name.length > 64) return { ok: false, reason: "El nombre no puede superar 64 caracteres." };
  const days = Number(row.subscribeDays);
  if (!TRIAL_SUBSCRIBE_DAYS.includes(days as (typeof TRIAL_SUBSCRIBE_DAYS)[number])) {
    return { ok: false, reason: "La duración de la prueba no es válida." };
  }
  const counts = Number(row.subscribeCounts);
  if (!TRIAL_CLAIM_LIMITS.includes(counts as (typeof TRIAL_CLAIM_LIMITS)[number])) {
    return { ok: false, reason: "El límite de reclamos no es válido." };
  }
  const expire = Number(row.expireDays);
  if (!Number.isInteger(expire) || expire < 0 || expire > 30) {
    return { ok: false, reason: "La caducidad de la oferta debe estar entre 0 y 30 días." };
  }
  return {
    ok: true,
    value: {
      name,
      subscribeDays: days,
      subscribeCounts: counts,
      expireDays: expire,
      source: cleanSource(row.source),
      tags: cleanTags(row.tags),
      promoCostCents: cleanPromoCost(row.promoCostCents),
    },
  };
}

export function validateCreateCampaign(input: unknown): { ok: true; value: CreateCampaignInput } | { ok: false; reason: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "Datos no válidos." };
  const row = input as Record<string, unknown>;
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!name) return { ok: false, reason: "El nombre del enlace es obligatorio." };
  if (name.length > 64) return { ok: false, reason: "El nombre no puede superar 64 caracteres." };
  const rawCode = typeof row.campaignCode === "string" ? row.campaignCode.trim() : "";
  if (rawCode && !/^[A-Za-z0-9_-]{1,32}$/.test(rawCode)) return { ok: false, reason: "El código del enlace no es válido." };
  return {
    ok: true,
    value: {
      name,
      campaignCode: rawCode || null,
      source: cleanSource(row.source),
      tags: cleanTags(row.tags),
      promoCostCents: cleanPromoCost(row.promoCostCents),
    },
  };
}

export type ClaimEvent = { fanKey: string; linkKey: string; at: string | null };
export type SpendEvent = { fanKey: string; at: string; grossCents: number; netCents: number | null };

/**
 * El gasto se atribuye al último reclamo del fan anterior o igual al cobro.
 * Sin fecha de reclamo, solo se atribuye si el fan tiene un único enlace.
 */
export function attributeLastClick(claims: ClaimEvent[], spends: SpendEvent[]): Map<string, LinkEarnings> {
  const byFan = new Map<string, ClaimEvent[]>();
  for (const claim of claims) {
    const list = byFan.get(claim.fanKey) ?? [];
    list.push(claim);
    byFan.set(claim.fanKey, list);
  }
  for (const list of byFan.values()) {
    list.sort((a, b) => stamp(a.at) - stamp(b.at));
  }
  const out = new Map<string, LinkEarnings>();
  const bump = (linkKey: string, gross: number, net: number | null) => {
    const prev = out.get(linkKey) ?? { grossCents: 0, netCents: 0, netMissing: 0, fansWhoSpent: 0 };
    prev.grossCents += gross;
    if (net == null) prev.netMissing += 1;
    else prev.netCents = (prev.netCents ?? 0) + net;
    out.set(linkKey, prev);
  };
  const spentFans = new Map<string, Set<string>>();
  for (const spend of spends) {
    const list = byFan.get(spend.fanKey) ?? [];
    if (list.length === 0) continue;
    const tx = Date.parse(spend.at);
    let chosen: ClaimEvent | null = null;
    if (list.every((item) => !item.at)) {
      chosen = list.length === 1 ? list[0]! : null;
    } else {
      const dated = list.filter((item) => item.at && Number.isFinite(Date.parse(item.at)));
      if (!Number.isFinite(tx) || dated.length === 0) continue;
      for (const item of dated) {
        if (Date.parse(item.at!) <= tx) chosen = item;
      }
    }
    if (!chosen) continue;
    bump(chosen.linkKey, spend.grossCents, spend.netCents);
    const fans = spentFans.get(chosen.linkKey) ?? new Set();
    fans.add(spend.fanKey);
    spentFans.set(chosen.linkKey, fans);
  }
  for (const [key, fans] of spentFans) {
    const row = out.get(key);
    if (row) row.fansWhoSpent = fans.size;
  }
  for (const row of out.values()) {
    if (row.netMissing > 0) row.netCents = null;
  }
  return out;
}

function stamp(iso: string | null): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

export function madridOffsetLabel(at = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", timeZoneName: "shortOffset" }).formatToParts(at);
  const off = parts.find((part) => part.type === "timeZoneName")?.value ?? "GMT+1";
  const match = off.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/i);
  if (!match) return "Europe/Madrid";
  const hours = Number(match[2]);
  const mins = Number(match[3] ?? "0");
  if (mins) return `Europe/Madrid (UTC${match[1]}${hours}:${String(mins).padStart(2, "0")})`;
  return `Europe/Madrid (UTC${match[1]}${hours})`;
}
