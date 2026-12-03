import assert from "node:assert/strict";
import { test } from "node:test";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { SignRules } from "../sync/of-sign.ts";
import {
  applyTrialStats,
  campaignCreateBody,
  campaignsPath,
  createTrackingLinkOnOf,
  createTrialLinkOnOf,
  deactivateGrowthLinkOnOf,
  deactivatePath,
  fetchGrowthCharts,
  fetchLinkClaimers,
  fetchSharedWithMe,
  fetchTrackingLinks,
  fetchTrialLinks,
  parseCampaignList,
  parseTrialList,
  shareGrowthLinkOnOf,
  trialCreateBody,
  trialsPath,
} from "../sync/of-trial-links-api.ts";

const rules: SignRules = {
  staticParam: "param",
  format: "1:{}:{:x}:2",
  checksumIndexes: [0, 1],
  checksumConstants: [50, 50],
  checksumConstant: 100,
  appToken: "token",
  removeHeaders: ["user-id"],
};
const account = { creatorId: "c1", accountId: "a1", handle: "ana", userId: "42", label: "Ana" };

function state(): StorageStateFile {
  const cookie = (name: string, value: string) => ({ name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const });
  return {
    cookies: [cookie("auth_id", "42"), cookie("sess", "ok")],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

function harness(handler: (path: string, method: string, body: string | null) => { status: number; body: unknown }) {
  const calls: Array<{ method: string; path: string; body: string | null }> = [];
  const deps = {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname + url.search;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? init.body : null;
      calls.push({ method, path, body });
      const page = handler(path, method, body);
      return { status: page.status, ok: page.status >= 200 && page.status < 300, json: async () => page.body } as unknown as Response;
    }) as typeof fetch,
  };
  return { calls, deps };
}

test("las rutas de listado paginan de 100 en 100 y piden stats y desactivados en campañas", () => {
  assert.equal(trialsPath(0), "/api2/v2/trials?limit=100&offset=0");
  assert.match(campaignsPath(100), /offset=100/);
  assert.match(campaignsPath(0), /stats=true/);
  assert.match(campaignsPath(0), /with_deleted=1/);
  assert.deepEqual(deactivatePath("trial", "12"), { path: "/api2/v2/trials/12", method: "PUT" });
  assert.deepEqual(deactivatePath("campaign", "12"), { path: "/api2/v2/campaigns/12", method: "DELETE" });
  assert.equal(deactivatePath("trial", "x"), null);
});

test("el cuerpo de alta usa los campos reales de OnlyFans", () => {
  assert.deepEqual(trialCreateBody({ name: "IG", subscribeDays: 7, subscribeCounts: 10, expireDays: 3 }), {
    trialLinkName: "IG",
    subscribeDays: 7,
    subscribeCounts: 10,
    expireDays: 3,
  });
  assert.deepEqual(trialCreateBody({ name: "IG", subscribeDays: 7, subscribeCounts: 0, expireDays: 0 }), {
    trialLinkName: "IG",
    subscribeDays: 7,
    subscribeCounts: 0,
  });
  assert.deepEqual(campaignCreateBody({ name: "Ads", campaignCode: "ads1" }), { name: "Ads", campaignCode: "ads1" });
});

test("parseTrialList y parseCampaignList ignoran filas sin id y no duplican", () => {
  const trials = parseTrialList([
    { id: 1, trialLinkName: "A", code: "aa" },
    { name: "sin id" },
    { id: 1, trialLinkName: "A-dup", code: "aa" },
  ], "user");
  assert.equal(trials.length, 1);
  assert.equal(trials[0]?.url, "https://onlyfans.com/user/trial/aa");
  const camps = parseCampaignList([{ id: 2, campaignName: "B", campaignCode: "bb", countTransitions: 3 }], "user");
  assert.equal(camps[0]?.url, "https://onlyfans.com/user/cbb");
  assert.equal(camps[0]?.clicks, 3);
});

test("sin FANLINK_ENABLE_SEND no llama a OnlyFans al crear ni al desactivar", async () => {
  for (const flag of [undefined, "", "false"] as const) {
    const { calls, deps } = harness(() => ({ status: 200, body: {} }));
    const created = await createTrialLinkOnOf({
      flag, account, state: state(), deps, trial: { name: "IG", subscribeDays: 7, subscribeCounts: 0, expireDays: 0 },
    });
    assert.equal(created.ok, false, `flag=${JSON.stringify(flag)}`);
    assert.equal(created.wrote, false);
    assert.equal(calls.length, 0);
  }
});

test("con el candado abierto crea el trial en /api2/v2/trials y desactiva con PUT", async () => {
  const add = harness(() => ({ status: 200, body: { id: 77, trialLinkName: "IG", code: "zz" } }));
  const created = await createTrialLinkOnOf({
    flag: "true", account, state: state(), deps: add.deps, trial: { name: "IG", subscribeDays: 7, subscribeCounts: 0, expireDays: 0 },
  });
  assert.equal(created.ok, true);
  assert.equal(created.wrote, true);
  assert.equal(add.calls[0]?.method, "POST");
  assert.equal(add.calls[0]?.path, "/api2/v2/trials");
  assert.equal(add.calls[0]?.body, JSON.stringify({ trialLinkName: "IG", subscribeDays: 7, subscribeCounts: 0 }));
  const off = harness(() => ({ status: 200, body: { success: true } }));
  const done = await deactivateGrowthLinkOnOf({ flag: "true", account, state: state(), deps: off.deps, kind: "trial", id: "77" });
  assert.equal(done.ok, true);
  assert.deepEqual(off.calls[0], { method: "PUT", path: "/api2/v2/trials/77", body: null });
});

test("un enlace de seguimiento se crea con {name} y se desactiva con DELETE", async () => {
  const add = harness(() => ({ status: 200, body: { id: 3, campaignName: "Ads", campaignCode: "ads1" } }));
  const created = await createTrackingLinkOnOf({ flag: "true", account, state: state(), deps: add.deps, campaign: { name: "Ads", campaignCode: "ads1" } });
  assert.equal(created.ok, true);
  assert.equal(add.calls[0]?.path, "/api2/v2/campaigns");
  assert.equal(add.calls[0]?.body, JSON.stringify({ name: "Ads", campaignCode: "ads1" }));
  const off = harness(() => ({ status: 200, body: {} }));
  const done = await deactivateGrowthLinkOnOf({ flag: "true", account, state: state(), deps: off.deps, kind: "campaign", id: "3" });
  assert.deepEqual(off.calls[0], { method: "DELETE", path: "/api2/v2/campaigns/3", body: null });
  assert.equal(done.ok, true);
});

test("fetchTrialLinks pagina hasta hasMore false", async () => {
  const { calls, deps } = harness((path) => {
    const offset = Number(new URL(`https://x${path}`).searchParams.get("offset"));
    if (offset === 0) return { status: 200, body: { list: [{ id: 1, trialLinkName: "Uno", code: "a" }], hasMore: true } };
    return { status: 200, body: { list: [{ id: 2, trialLinkName: "Dos", code: "b" }], hasMore: false } };
  });
  const read = await fetchTrialLinks(state(), deps, "user");
  assert.equal(read.ok, true);
  assert.deepEqual(read.links.map((l) => l.name), ["Uno", "Dos"]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.path, "/api2/v2/trials?limit=100&offset=1");
});

test("un 401 al leer trials no inventa enlaces", async () => {
  const { deps } = harness(() => ({ status: 401, body: {} }));
  const read = await fetchTrialLinks(state(), deps, "user");
  assert.equal(read.ok, false);
  assert.equal(read.links.length, 0);
  assert.match(read.reason ?? "", /sesión/i);
});

test("fetchTrackingLinks pide stats y with_deleted", async () => {
  const { calls, deps } = harness(() => ({ status: 200, body: { list: [{ id: 8, campaignName: "IG", campaignCode: "ig" }], hasMore: false } }));
  const read = await fetchTrackingLinks(state(), deps, "user");
  assert.equal(read.ok, true);
  assert.equal(read.links[0]?.url, "https://onlyfans.com/user/cig");
  assert.match(calls[0]?.path ?? "", /stats=true/);
  assert.match(calls[0]?.path ?? "", /with_deleted=1/);
});

test("applyTrialStats solo mezcla estadísticas con id conocido", () => {
  const links = parseTrialList([{ id: 1, trialLinkName: "A", claimCounts: 1 }], "u");
  const mixed = applyTrialStats(links, [{ id: 1, revenue: 20, claimCounts: 4 }, { id: 99, revenue: 9 }]);
  assert.equal(mixed[0]?.claims, 4);
  assert.equal(mixed[0]?.earningsGrossCents, 2000);
});

test("fetchLinkClaimers pagina reclamos y rechaza un id no numérico sin salir a la red", async () => {
  const bad = harness(() => ({ status: 200, body: { list: [] } }));
  const rejected = await fetchLinkClaimers(state(), bad.deps, "trial", "abc");
  assert.equal(rejected.ok, false);
  assert.equal(bad.calls.length, 0);
  const { deps, calls } = harness((path) => {
    const offset = Number(new URL(`https://x${path}`).searchParams.get("offset"));
    if (offset === 0) return { status: 200, body: { list: [{ id: 44, name: "Luis" }], hasMore: true } };
    return { status: 200, body: { list: [{ id: 45, name: "Marta" }], hasMore: false } };
  });
  const read = await fetchLinkClaimers(state(), deps, "campaign", "9");
  assert.equal(read.ok, true);
  assert.deepEqual(read.claimers.map((c) => c.fanKey), ["44", "45"]);
  assert.match(calls[0]?.path ?? "", /\/campaigns\/9\/claimers/);
});

test("compartir un enlace usa share-access y también pasa por el candado", async () => {
  const closed = harness(() => ({ status: 200, body: {} }));
  const blocked = await shareGrowthLinkOnOf({ flag: "false", account, state: state(), deps: closed.deps, kind: "trial", id: "1", userId: "9" });
  assert.equal(blocked.wrote, false);
  assert.equal(closed.calls.length, 0);
  const open = harness(() => ({ status: 200, body: { success: true } }));
  const shared = await shareGrowthLinkOnOf({ flag: "true", account, state: state(), deps: open.deps, kind: "trial", id: "1", userId: "9" });
  assert.equal(shared.ok, true);
  assert.equal(open.calls[0]?.path, "/api2/v2/trials/share-access");
  assert.equal(open.calls[0]?.body, JSON.stringify({ trialId: 1, userId: 9 }));
});

test("cada pantalla pide solo su gráfico y sus compartidos; un fallo del otro tipo no avisa", async () => {
  const open = harness((path) => {
    if (path.includes("/campaigns/")) return { status: 500, body: { error: "fallo de campañas" } };
    if (path.includes("/trials/chart")) return { status: 200, body: { data: { claims: { total: 2, chart: [] } } } };
    if (path.includes("/trials/share-access")) return { status: 200, body: { list: [] } };
    return { status: 200, body: { list: [] } };
  });
  const charts = await fetchGrowthCharts(state(), open.deps, "2026-11-01", "2026-11-30", "trial");
  const shared = await fetchSharedWithMe(state(), open.deps, "ana", "trial");
  assert.equal(charts.reason, null);
  assert.equal(charts.campaigns.length, 0);
  assert.equal(charts.trials[0]?.key, "claims");
  assert.equal(shared.reason, null);
  assert.equal(shared.campaigns.length, 0);
  assert.equal(open.calls.some((call) => call.path.includes("/campaigns/")), false);
  assert.equal(open.calls.some((call) => call.path.includes("/trials/chart")), true);
  assert.equal(open.calls.some((call) => call.path.includes("/trials/share-access")), true);
});
