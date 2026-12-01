import assert from "node:assert/strict";
import { test } from "node:test";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { SignRules } from "../sync/of-sign.ts";
import {
  CLAIMER_PAGE_CAP,
  collectPromotionClaimers,
  createOfPromotion,
  fetchOfPromotions,
  fetchPromotionClaimers,
  finishOfPromotion,
  parseClaimersPage,
  parseCreatedPromotions,
  parsePromotion,
  parsePromotionsPage,
  promotionClaimersPath,
  promotionFinishPath,
  promotionIsFinished,
  promotionsPath,
  sumClaimerRevenue,
  validatePromoCreate,
} from "../sync/of-promotions-api.ts";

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

function harness(pages: Array<{ status?: number; body?: unknown }> | { status?: number; body?: unknown } = {}) {
  const queue = Array.isArray(pages) ? pages : [pages];
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  let i = 0;
  const deps = {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const raw = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ method: (init?.method ?? "GET").toUpperCase(), path: url.pathname + url.search, body: raw });
      const page = queue[Math.min(i, queue.length - 1)] ?? {};
      i += 1;
      const status = page.status ?? 200;
      return { status, ok: status >= 200 && status < 300, json: async () => page.body ?? {} } as unknown as Response;
    }) as typeof fetch,
  };
  return { calls, deps };
}

test("las rutas solo aceptan ids y offsets numéricos", () => {
  assert.equal(promotionsPath(0), "/api2/v2/promotions?limit=10&offset=0");
  assert.equal(promotionsPath(-1), null);
  assert.equal(promotionFinishPath("52752862"), "/api2/v2/promotions/52752862/finish");
  assert.equal(promotionFinishPath("52752862/finish"), null);
  assert.equal(promotionClaimersPath("52752862", 10), "/api2/v2/subscriptions/subscribers?limit=10&offset=10&format=infinite&filter[promoId]=52752862");
  assert.equal(promotionClaimersPath("x", 0), null);
});

test("parsea una promo de OnlyFans sin inventar el porcentaje si no viene", () => {
  const promo = parsePromotion({
    id: 52752862,
    message: "Vuelve",
    rawMessage: "Vuelve",
    hasRelatedPromo: true,
    price: 4.99,
    type: "expired",
    canClaim: true,
    claimsCount: 3,
    subscribeCounts: 10,
    subscribeDays: 30,
    createdAt: "2025-01-01T00:00:00+00:00",
    finishedAt: "2025-01-08T00:00:00+00:00",
    isFinished: false,
  });
  assert.equal(promo?.id, "52752862");
  assert.equal(promo?.audience, "expired");
  assert.equal(promo?.kind, "discount");
  assert.equal(promo?.price, 4.99);
  assert.equal(promo?.discountPercent, null);
  assert.equal(promo?.subscribeCounts, 10);
  assert.equal(promo?.claimsCount, 3);
  assert.equal(promo?.isFinished, false);
  assert.equal(parsePromotion({ message: "sin id" }), null);
});

test("una prueba gratis se reconoce por type o por descuento 100", () => {
  assert.equal(parsePromotion({ id: 1, type: "free_trial", subscribeDays: 7, price: 0 })?.kind, "free_trial");
  assert.equal(parsePromotion({ id: 2, type: "all", discount: 100, subscribeDays: 5, price: 0 })?.kind, "free_trial");
  assert.equal(parsePromotion({ id: 3, type: "new", discount: 50, subscribeDays: 30 })?.kind, "discount");
  assert.equal(parsePromotion({ id: 4, type: "new_and_expired" })?.audience, "all");
});

test("la lista sale de items y hasMore; no se inventan filas", () => {
  const page = parsePromotionsPage({
    hasMore: true,
    items: [{ id: 1, type: "new", claimsCount: 0, isFinished: false }, { id: "x" }, { id: 1, type: "new" }],
  }, 0);
  assert.equal(page.items.length, 1);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, 1);
  assert.deepEqual(parsePromotionsPage(null, 0), { items: [], hasMore: false, nextOffset: 0 });
});

test("los reclamos suman solo el gasto que trae OnlyFans", () => {
  const parsed = parseClaimersPage({
    hasMore: false,
    list: [
      { id: 11, username: "fan_a", name: "A", subscribedOnData: { price: 9.99, regularPrice: 14.99, totalSumm: 74.95, subscribeAt: "2025-10-08T02:34:37+00:00" } },
      { id: 12, username: "fan_b", subscribedOnData: { totalSumm: 0 } },
      { id: 13, username: "fan_c" },
    ],
  });
  assert.equal(parsed.list.length, 3);
  const totals = sumClaimerRevenue(parsed.list);
  assert.equal(totals.revenue, 74.95);
  assert.equal(totals.fansWithSpend, 1);
  assert.equal(sumClaimerRevenue([{ fanKey: "1", name: null, handle: null, price: null, regularPrice: null, totalSpend: null, subscribedAt: null }]).revenue, null);
});

test("el alta valida los campos reales de OnlyFans", () => {
  const ok = validatePromoCreate({
    audience: "new",
    kind: "discount",
    discountPercent: 50,
    subscribeDays: 30,
    offerLimit: 0,
    expirationDays: 7,
    message: "Mitad de precio",
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.body, {
      type: "new",
      discount: 50,
      subscribeCounts: 0,
      subscribeDays: 30,
      finishDays: 7,
      message: "Mitad de precio",
    });
  }
  const trial = validatePromoCreate({
    audience: "expired",
    kind: "free_trial",
    discountPercent: 100,
    subscribeDays: 7,
    freeTrialDays: 7,
    offerLimit: 10,
    expirationDays: 0,
    message: "",
  });
  assert.equal(trial.ok, true);
  if (trial.ok) {
    assert.equal(trial.body.discount, 100);
    assert.equal(trial.body.freeTrialDays, 7);
  }
  assert.equal(validatePromoCreate({
    audience: "new", kind: "discount", discountPercent: 12, subscribeDays: 30, offerLimit: 0, expirationDays: 0, message: "",
  }).ok, false);
  assert.equal(validatePromoCreate({
    audience: "new", kind: "discount", discountPercent: 50, subscribeDays: 31, offerLimit: 0, expirationDays: 0, message: "",
  }).ok, false);
});

test("leer promociones es un GET firmado y no escribe", async () => {
  const { calls, deps } = harness({
    body: { hasMore: false, items: [{ id: 7, type: "new", message: "Hola", claimsCount: 0, isFinished: false }] },
  });
  const read = await fetchOfPromotions(state(), deps, 0);
  assert.equal(read.ok, true);
  assert.equal(read.items[0]?.id, "7");
  assert.deepEqual(calls, [{ method: "GET", path: "/api2/v2/promotions?limit=10&offset=0", body: null }]);
});

test("sin el candado de envío no se crea ni se desactiva", async () => {
  for (const flag of [undefined, "", "false"] as const) {
    const { calls, deps } = harness();
    const created = await createOfPromotion({
      flag,
      account,
      state: state(),
      deps,
      create: { audience: "new", kind: "discount", discountPercent: 50, subscribeDays: 30, offerLimit: 0, expirationDays: 0, message: "x" },
    });
    assert.equal(created.ok, false);
    assert.equal(created.wrote, false);
    assert.equal(created.reason, "Envío real desactivado");
    const finished = await finishOfPromotion({ flag, account, state: state(), deps, promoId: "7" });
    assert.equal(finished.wrote, false);
    assert.equal(calls.length, 0);
  }
});

test("con el candado abierto crea con POST y desactiva con /finish", async () => {
  const create = harness({ body: [{ id: 9, type: "new", discount: 50, subscribeDays: 30, isFinished: false }] });
  const created = await createOfPromotion({
    flag: "true",
    account,
    state: state(),
    deps: create.deps,
    create: { audience: "new", kind: "discount", discountPercent: 50, subscribeDays: 30, offerLimit: 0, expirationDays: 7, message: "Hola" },
  });
  assert.equal(created.ok, true);
  assert.equal(created.wrote, true);
  assert.equal(created.created[0]?.id, "9");
  assert.equal(create.calls[0]?.method, "POST");
  assert.equal(create.calls[0]?.path, "/api2/v2/promotions");
  assert.equal((create.calls[0]?.body as { discount: number }).discount, 50);

  const finish = harness({ body: { success: true } });
  const finished = await finishOfPromotion({ flag: "true", account, state: state(), deps: finish.deps, promoId: "9" });
  assert.equal(finished.ok, true);
  assert.deepEqual(finish.calls, [{ method: "POST", path: "/api2/v2/promotions/9/finish", body: null }]);
});

test("un 401 no se da por una lista vacía", async () => {
  const { deps } = harness({ status: 401, body: {} });
  const read = await fetchOfPromotions(state(), deps, 0);
  assert.equal(read.ok, false);
  assert.equal(read.items.length, 0);
  assert.match(read.reason ?? "", /sesión/);
});

test("los reclamos se leen con filter[promoId] y se recorren con tope", async () => {
  const { calls, deps } = harness([
    { body: { hasMore: true, list: [{ id: 1, subscribedOnData: { totalSumm: 10 } }] } },
    { body: { hasMore: false, list: [{ id: 2, subscribedOnData: { totalSumm: 5 } }] } },
  ]);
  const page = await fetchPromotionClaimers(state(), deps, "99", 0);
  assert.equal(page.ok, true);
  assert.equal(page.revenue, 10);
  assert.equal(calls[0]?.path.includes("filter[promoId]=99"), true);

  const walk = harness(Array.from({ length: CLAIMER_PAGE_CAP }, (_, i) => ({
    body: { hasMore: true, list: [{ id: i + 1, subscribedOnData: { totalSumm: 1 } }] },
  })));
  const collected = await collectPromotionClaimers(state(), walk.deps, "99");
  assert.equal(collected.ok, true);
  assert.equal(collected.partial, true);
  assert.equal(collected.list.length, CLAIMER_PAGE_CAP);
  assert.equal(walk.calls.length, CLAIMER_PAGE_CAP);
});

test("parseCreatedPromotions acepta array, items o data", () => {
  assert.equal(parseCreatedPromotions([{ id: 1, type: "new" }])[0]?.id, "1");
  assert.equal(parseCreatedPromotions({ items: [{ id: 2, type: "expired" }] })[0]?.id, "2");
  assert.equal(parseCreatedPromotions({ data: [{ id: 3, type: "new" }] })[0]?.id, "3");
  assert.equal(parseCreatedPromotions(null).length, 0);
});

test("promotionIsFinished solo confirma con el flag o con fecha vencida y canClaim false", () => {
  assert.equal(promotionIsFinished({ isFinished: true, finishedAt: null, canClaim: true }), true);
  assert.equal(promotionIsFinished({ isFinished: false, finishedAt: "2000-01-01T00:00:00Z", canClaim: false }), true);
  assert.equal(promotionIsFinished({ isFinished: false, finishedAt: "2000-01-01T00:00:00Z", canClaim: true }), false);
  assert.equal(promotionIsFinished({ isFinished: false, finishedAt: null, canClaim: null }), false);
});
