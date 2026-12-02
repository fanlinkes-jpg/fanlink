/**
 * DATOS DE PRUEBA: los fans de este archivo son inventados para el test. No vienen de OnlyFans.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SmartFan, SmartOptions } from "../smart-lists.ts";
import {
  computeAudience,
  emptyPiece,
  emptyWizard,
  EMPTY_FILTER,
  filterMassRows,
  limitBlock,
  lostOnGeneral,
  monthsSubscribed,
  nextRunState,
  normalizeWizard,
  PRIORITY_MAX_FANS,
  summarizeWizard,
  summaryOf,
  toGeneral,
  trackingOf,
  validateStep,
  type AudienceContext,
  type AudienceSummary,
  type MassPiece,
  type MassRow,
  type MassWizard,
} from "./wizard.ts";

const now = new Date("2026-12-01T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const HOUR = 3_600_000;
const fan = (key: string, spent: number | null, patch: Partial<SmartFan> = {}): SmartFan => ({
  fanKey: key, name: `Prueba${key}`, handle: `prueba_${key}`, nickname: null, status: "active", spentCents: spent, subscribedAt: ago(400),
  renewAuto: true, expiresAt: null, lastFanMessageAt: ago(1), lastPurchaseAt: null, lastRenewalAt: null, tipsCents: 0, ...patch,
});
// DATOS DE PRUEBA
const FANS: SmartFan[] = [
  fan("w", 30_000, { tipsCents: 5_000, ofLists: new Set(["fans", "rebill_on"]) }),
  fan("t", 15_000, { tipsCents: 1_000, subscribedAt: ago(70), ofLists: new Set(["fans"]) }),
  fan("s", 6_000, { tipsCents: null, ofLists: new Set(["fans", "rebill_off"]) }),
  fan("l", 2_000, { subscribedAt: null }),
  fan("f", 0, { status: "expired" }),
  fan("x", null),
];
const options: SmartOptions = { now, syncedLists: new Set(["fans", "rebill_on", "rebill_off"]) };
const ctx = (patch: Partial<AudienceContext> = {}): AudienceContext => ({ options, onlineKeys: null, history: new Map(), autoHistory: new Map(), bought: new Map(), ...patch });
const wiz = (patch: Partial<MassWizard> = {}, audience: Partial<MassWizard["audience"]> = {}): MassWizard => {
  const base = emptyWizard(patch.kind ?? "general");
  return { ...base, ...patch, audience: { ...base.audience, ...audience } };
};
const keys = (list: SmartFan[]) => list.map((item) => item.fanKey);
const piece = (patch: Partial<MassPiece> = {}): MassPiece => ({ ...emptyPiece(), body: "Hola {name}", ...patch });

test("audiencia: incluir listas y restar exclusiones", () => {
  const a = computeAudience(FANS, wiz({}, { include: ["whale", "top", "spender"], exclude: ["top"] }), ctx());
  assert.deepEqual(keys(a.recipients), ["w", "s"]);
  assert.equal(a.drops.excluded, 1);
  assert.deepEqual(a.clusters.map((c) => [c.tier, c.count]), [["whale", 1], ["spender", 1]]);
});

test("audiencia: listas de OnlyFans (of:) con lectura completa; sin lectura completa no hay audiencia", () => {
  const a = computeAudience(FANS, wiz({}, { include: ["of:fans"], exclude: ["of:rebill_off"] }), ctx());
  assert.deepEqual(keys(a.recipients), ["w", "t"]);
  assert.equal(a.missing.length, 0);
  const unread = computeAudience(FANS, wiz({}, { include: ["of:following"] }), ctx());
  assert.equal(unread.recipients.length, 0);
  assert.match(unread.missing.join(" "), /following.*sin datos/);
  // Excluir una lista que no se ha leído tampoco se da por hecho.
  const badExclude = computeAudience(FANS, wiz({}, { include: ["of:fans"], exclude: ["of:following"] }), ctx());
  assert.equal(badExclude.missing.length, 1);
});

test("audiencia: rango de gasto; el fan sin gasto queda «sin datos», no como 0", () => {
  const a = computeAudience(FANS, wiz({}, { all: true, spendCents: { min: 1_000, max: 20_000 } }), ctx());
  assert.deepEqual(keys(a.recipients), ["t", "s", "l"]);
  assert.equal(a.drops.sinDatosGasto, 1);
  assert.equal(a.drops.fueraDeRango, 2);
});

test("audiencia: propinas en el general; meses suscrito solo en el prioritario", () => {
  const tips = computeAudience(FANS, wiz({}, { all: true, tipsCents: { min: 1_000, max: null } }), ctx());
  assert.deepEqual(keys(tips.recipients), ["w", "t"]);
  assert.equal(tips.drops.sinDatosPropinas, 1);
  const general = computeAudience(FANS, wiz({}, { all: true, months: { min: null, max: 3 } }), ctx());
  assert.equal(general.recipients.length, 6, "el general no aplica meses");
  const months = computeAudience(FANS, wiz({ kind: "prioritario" }, { all: true, months: { min: null, max: 3 } }), ctx());
  assert.deepEqual(keys(months.recipients), ["t"]);
  assert.equal(months.drops.sinDatosMeses, 1);
  assert.equal(monthsSubscribed({ subscribedAt: ago(70) }, now), 2);
});

test("audiencia prioritario: filtro online exige leer la lista; «sin-online» quita a los conectados", () => {
  const unread = computeAudience(FANS, wiz({ kind: "prioritario" }, { all: true, online: "solo-online" }), ctx());
  assert.equal(unread.recipients.length, 0);
  assert.equal(unread.missing.length, 1);
  const read = computeAudience(FANS, wiz({ kind: "prioritario" }, { all: true, online: "solo-online" }), ctx({ onlineKeys: new Set(["w", "f"]) }));
  assert.deepEqual(keys(read.recipients), ["w", "f"]);
  assert.equal(read.drops.online, 4);
  const off = computeAudience(FANS, wiz({ kind: "prioritario" }, { all: true, online: "sin-online" }), ctx({ onlineKeys: new Set(["w", "f"]) }));
  assert.deepEqual(keys(off.recipients), ["t", "s", "l", "x"]);
  // El general no tiene filtro online aunque llegue marcado.
  const general = computeAudience(FANS, wiz({}, { all: true, online: "solo-online" }), ctx());
  assert.equal(general.recipients.length, 6);
});

test("audiencia prioritario: solo suscripción activa", () => {
  const a = computeAudience(FANS, wiz({ kind: "prioritario" }, { all: true, onlyActive: true }), ctx());
  assert.equal(keys(a.recipients).includes("f"), false);
});

test("límite y enfriamiento por fan (prioritario editable; el general usa el de por defecto)", () => {
  const t = now.getTime();
  const limits = { maxPerFan: 2, windowHours: 24, cooldownHours: 6 };
  assert.equal(limitBlock([t - 2 * HOUR], limits, t), "enfriamiento");
  assert.equal(limitBlock([t - 20 * HOUR, t - 10 * HOUR], limits, t), "limite");
  assert.equal(limitBlock([t - 30 * HOUR], limits, t), null);
  assert.equal(limitBlock(undefined, limits, t), null);
  const history = new Map([["w", [t - 2 * HOUR]], ["t", [t - 20 * HOUR, t - 10 * HOUR]]]);
  const a = computeAudience(FANS, wiz({ kind: "prioritario", limits }, { include: ["whale", "top", "spender"] }), ctx({ history }));
  assert.deepEqual(keys(a.recipients), ["s"]);
  assert.equal(a.drops.porEnfriamiento, 1);
  assert.equal(a.drops.porLimite, 1);
});

test("mejora 1: no pisar a quien recibió un automático en las últimas X horas", () => {
  const t = now.getTime();
  const autoHistory = new Map([["w", [t - 2 * HOUR]], ["t", [t - 10 * HOUR]]]);
  const on = computeAudience(FANS, wiz({ skipAfterAutoHours: 6 }, { include: ["whale", "top"] }), ctx({ autoHistory }));
  assert.deepEqual(keys(on.recipients), ["t"]);
  assert.equal(on.drops.porAutomatico, 1);
  const off = computeAudience(FANS, wiz({ skipAfterAutoHours: 0 }, { include: ["whale", "top"] }), ctx({ autoHistory }));
  assert.deepEqual(keys(off.recipients), ["w", "t"]);
});

test("mejora 2: quitar a quien ya compró ese PPV; sin leer las compras no se da por hecho", () => {
  const w = wiz({ messages: [piece({ vaultIds: ["v1", "v2"], ppvVaultIds: ["v1"], prices: { whale: 2_000 } })] }, { include: ["whale", "top"] });
  const bought = new Map([["w", new Set(["v1"])], ["t", new Set(["v2"])]]);
  const a = computeAudience(FANS, w, ctx({ bought }));
  assert.deepEqual(keys(a.recipients), ["t"], "v2 va gratis: comprarlo no excluye");
  assert.equal(a.drops.yaCompro, 1);
  const off = computeAudience(FANS, { ...w, excludeBoughtPpv: false }, ctx({ bought }));
  assert.equal(off.recipients.length, 2);
  const unread = computeAudience(FANS, w, ctx({ bought: null }));
  assert.match(unread.missing.join(" "), /compró/);
});

function ready(kind: MassWizard["kind"] = "general"): MassWizard {
  return wiz({ kind, name: "Viernes", messages: [piece()] }, { include: ["whale", "top"] });
}
const summary = (w: MassWizard): AudienceSummary => summaryOf(computeAudience(FANS, w, ctx()));

test("paso 1: sin lista no avanza; lista en incluir y excluir tampoco; rango al revés tampoco", () => {
  const empty = emptyWizard();
  assert.match(validateStep(1, empty, { now, audience: summary(empty) }).join(" "), /al menos una lista/);
  const both = wiz({}, { include: ["whale"], exclude: ["whale"] });
  assert.match(validateStep(1, both, { now, audience: summary(both) }).join(" "), /incluir y excluir/);
  const bad = wiz({}, { include: ["whale"], spendCents: { min: 500, max: 100 } });
  assert.match(validateStep(1, bad, { now, audience: summary(bad) }).join(" "), /mínimo es mayor/);
  const nobody = wiz({}, { include: ["whale"], spendCents: { min: 99_000_00, max: null } });
  assert.match(validateStep(1, nobody, { now, audience: summary(nobody) }).join(" "), /Nadie cumple/);
  assert.deepEqual(validateStep(1, ready(), { now, audience: summary(ready()) }), []);
});

test("paso 1 prioritario: tope de 5.000 fans por masivo (dato de Infloww)", () => {
  const big: AudienceSummary = { ...summary(ready("prioritario")), count: PRIORITY_MAX_FANS + 1 };
  assert.match(validateStep(1, ready("prioritario"), { now, audience: big }).join(" "), /5\.000/);
  assert.deepEqual(validateStep(1, ready("general"), { now, audience: { ...big } }), []);
});

test("paso 2: nombre, texto, PPV de 3 a 200 $ en dólares enteros, PPV exige medio marcado PPV, cluster sin fans", () => {
  const w = ready();
  const a = summary(w);
  const withPiece = (patch: Partial<MassPiece>) => ({ ...w, messages: [piece(patch)] });
  assert.match(validateStep(2, { ...w, name: " " }, { now, audience: a }).join(" "), /nombre/);
  assert.match(validateStep(2, withPiece({ body: "", vaultIds: [] }), { now, audience: a }).join(" "), /texto o añade un medio/);
  assert.match(validateStep(2, withPiece({ prices: { whale: 250 }, vaultIds: ["v1"], ppvVaultIds: ["v1"] }), { now, audience: a }).join(" "), /3 a 200/);
  assert.match(validateStep(2, withPiece({ prices: { whale: 1_050 }, vaultIds: ["v1"], ppvVaultIds: ["v1"] }), { now, audience: a }).join(" "), /enteros/);
  // El fallo de la revisión: PPV sin medio.
  assert.match(validateStep(2, withPiece({ prices: { whale: 1_000 } }), { now, audience: a }).join(" "), /necesita al menos un medio/);
  assert.match(validateStep(2, withPiece({ prices: { whale: 1_000 }, vaultIds: ["v1"] }), { now, audience: a }).join(" "), /necesita al menos un medio/);
  assert.match(validateStep(2, withPiece({ vaultIds: ["v1"], ppvVaultIds: ["v1"] }), { now, audience: a }).join(" "), /PPV sin precio/);
  assert.match(validateStep(2, withPiece({ vaultIds: ["v1"], ppvVaultIds: ["v9"], prices: { whale: 1_000 } }), { now, audience: a }).join(" "), /tiene que estar en el mensaje/);
  assert.match(validateStep(2, withPiece({ prices: { low: 1_000 }, vaultIds: ["v1"], ppvVaultIds: ["v1"] }), { now, audience: a }).join(" "), /no está en la audiencia/);
  // Con medios de pago, un tipo de fan sin precio ya no es válido (se enviaría a 0 $).
  assert.match(validateStep(2, withPiece({ prices: { whale: 2_500, top: null }, vaultIds: ["v1", "v2"], ppvVaultIds: ["v1"] }), { now, audience: a }).join(" "), /Falta el precio para Top spender/);
  assert.deepEqual(validateStep(2, withPiece({ prices: { whale: 2_500, top: 2_500 }, vaultIds: ["v1", "v2"], ppvVaultIds: ["v1"] }), { now, audience: a }), []);
});

test("con medios de pago, todos los tipos de fan de la audiencia necesitan precio (no se envía a 0 $)", () => {
  const w = ready();
  const a = summary(w);
  const withPiece = (patch: Partial<MassPiece>) => ({ ...w, messages: [piece(patch)] });
  const missing = validateStep(2, withPiece({ prices: { whale: 1_000 }, vaultIds: ["v1", "v2"], ppvVaultIds: ["v2"] }), { now, audience: a }).join(" ");
  assert.match(missing, /Falta el precio para Top spender/);
  assert.match(missing, /no se envía a 0/);
  assert.deepEqual(validateStep(2, withPiece({ prices: { whale: 1_000, top: 1_000 }, vaultIds: ["v1", "v2"], ppvVaultIds: ["v2"] }), { now, audience: a }), []);
  // Sin medios de pago, un tipo puede quedar sin precio (todo el mensaje es gratis).
  assert.deepEqual(validateStep(2, withPiece({ prices: {}, vaultIds: ["v1"] }), { now, audience: a }), []);
});

test("paso 2: el general lleva un mensaje; el prioritario una colección con espera", () => {
  const general = { ...ready(), messages: [piece(), piece({ delayMinutes: 30 })] };
  assert.match(validateStep(2, general, { now, audience: summary(general) }).join(" "), /un solo mensaje/);
  const priority = { ...ready("prioritario"), messages: [piece(), piece({ delayMinutes: 30 })] };
  assert.deepEqual(validateStep(2, priority, { now, audience: summary(priority) }), []);
  const noWait = { ...priority, messages: [piece(), piece({ delayMinutes: 0 })] };
  assert.match(validateStep(2, noWait, { now, audience: summary(noWait) }).join(" "), /espera/);
  const many = { ...priority, messages: Array.from({ length: 6 }, (_, i) => piece({ delayMinutes: i ? 10 : 0 })) };
  assert.match(validateStep(2, many, { now, audience: summary(many) }).join(" "), /Como mucho 5 mensajes/);
});

test("paso 3: fecha futura, límites, desenvío y automáticos", () => {
  const w = ready("prioritario");
  const a = summary(w);
  assert.match(validateStep(3, { ...w, schedule: { mode: "fecha", at: null } }, { now, audience: a }).join(" "), /fecha y hora/);
  assert.match(validateStep(3, { ...w, schedule: { mode: "fecha", at: ago(1) } }, { now, audience: a }).join(" "), /futura/);
  assert.deepEqual(validateStep(3, { ...w, schedule: { mode: "fecha", at: new Date(now.getTime() + 2 * HOUR).toISOString() } }, { now, audience: a }), []);
  assert.match(validateStep(3, { ...w, limits: { maxPerFan: 0, windowHours: 24, cooldownHours: 0 } }, { now, audience: a }).join(" "), /Límite por fan/);
  assert.match(validateStep(3, { ...w, limits: { maxPerFan: 1, windowHours: 24, cooldownHours: 500 } }, { now, audience: a }).join(" "), /Enfriamiento/);
  assert.match(validateStep(3, { ...w, unsend: { enabled: true, hours: 0, minutes: 0 } }, { now, audience: a }).join(" "), /al menos 1 minuto/);
  assert.match(validateStep(3, { ...w, unsend: { enabled: true, hours: 1, minutes: 75 } }, { now, audience: a }).join(" "), /minutos de 0 a 59/);
  assert.deepEqual(validateStep(3, { ...w, unsend: { enabled: true, hours: 12, minutes: 30 } }, { now, audience: a }), []);
  assert.match(validateStep(3, { ...w, skipAfterAutoHours: -1 }, { now, audience: a }).join(" "), /automáticos/);
});

test("pasar de prioritario a general avisa de lo que se pierde y lo quita", () => {
  const p: MassWizard = { ...ready("prioritario"), messages: [piece(), piece({ delayMinutes: 30 })], unsend: { enabled: true, hours: 2, minutes: 0 }, audience: { ...ready().audience, online: "solo-online", onlyActive: true } };
  const lost = lostOnGeneral(p);
  assert.equal(lost.length, 4);
  const g = toGeneral(p);
  assert.equal(g.kind, "general");
  assert.equal(g.messages.length, 1);
  assert.equal(g.audience.online, "todos");
  assert.equal(g.audience.onlyActive, false);
  assert.equal(g.unsend.enabled, false);
  assert.deepEqual(lostOnGeneral(g), []);
  assert.deepEqual(lostOnGeneral(ready("prioritario")), [], "un prioritario sin extras no necesita aviso");
});

test("paso 4 junta todos los errores; el resumen dice tipo, a quién, qué, cuándo y que guardar no envía", () => {
  assert.ok(validateStep(4, emptyWizard(), { now, audience: null }).length >= 2);
  const w: MassWizard = {
    ...ready("prioritario"),
    audience: { ...ready().audience, include: ["whale", "top"], exclude: ["freeloader"], spendCents: { min: 5_000, max: null } },
    messages: [piece({ vaultIds: ["v1"], ppvVaultIds: ["v1"], prices: { whale: 2_500 } }), piece({ body: "¿Lo viste?", delayMinutes: 45 })],
    schedule: { mode: "fecha", at: "2026-12-03T20:00:00Z" },
    unsend: { enabled: true, hours: 24, minutes: 0 },
  };
  const text = summarizeWizard(w, { audience: summary(w), listLabel: (id) => (id === "whale" ? "Whale" : id === "top" ? "Top" : "Freeloader"), timeZone: "Europe/Madrid" });
  assert.match(text, /^Masivo prioritario\. Va a 2 fans: los fans de «Whale» y «Top», sin «Freeloader», con un gasto desde 50 \$/);
  assert.match(text, /Mensaje 1: .*con 1 medio \(1 PPV\)/);
  assert.match(text, /Whale \(1\) PPV 25 \$ y Top spender \(1\) gratis/);
  assert.match(text, /Mensaje 2 \(45 min después\)/);
  assert.match(text, /3 dic.*21:00.*Europe\/Madrid/);
  assert.match(text, /Retira lo gratis y los PPV sin comprar a las 24 h 0 min/);
  assert.match(text, /Si el fan responde, no recibe los mensajes que quedan/);
  assert.match(text, /Quita a quien ya compró ese PPV/);
  assert.match(text, /no se envía/);
});

test("normalizeWizard rehace lo que llega del navegador; el general sale sin extras del prioritario", () => {
  const w = normalizeWizard({ name: 3, audience: { include: ["whale", 5], spendCents: { min: "100", max: "x" }, online: "solo-online" }, messages: [{ body: "hola", prices: { whale: "500" } }], schedule: { mode: "fecha" }, unsend: { enabled: true } });
  assert.equal(w.kind, "general");
  assert.equal(w.name, "");
  assert.deepEqual(w.audience.include, ["whale"]);
  assert.equal(w.audience.spendCents.min, 100);
  assert.ok(Number.isNaN(w.audience.spendCents.max));
  assert.equal(w.audience.online, "todos");
  assert.equal(w.unsend.enabled, false);
  assert.equal(w.messages[0]!.prices.whale, 500);
  assert.equal(w.stopOnReply, true);
  assert.equal(w.excludeBoughtPpv, true);
  assert.deepEqual(w.schedule, { mode: "fecha", at: null });
  assert.match(validateStep(1, w, { now, audience: null }).join(" "), /Gasto: valor fuera de rango/);
  const p = normalizeWizard({ kind: "prioritario", audience: { online: "sin-online" }, messages: [{ body: "a" }, { body: "b", delayMinutes: "20" }], stopOnReply: false, unsend: { enabled: true, hours: "3", minutes: "15" } });
  assert.equal(p.kind, "prioritario");
  assert.equal(p.audience.online, "sin-online");
  assert.equal(p.messages[1]!.delayMinutes, 20);
  assert.equal(p.stopOnReply, false);
  assert.deepEqual(p.unsend, { enabled: true, hours: 3, minutes: 15 });
  const twoGeneral = normalizeWizard({ messages: [{ body: "a" }, { body: "b" }] });
  assert.equal(twoGeneral.messages.length, 2, "no se borra en silencio: lo marca validateStep");
});

// DATOS DE PRUEBA
const row = (patch: Partial<MassRow>): MassRow => ({
  id: "r", creatorId: "c", name: "Masivo", body: "Hola", sendAt: null, createdAt: "2026-11-30T10:00:00Z", senderName: "Ana",
  attachments: 0, minPriceCents: null, maxPriceCents: null, status: "borrador", kind: "general", priority: false, recipients: 3, messages: 1, ...patch,
});
const ROWS = [
  row({ id: "a", name: "Viernes PPV", minPriceCents: 1_000, maxPriceCents: 2_500, status: "programado", sendAt: "2026-12-05T19:00:00Z", kind: "prioritario", priority: true }),
  row({ id: "b", name: "Saludo", body: "buenos días", senderName: "Luis" }),
  row({ id: "c", name: "Pausado", status: "pausado", createdAt: "2026-11-01T10:00:00Z" }),
];

test("lista: chips, búsqueda, estado, remitente, precio y fecha", () => {
  const ids = (filter: Partial<typeof EMPTY_FILTER>) => filterMassRows(ROWS, { ...EMPTY_FILTER, ...filter }, "Europe/Madrid").map((item) => item.id);
  assert.deepEqual(ids({}), ["a", "b", "c"]);
  assert.deepEqual(ids({ chip: "prioritarios" }), ["a"]);
  assert.deepEqual(ids({ chip: "generales" }), ["b", "c"]);
  assert.deepEqual(ids({ chip: "of" }), []);
  assert.deepEqual(ids({ search: "DÍAS" }), ["b"]);
  assert.deepEqual(ids({ status: "pausado" }), ["c"]);
  assert.deepEqual(ids({ sender: "Luis" }), ["b"]);
  assert.deepEqual(ids({ priceMin: 20 }), ["a"]);
  assert.deepEqual(ids({ priceMax: 5 }), ["b", "c"]);
  assert.deepEqual(ids({ from: "2026-11-15" }), ["a", "b"]);
  assert.deepEqual(ids({ from: "2026-11-15", to: "2026-11-30" }), ["b"]);
});

test("seguimiento: enviados y pendientes; pausar y reanudar", () => {
  const t = trackingOf(["enviado", "pendiente", "pendiente", "fallido"]);
  assert.deepEqual(t, { total: 4, enviados: 1, pendientes: 2, fallidos: 1, omitidos: 0, enviando: 0, comprobar: 0, progress: 25 });
  const c = trackingOf(["enviado", "enviando", "comprobar"]);
  assert.equal(c.enviando, 1);
  assert.equal(c.comprobar, 1);
  assert.equal(trackingOf([]).progress, null);
  assert.deepEqual(nextRunState("listo", "pausar", 2), { ok: true, state: "pausado" });
  assert.equal(nextRunState("pausado", "pausar", 2).ok, false);
  assert.deepEqual(nextRunState("pausado", "reanudar", 2), { ok: true, state: "listo" });
  assert.equal(nextRunState("pausado", "reanudar", 0).ok, false);
  assert.equal(nextRunState("listo", "reanudar", 2).ok, false);
});

test("normalizeWizard conserva un medio gratis y otro de pago con su precio", () => {
  const raw = { ...emptyWizard(), name: "Mezcla", messages: [{ body: "Hola", vaultIds: ["m1", "m2"], ppvVaultIds: ["m2"], prices: { whale: 1_000 }, delayMinutes: 0 }] };
  const back = normalizeWizard(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(back.messages[0]?.vaultIds, ["m1", "m2"]);
  assert.deepEqual(back.messages[0]?.ppvVaultIds, ["m2"]);
  assert.deepEqual(back.messages[0]?.prices, { whale: 1_000 });
});
