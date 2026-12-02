import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyMeta,
  attributeLastClick,
  filterLinks,
  formatMoneyCents,
  linksToCsv,
  listFromBody,
  mergeStatsIntoLink,
  ofCount,
  ofMoneyCents,
  parseCampaign,
  parseChart,
  trackingSubscribersDisplay,
  parseClaimer,
  parseTrial,
  spendPerClaim,
  trackingUrl,
  trialUrl,
  validateCreateCampaign,
  validateCreateTrial,
  type GrowthLink,
} from "./trial-links.ts";

const trialRaw = {
  id: 11,
  trialLinkName: "Reddit",
  code: "abc123",
  subscribeDays: 7,
  subscribeCounts: 10,
  claimCounts: 3,
  clicksCounts: 20,
  isFinished: false,
  createdAt: "2026-11-01T10:00:00+00:00",
  sharedWith: [{ id: 9, name: "Ana", username: "anaof" }],
};

test("parsea un enlace de prueba con la URL de OnlyFans y sin inventar ganancias", () => {
  const link = parseTrial(trialRaw, "baby.rabbit");
  assert.ok(link);
  assert.equal(link.kind, "trial");
  assert.equal(link.id, "11");
  assert.equal(link.name, "Reddit");
  assert.equal(link.url, "https://onlyfans.com/baby.rabbit/trial/abc123");
  assert.equal(link.claims, 3);
  assert.equal(link.claimLimit, 10);
  assert.equal(link.clicks, 20);
  assert.equal(link.subscribeDays, 7);
  assert.equal(link.earningsGrossCents, null);
  assert.equal(link.sharedWith[0]?.username, "anaof");
});

test("respeta la URL que trae OnlyFans y no la reescribe", () => {
  const link = parseTrial({ ...trialRaw, url: "https://onlyfans.com/otra/trial/abc123" }, "baby.rabbit");
  assert.equal(link?.url, "https://onlyfans.com/otra/trial/abc123");
});

test("parsea un enlace de seguimiento con clics en objeto {count} y la URL /c", () => {
  const link = parseCampaign({
    id: "88",
    campaignName: "Instagram",
    campaignCode: "ig01",
    countTransitions: { count: 40 },
    countSubscribers: 5,
    createdAt: "2026-10-02T00:00:00Z",
    isDeleted: false,
  }, "@jose");
  assert.ok(link);
  assert.equal(link.kind, "campaign");
  assert.equal(link.clicks, 40);
  assert.equal(link.claims, 5);
  assert.equal(link.url, "https://onlyfans.com/jose/cig01");
});

test("ofCount y ofMoneyCents no convierten un 0 en «sin datos»", () => {
  assert.equal(ofCount(0), 0);
  assert.equal(ofMoneyCents(12.5), 1250);
  assert.equal(ofMoneyCents(1250, "promo_cost_cents"), 1250);
  assert.equal(ofMoneyCents(null), null);
});

test("listFromBody admite list, items o un array suelto", () => {
  assert.deepEqual(listFromBody({ list: [1], hasMore: true }).hasMore, true);
  assert.equal(listFromBody({ data: { items: [1, 2], hasMore: false } }).rows.length, 2);
  assert.equal(listFromBody([9]).rows[0], 9);
});

test("el filtro oculta desactivados, busca por nombre y recorta por fecha de creación", () => {
  const links: GrowthLink[] = [
    parseTrial(trialRaw, "u")!,
    parseTrial({ ...trialRaw, id: 12, trialLinkName: "Twitter", isFinished: true, createdAt: "2026-09-01T00:00:00Z" }, "u")!,
    parseCampaign({ id: 3, campaignName: "TikTok", campaignCode: "tt", createdAt: "2026-11-20T00:00:00Z" }, "u")!,
  ];
  const hidden = filterLinks(links, { query: "", kind: "all", source: "", tag: "", createdFrom: null, createdTo: null, showDisabled: false });
  assert.deepEqual(hidden.map((l) => l.name), ["Reddit", "TikTok"]);
  const named = filterLinks(links, { query: "red", kind: "all", source: "", tag: "", createdFrom: null, createdTo: null, showDisabled: true });
  assert.deepEqual(named.map((l) => l.name), ["Reddit"]);
  const ranged = filterLinks(links, { query: "", kind: "trial", source: "", tag: "", createdFrom: "2026-10-01", createdTo: "2026-11-15", showDisabled: true });
  assert.deepEqual(ranged.map((l) => l.name), ["Reddit"]);
});

test("fuente y etiqueta salen de los metadatos locales, no se inventan", () => {
  const link = applyMeta(parseTrial(trialRaw, "u")!, { source: "Reddit", tags: ["warm"], promoCostCents: 2500 });
  assert.equal(link.source, "Reddit");
  assert.deepEqual(link.tags, ["warm"]);
  const filtered = filterLinks([link], { query: "", kind: "all", source: "reddit", tag: "warm", createdFrom: null, createdTo: null, showDisabled: true });
  assert.equal(filtered.length, 1);
});

test("mergeStatsIntoLink solo rellena cifras que vienen en las estadísticas", () => {
  const base = parseTrial(trialRaw, "u")!;
  const merged = mergeStatsIntoLink(base, { claimCounts: 8, revenue: 40 });
  assert.equal(merged.claims, 8);
  assert.equal(merged.earningsGrossCents, 4000);
  assert.equal(merged.clicks, 20);
});

test("validateCreateTrial acepta duraciones y límites de OnlyFans y rechaza el resto", () => {
  const ok = validateCreateTrial({ name: "IG", subscribeDays: 7, subscribeCounts: 0, expireDays: 0 });
  assert.equal(ok.ok, true);
  const bad = validateCreateTrial({ name: "IG", subscribeDays: 2, subscribeCounts: 0, expireDays: 0 });
  assert.equal(bad.ok, false);
  const camp = validateCreateCampaign({ name: "Ads", campaignCode: "ads_1" });
  assert.equal(camp.ok, true);
  const badCode = validateCreateCampaign({ name: "Ads", campaignCode: "no spaces" });
  assert.equal(badCode.ok, false);
});

test("el CSV no inventa importes y escapa comillas", () => {
  const link = applyMeta(parseTrial({ ...trialRaw, trialLinkName: 'Oferta "hot"' }, "u")!, { source: null, tags: [], promoCostCents: 1000 });
  const csv = linksToCsv([link], { net: false, showMoney: true });
  assert.match(csv, /"Oferta ""hot"""/);
  assert.match(csv, /\$10\.00/);
  assert.match(csv, /Prueba gratuita/);
  const hidden = linksToCsv([link], { net: false, showMoney: false });
  assert.match(hidden, /,—,/);
});

test("gasto por reclamo es nulo si faltan ganancias o no hay reclamos", () => {
  assert.equal(spendPerClaim(3000, 3), 1000);
  assert.equal(spendPerClaim(3000, 0), null);
  assert.equal(spendPerClaim(null, 3), null);
  assert.equal(formatMoneyCents(null), "—");
});

test("attributeLastClick deja el cobro en el último reclamo anterior y no reparte a ciegas", () => {
  const map = attributeLastClick(
    [
      { fanKey: "1", linkKey: "a", at: "2026-01-01T00:00:00Z" },
      { fanKey: "1", linkKey: "b", at: "2026-02-01T00:00:00Z" },
      { fanKey: "2", linkKey: "a", at: null },
      { fanKey: "2", linkKey: "b", at: null },
    ],
    [
      { fanKey: "1", at: "2026-01-15T00:00:00Z", grossCents: 1000, netCents: 800 },
      { fanKey: "1", at: "2026-03-01T00:00:00Z", grossCents: 2000, netCents: 1600 },
      { fanKey: "2", at: "2026-03-01T00:00:00Z", grossCents: 500, netCents: 400 },
    ],
  );
  assert.equal(map.get("a")?.grossCents, 1000);
  assert.equal(map.get("b")?.grossCents, 2000);
  assert.equal(map.has("a") && map.get("a")!.fansWhoSpent, 1);
  assert.equal(map.has("c"), false);
});

test("parseChart solo devuelve series presentes y parseClaimer exige id", () => {
  const series = parseChart({ data: { claims: { total: 4, chart: [{ date: "2026-11-01", count: 2 }] }, offers: { total: 1, chart: [] } } });
  assert.equal(series[0]?.key, "claims");
  assert.equal(series[0]?.total, 4);
  assert.equal(series[0]?.points[0]?.value, 2);
  assert.equal(parseClaimer({ name: "sin id" }), null);
  assert.equal(parseClaimer({ id: 44, name: "Luis", subscribedOn: "2026-01-02" })?.fanKey, "44");
});

test("no construye URL si falta el usuario o el código", () => {
  assert.equal(trialUrl(null, "abc", null), null);
  assert.equal(trackingUrl("ok", null), null);
  assert.equal(trialUrl("ok user", "abc", null), null);
});

test("Suscriptores de seguimiento no usan la serie claims; sin serie correcta dicen Sin datos", () => {
  assert.equal(trackingSubscribersDisplay([{ key: "claims", label: "Reclamos", total: 9, points: [] }]), "Sin datos");
  assert.equal(trackingSubscribersDisplay([{ key: "clicks", label: "Clics", total: 4, points: [] }]), "Sin datos");
  assert.equal(trackingSubscribersDisplay([]), "Sin datos");
  assert.equal(trackingSubscribersDisplay([{ key: "subscribers", label: "Suscriptores", total: 3, points: [] }]), "3");
  assert.equal(trackingSubscribersDisplay([{ key: "subscribes", label: "Suscriptores", total: 0, points: [] }]), "0");
});
