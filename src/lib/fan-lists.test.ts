import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_LISTS, CriteriaError, canEditFanLists, canViewFanLists, describeCriteria, editableFields, evaluateCriteria, fansInCriteria, parseCriteria, type ListCriteria } from "./fan-lists.ts";
import { audienceOf, type SmartFan } from "./smart-lists.ts";
import type { TeamAccess } from "./access-policy.ts";

const now = new Date("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const synced = new Set(["active", "expired", "following", "rebill_on", "rebill_off"]);
const covered = { now, paymentsSinceMs: now.getTime() - 400 * 86_400_000, syncedLists: synced as ReadonlySet<string> };
const base = (key: string) => BASE_LISTS.find((item) => item.key === key)!.criteria;

function fan(key: string, patch: Partial<SmartFan> = {}): SmartFan {
  return {
    fanKey: key, name: key, handle: null, nickname: null, status: "active", spentCents: 0, subscribedAt: ago(200),
    renewAuto: true, expiresAt: null, lastFanMessageAt: null, lastPurchaseAt: null, lastRenewalAt: null, tipsCents: null, ppvCents: null, ...patch,
  };
}

const inList = (key: string, fans: SmartFan[], opts: { now: Date; paymentsSinceMs: number | null; syncedLists?: ReadonlySet<string> } = covered) => fansInCriteria(fans, base(key), opts).fans.map((item) => item.fanKey);

test("listas por gasto: Whale 201 $+, Top 101–200, Spender 51–100, Low 1–50 y los cortes exactos", () => {
  const fans = [
    fan("w", { spentCents: 20_001 }), fan("t0", { spentCents: 20_000 }), fan("t1", { spentCents: 10_001 }),
    fan("s0", { spentCents: 10_000 }), fan("s1", { spentCents: 5_001 }), fan("l0", { spentCents: 5_000 }), fan("l1", { spentCents: 1 }),
    fan("zero", { spentCents: 0 }), fan("nulo", { spentCents: null }),
  ];
  assert.deepEqual(inList("whale", fans), ["w"]);
  assert.deepEqual(inList("top", fans), ["t0", "t1"]);
  assert.deepEqual(inList("spender", fans), ["s0", "s1"]);
  assert.deepEqual(inList("low", fans), ["l0", "l1"]);
  // Un fan sin gasto conocido no cae en ninguna y se cuenta como «Sin datos»: no se inventa un cero.
  assert.equal(fansInCriteria(fans, base("whale"), covered).sinDatos, 1);
});

test("Freeloader (0 $, sin condición de antigüedad), Nuevos (último mes) y Fans", () => {
  const fans = [
    fan("free", { spentCents: 0, subscribedAt: ago(40) }),
    fan("free-nuevo", { spentCents: 0, subscribedAt: ago(10) }),
    fan("gasta", { spentCents: 500, subscribedAt: ago(40) }),
    fan("sin-fecha", { spentCents: 0, subscribedAt: null }),
    fan("caducado", { spentCents: 0, subscribedAt: ago(90), status: "expired" }),
  ];
  // Regla de FANLINK: Freeloader = 0 $. Ya no pide llevar 30 días suscrito.
  assert.deepEqual(inList("freeloader", fans), ["free", "free-nuevo", "sin-fecha", "caducado"]);
  assert.deepEqual(inList("low", fans), ["gasta"], "0 $ nunca cae en Low spender");
  assert.deepEqual(inList("nuevos", fans), ["free-nuevo"]);
  assert.equal(fansInCriteria(fans, base("nuevos"), covered).sinDatos, 1);
  assert.deepEqual(inList("fans", fans), ["free", "free-nuevo", "gasta", "sin-fecha"]);
});

test("Inactivos: gastó antes y más de 1 mes sin comprar; sin fecha de compra solo si los movimientos cubren esa ventana", () => {
  const fans = [
    fan("viejo", { spentCents: 3_000, lastPurchaseAt: ago(45) }),
    fan("reciente", { spentCents: 3_000, lastPurchaseAt: ago(5) }),
    fan("nunca", { spentCents: 0 }),
    fan("sin-fecha", { spentCents: 3_000 }),
  ];
  assert.deepEqual(inList("inactivos", fans), ["viejo", "sin-fecha"]);
  // Sin movimientos sincronizados no se puede afirmar que lleve un mes sin comprar.
  const short = { now, paymentsSinceMs: now.getTime() - 10 * 86_400_000 };
  assert.deepEqual(inList("inactivos", fans, short), ["viejo"]);
  assert.equal(fansInCriteria(fans, base("inactivos"), short).sinDatos, 1);
  assert.deepEqual(inList("inactivos", fans, { now, paymentsSinceMs: null }), ["viejo"]);
});

test("renovación activa / sin renovación activa / caducados con gasto / gastó en 7 días", () => {
  const on = new Set(["rebill_on"]);
  const off = new Set(["rebill_off"]);
  const fans = [
    fan("on", { ofLists: on }),
    fan("off", { ofLists: off }),
    fan("sin-lista", { ofLists: new Set() }),
    fan("exp-gasto", { status: "expired", spentCents: 900, ofLists: off }),
    fan("exp-cero", { status: "expired", spentCents: 0 }),
    fan("compro", { spentCents: 900, lastPurchaseAt: ago(3), ofLists: on }),
    fan("renovo", { spentCents: 900, lastRenewalAt: ago(6), ofLists: on }),
    fan("compro-viejo", { spentCents: 900, lastPurchaseAt: ago(30), ofLists: on }),
  ];
  // Renew On / Renew Off son las listas de OnlyFans tal cual, sin filtrar por estado ni recalcular nada.
  assert.deepEqual(inList("renovacion-on", fans), ["on", "compro", "renovo", "compro-viejo"]);
  assert.deepEqual(inList("renovacion-off", fans), ["off", "exp-gasto"]);
  assert.deepEqual(inList("seguidos", fans.map((f) => fan(f.fanKey, { ...f, ofLists: new Set([...(f.ofLists ?? []), ...(f.fanKey === "on" ? ["following"] : [])]) }))), ["on"]);
  // Sin la lista leída por completo: Sin datos, no 0.
  const none = { now, paymentsSinceMs: null, syncedLists: new Set<string>() };
  assert.equal(fansInCriteria(fans, base("renovacion-on"), none).fans.length, 0);
  assert.equal(fansInCriteria(fans, base("renovacion-on"), none).sinDatos, fans.length);
  // Caducados sin leer Caducados ni Seguidos: los activos son «Sin datos» (no se sabe cuántos caducados hay); los caducados conocidos sí cuentan.
  assert.equal(fansInCriteria(fans, base("caducados"), none).sinDatos, fans.length - 2);
  assert.equal(fansInCriteria(fans, base("caducados"), none).fans.length, 2);
  // Fans (activos) sale de los activos ya conocidos aunque no se haya leído ninguna lista.
  assert.equal(fansInCriteria(fans, base("fans"), none).fans.length, fans.length - 2);
  assert.equal(fansInCriteria(fans, base("fans"), none).sinDatos, 0);
  assert.deepEqual(inList("caducados-con-gasto", fans), ["exp-gasto"]);
  assert.deepEqual(inList("gasto-7d", fans), ["compro", "renovo"]);
});

test("Compra PPV pero no da propinas: solo con el desglose de OnlyFans; sin ficha es Sin datos", () => {
  const fans = [
    fan("si", { ppvCents: 4_000, tipsCents: 0 }),
    fan("da-propinas", { ppvCents: 4_000, tipsCents: 500 }),
    fan("sin-ppv", { ppvCents: 0, tipsCents: 0 }),
    fan("sin-ficha"),
  ];
  assert.deepEqual(inList("ppv-sin-propinas", fans), ["si"]);
  assert.equal(fansInCriteria(fans, base("ppv-sin-propinas"), covered).sinDatos, 1);
});

test("un fan puede estar en varias listas", () => {
  const f = fan("multi", { spentCents: 30_000, lastPurchaseAt: ago(45), subscribedAt: ago(100), ofLists: new Set(["rebill_on"]) });
  const names = BASE_LISTS.filter((item) => evaluateCriteria(f, item.criteria, covered) === "si").map((item) => item.key);
  assert.ok(["whale", "inactivos", "fans", "renovacion-on"].every((key) => names.includes(key as never)), names.join());
  assert.ok(names.length >= 4);
});

test("lista propia combinando gasto, antigüedad, días sin comprar y estado", () => {
  const c: ListCriteria = { spendOverCents: 1_000, spendUpToCents: 9_000, subAgeMinDays: 60, sinceBuyMinDays: 20, sinceBuyMaxDays: 90, status: "active" };
  const fans = [
    fan("ok", { spentCents: 5_000, subscribedAt: ago(100), lastPurchaseAt: ago(40) }),
    fan("poco-gasto", { spentCents: 500, subscribedAt: ago(100), lastPurchaseAt: ago(40) }),
    fan("mucho-gasto", { spentCents: 20_000, subscribedAt: ago(100), lastPurchaseAt: ago(40) }),
    fan("nuevo", { spentCents: 5_000, subscribedAt: ago(10), lastPurchaseAt: ago(40) }),
    fan("compro-hoy", { spentCents: 5_000, subscribedAt: ago(100), lastPurchaseAt: ago(1) }),
    fan("muy-viejo", { spentCents: 5_000, subscribedAt: ago(100), lastPurchaseAt: ago(200) }),
    fan("caducado", { spentCents: 5_000, subscribedAt: ago(100), lastPurchaseAt: ago(40), status: "expired" }),
  ];
  assert.deepEqual(fansInCriteria(fans, c, covered).fans.map((item) => item.fanKey), ["ok"]);
  assert.match(describeCriteria(c), /gasto de más de 10 \$ hasta 90 \$/i);
});

test("validación: números enteros, rangos coherentes y sin campos desconocidos", () => {
  assert.deepEqual(parseCriteria({ spendOverCents: 1000, evil: 1, status: "active" }), { spendOverCents: 1000, status: "active" });
  assert.throws(() => parseCriteria({ spendOverCents: -1 }), CriteriaError);
  assert.throws(() => parseCriteria({ subAgeMinDays: 1.5 }), CriteriaError);
  assert.throws(() => parseCriteria({ spendOverCents: 5000, spendUpToCents: 5000 }), CriteriaError);
  assert.throws(() => parseCriteria({ subAgeMinDays: 40, subAgeMaxDays: 10 }), CriteriaError);
  assert.throws(() => parseCriteria({ subAgeMinDays: 99999 }), CriteriaError);
  assert.deepEqual(parseCriteria(null), {});
  assert.deepEqual(editableFields("whale"), ["spendOverCents"]);
  assert.deepEqual(editableFields("fans"), []);
});

test("las listas sirven de segmento en un masivo y las desconocidas no dejan a nadie", () => {
  const fans = [fan("a", { spentCents: 30_000 }), fan("b", { spentCents: 100 })];
  const lists = new Map<string, ListCriteria>([["x", base("whale")]]);
  assert.deepEqual(audienceOf(fans, ["list:x"], { now, lists, paymentsSinceMs: null }).map((item) => item.fanKey), ["a"]);
  assert.deepEqual(audienceOf(fans, ["list:otra"], { now, lists, paymentsSinceMs: null }), []);
});

test("permisos: una chatter solo ve las listas de sus creadoras y no las edita sin campañas", () => {
  const chatter: TeamAccess = { userId: "u", role: "member", perms: ["mensajes"], creatorIds: ["c-1"] };
  assert.equal(canViewFanLists(chatter, "c-1"), true);
  assert.equal(canViewFanLists(chatter, "c-2"), false);
  assert.equal(canEditFanLists(chatter, "c-1"), false);
  const none: TeamAccess = { userId: "u", role: "member", perms: ["finanzas"], creatorIds: ["c-1"] };
  assert.equal(canViewFanLists(none, "c-1"), false);
  const owner: TeamAccess = { userId: "o", role: "owner", perms: [], creatorIds: [] };
  assert.equal(canViewFanLists(owner, "c-9"), true);
  assert.equal(canEditFanLists(owner, "c-9"), true);
  assert.equal(canViewFanLists(null, "c-1"), false);
});

test("desglose de OnlyFans: solo suscripción = sin compras (no es Sin datos en Inactivos); suscrito hace poco = pagó en 7 días", () => {
  const none = { now, paymentsSinceMs: null, syncedLists: undefined };
  const fans = [
    // Pagó 9,99 de suscripción hace 3 días y nunca compró nada más.
    fan("solo-sub-nuevo", { spentCents: 1_249, purchasesCents: 0, subscribesCents: 999, subscribedAt: ago(3) }),
    // Solo suscripción, suscrito hace 60 días; sin movimientos: no se sabe si renovó esta semana.
    fan("solo-sub-viejo", { spentCents: 1_249, purchasesCents: 0, subscribesCents: 999, subscribedAt: ago(60) }),
    // Página gratis y nunca compró: no pagó nada.
    fan("gratis", { spentCents: 0, purchasesCents: 0, subscribesCents: 0, subscribedAt: ago(60) }),
    // Compró PPV pero sin fecha ni movimientos: Sin datos.
    fan("compra-sin-fecha", { spentCents: 5_000, purchasesCents: 3_000, subscribesCents: 999, subscribedAt: ago(60) }),
  ];
  const inactivos = fansInCriteria(fans, base("inactivos"), none);
  assert.deepEqual(inactivos.fans.map((f) => f.fanKey), []);
  assert.equal(inactivos.sinDatos, 1, "solo el que compró sin fecha conocida");
  const g7 = fansInCriteria(fans, base("gasto-7d"), none);
  assert.deepEqual(g7.fans.map((f) => f.fanKey), ["solo-sub-nuevo"]);
  assert.equal(g7.sinDatos, 2);
});
