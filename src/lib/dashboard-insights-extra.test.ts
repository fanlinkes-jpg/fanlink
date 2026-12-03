import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chattersOf,
  creatorRowsOf,
  leaderboardOf,
  newSubsOf,
  onlineOf,
  ppvConversionOf,
  responseOf,
  segmentRevenueOf,
  shiftGroupOf,
  subscriberFlowOf,
  summaryOf,
  type InsightData,
  type InsightQuery,
} from "./dashboard-insights.ts";
import type { ShiftSlot } from "./staff-shifts.ts";

/**
 * Datos de prueba (inventados) con la forma de lo que hay en el Mac: tres creadoras, el corte solo trae
 * suscripciones de una, los PPV y propinas salen de las notificaciones de compra, sin gráfico de posts,
 * referidos ni directos. 28/11/2026 20:30 Madrid; último corte 16:00.
 */
const NOW = new Date("2026-11-28T19:30:00Z");
const CUT = new Date("2026-11-28T15:00:00Z");
const Q: InsightQuery = { from: "2026-10-30", to: "2026-11-28", basis: "gross", granularity: "day" };
const week = (start: number | null, end: number | null): ShiftSlot[] =>
  Array.from({ length: 7 }, (_, weekday) => ({ weekday, off: start == null, startMinutes: start, endMinutes: end }));

function realistic(): InsightData {
  return {
    creators: [
      { id: "c-jose", name: "Jose · general", tag: "general" },
      { id: "c-rabbit", name: "Baby Rabbit · general", tag: "general" },
      { id: "c-allison", name: "Allison Miller · general", tag: "general" },
    ],
    earnings: [
      { creatorId: "c-jose", day: "2026-11-10", kind: "subscription", amountCents: 4_541 },
      { creatorId: "c-jose", day: "2026-11-20", kind: "subscription", amountCents: 4_000 },
    ],
    transactions: [
      // Notificaciones de compra (ya filtradas por canal en el store).
      { creatorId: "c-allison", key: "notif:a1", at: "2026-11-20T21:10:00Z", grossCents: 2_500, netCents: null, kind: "ppv", fanKey: "901" },
      { creatorId: "c-allison", key: "notif:a2", at: "2026-11-21T22:00:00Z", grossCents: 1_500, netCents: null, kind: "ppv", fanKey: "902" },
      { creatorId: "c-allison", key: "notif:a3", at: "2026-11-22T20:00:00Z", grossCents: 1_000, netCents: null, kind: "tip", fanKey: "901" },
      { creatorId: "c-rabbit", key: "notif:r1", at: "2026-11-25T18:00:00Z", grossCents: 3_000, netCents: null, kind: "ppv", fanKey: "801" },
      { creatorId: "c-rabbit", key: "notif:r2", at: "2026-11-26T18:00:00Z", grossCents: 999, netCents: null, kind: "subscription", fanKey: "802" },
    ],
    fans: [
      { creatorId: "c-allison", fanKey: "901", name: "Mike", handle: "mike", status: "active", subscribedAt: "2026-06-01T00:00:00Z", expiresAt: null, renewAuto: true, spentCents: 25_000 },
      { creatorId: "c-allison", fanKey: "902", name: "Tom", handle: "tom", status: "active", subscribedAt: "2026-11-15T10:00:00Z", expiresAt: null, renewAuto: true, spentCents: 1_500 },
      { creatorId: "c-allison", fanKey: "903", name: "Leo", handle: "leo", status: "expired", subscribedAt: "2026-09-01T00:00:00Z", expiresAt: "2026-11-18T00:00:00Z", renewAuto: false, spentCents: 0 },
      { creatorId: "c-rabbit", fanKey: "801", name: "Dan", handle: "dan", status: "active", subscribedAt: null, expiresAt: null, renewAuto: null, spentCents: 7_000 },
      // El mismo id de fan en dos creadoras: nunca se mezcla.
      { creatorId: "c-jose", fanKey: "901", name: "Mike (Jose)", handle: "mike", status: "active", subscribedAt: "2025-01-01T00:00:00Z", expiresAt: null, renewAuto: true, spentCents: 500 },
    ],
    fansSyncedCreatorIds: ["c-allison", "c-rabbit", "c-jose"],
    earningsSyncedCreatorIds: ["c-jose", "c-allison"],
    messages: [
      { creatorId: "c-allison", key: "m1", threadKey: "901", fanKey: "901", at: "2026-11-20T20:00:00Z", fromFan: true, priceCents: null, purchased: null, authorId: null, massId: null },
      { creatorId: "c-allison", key: "m2", threadKey: "901", fanKey: "901", at: "2026-11-20T20:10:00Z", fromFan: false, priceCents: 2_500, purchased: null, authorId: "u-ana", massId: null },
      { creatorId: "c-allison", key: "m3", threadKey: "902", fanKey: "902", at: "2026-11-21T21:00:00Z", fromFan: true, priceCents: null, purchased: null, authorId: null, massId: null },
      { creatorId: "c-allison", key: "m4", threadKey: "902", fanKey: "902", at: "2026-11-21T21:30:00Z", fromFan: false, priceCents: 1_500, purchased: null, authorId: "u-ana", massId: null },
      { creatorId: "c-allison", key: "m5", threadKey: "903", fanKey: "903", at: "2026-11-22T10:00:00Z", fromFan: false, priceCents: 4_000, purchased: null, authorId: "u-ana", massId: null },
      { creatorId: "c-rabbit", key: "m6", threadKey: "801", fanKey: "801", at: "2026-11-25T17:00:00Z", fromFan: false, priceCents: 3_000, purchased: null, authorId: "u-bea", massId: null },
      { creatorId: "c-rabbit", key: "m7", threadKey: "801", fanKey: "801", at: "2026-11-28T18:00:00Z", fromFan: true, priceCents: null, purchased: null, authorId: null, massId: null },
    ],
    attributions: [
      { saleKey: "notif:c-allison:a1", creatorId: "c-allison", fanKey: "901", kind: "ppv", at: "2026-11-20T21:10:00Z", grossCents: 2_500, chatterId: "u-ana", chatterName: "Ana" },
      { saleKey: "notif:c-allison:a2", creatorId: "c-allison", fanKey: "902", kind: "ppv", at: "2026-11-21T22:00:00Z", grossCents: 1_500, chatterId: "u-ana", chatterName: "Ana" },
      { saleKey: "notif:c-allison:a3", creatorId: "c-allison", fanKey: "901", kind: "tip", at: "2026-11-22T20:00:00Z", grossCents: 1_000, chatterId: "u-ana", chatterName: "Ana" },
      { saleKey: "notif:c-rabbit:r1", creatorId: "c-rabbit", fanKey: "801", kind: "ppv", at: "2026-11-25T18:00:00Z", grossCents: 3_000, chatterId: "u-bea", chatterName: "Bea" },
    ],
    staff: [
      { id: "u-ana", name: "Ana", roleLabel: "Chatter", lastSeenAt: null, week: week(8 * 60, 16 * 60) },
      { id: "u-bea", name: "Bea", roleLabel: "Chatter", lastSeenAt: null, week: week(16 * 60, 24 * 60) },
    ],
    snapshots: [
      // Lectura del corte de las 16:00 hecha a las 20:11 (arranque): antes no contaba por el margen de 15 min.
      { creatorId: "c-jose", metric: "online", takenAt: "2026-11-28T19:11:00Z", value: 4 },
      { creatorId: "c-allison", metric: "online", takenAt: "2026-11-28T19:20:00Z", value: 9 },
      { creatorId: "c-allison", metric: "online", takenAt: "2026-11-27T19:20:00Z", value: 7 },
      { creatorId: "c-allison", metric: "online", takenAt: "2026-11-27T19:50:00Z", value: 5 },
    ],
    subEvents: [
      { creatorId: "c-rabbit", key: "s1", fanKey: "802", at: "2026-11-26T17:59:00Z", type: "new" },
      { creatorId: "c-rabbit", key: "s2", fanKey: "803", at: "2026-11-27T10:00:00Z", type: "new" },
      { creatorId: "c-jose", key: "s3", fanKey: "701", at: "2026-11-12T10:00:00Z", type: "renewal" },
      { creatorId: "c-jose", key: "s4", fanKey: "702", at: "2026-11-13T10:00:00Z", type: "churn" },
    ],
    fanNames: { "c-rabbit|802": "Pablo", "c-rabbit|801": "Dan" },
  };
}

test("Suscriptores nuevos: lista de fans + avisos de suscripción, sin duplicar ni mezclar creadoras", () => {
  const view = summaryOf(realistic(), Q, CUT, NOW);
  // Tom (lista de fans, Allison) + 802 y 803 (avisos, Baby Rabbit) = 3.
  assert.equal(view.kpis.newSubs.value, 3);
  const rows = creatorRowsOf(realistic(), Q, CUT).rows;
  assert.equal(rows.find((row) => row.creatorId === "c-rabbit")?.values.newSubscribers, 2);
  assert.equal(rows.find((row) => row.creatorId === "c-allison")?.values.newSubscribers, 1);
  assert.equal(rows.find((row) => row.creatorId === "c-jose")?.values.newSubscribers, 0);
  assert.equal(newSubsOf(realistic(), Q, CUT, NOW).count, 3);
});

test("altas, bajas y renovaciones: cada serie de su fuente; sin fuente es Sin datos", () => {
  const flow = subscriberFlowOf(realistic(), Q, CUT);
  assert.deepEqual(flow.totals, { newSubs: 3, churn: 2, renewals: 1, net: 1 });
  assert.equal(flow.days.find((day) => day.day === "2026-11-18")?.churn, 1);
  const bare = subscriberFlowOf({ ...realistic(), subEvents: [], fans: realistic().fans.filter((fan) => fan.status === "active") }, Q, CUT);
  assert.equal(bare.totals.churn, null);
  assert.equal(bare.totals.renewals, null);
});

test("fans online: última lectura de cada creadora aunque llegue tarde al corte; mapa de calor por hora", () => {
  const view = summaryOf(realistic(), Q, CUT, NOW);
  assert.equal(view.kpis.fansOnline.value, 4 + 9);
  assert.equal(view.online.takenAt, "2026-11-28T19:20:00Z");
  const online = onlineOf(realistic(), Q, NOW);
  // Viernes 27/11 20:xx Madrid (índice 4): media de 7 y 5 = 6.
  assert.equal(online.heatmap?.[4]?.[20], 6);
  // Sábado 28/11 20:xx Madrid (índice 5): Jose 4 + Allison 9.
  assert.equal(online.heatmap?.[5]?.[20], 13);
  assert.equal(onlineOf({ ...realistic(), snapshots: [] }, Q, NOW).now, null);
});

test("posts, referidos y directos sin fuente son Sin datos (null), no 0 $; lo leído suma bien", () => {
  const view = summaryOf(realistic(), Q, CUT, NOW);
  assert.equal(view.kpis.posts.value, null);
  assert.equal(view.kpis.referrals.value, null);
  assert.equal(view.kpis.streams.value, null);
  assert.equal(view.kpis.subs.value, 4_541 + 4_000 + 999);
  assert.equal(view.kpis.messages.value, 2_500 + 1_500 + 3_000);
  assert.equal(view.kpis.tips.value, 1_000);
  assert.equal(view.kpis.purchases.value, 3);
  const withPosts = summaryOf({ ...realistic(), earnings: [...realistic().earnings, { creatorId: "c-jose", day: "2026-11-20", kind: "post", amountCents: 0 }] }, Q, CUT, NOW);
  assert.equal(withPosts.kpis.posts.value, 0);
});

test("ventas por chatter: facturación, PPV vendidos, % compra, media por fan y ranking por turno", () => {
  const { rows } = chattersOf(realistic(), Q, CUT, NOW);
  const ana = rows.find((row) => row.userId === "u-ana")!;
  assert.equal(ana.salesCents, 5_000);
  assert.equal(ana.ppvSent, 3);
  assert.equal(ana.ppvSold, 2);
  assert.ok(Math.abs((ana.conversion ?? 0) - 2 / 3) < 1e-9);
  assert.equal(ana.avgPerFan, 2_500);
  assert.equal(ana.shift, "Mañana · 08:00–16:00");
  assert.equal(ana.shiftRank, 1);
  const bea = rows.find((row) => row.userId === "u-bea")!;
  assert.equal(bea.shift.startsWith("Tarde"), true);
  assert.equal(bea.shiftRank, 1);
  // Neto por defecto: 80 %.
  assert.equal(chattersOf(realistic(), { ...Q, basis: "net" }, CUT, NOW).rows.find((row) => row.userId === "u-ana")?.salesCents, 4_000);
});

test("leaderboard: la agencia ve todo; el chatter ve su fila y de los demás solo puesto, nombre y turno", () => {
  const { rows } = chattersOf(realistic(), Q, CUT, NOW);
  const agency = leaderboardOf(rows);
  assert.deepEqual(agency.map((row) => [row.position, row.name, row.salesCents]), [[1, "Ana", 5_000], [2, "Bea", 3_000]]);
  const bea = leaderboardOf(rows, "u-bea");
  const anaSeen = bea.find((row) => row.userId === "u-ana")!;
  assert.equal(anaSeen.position, 1);
  assert.equal(anaSeen.salesCents, null);
  assert.equal(anaSeen.ppvSold, null);
  assert.equal(anaSeen.conversion, null);
  assert.equal(anaSeen.avgPerFan, null);
  const own = bea.find((row) => row.self)!;
  assert.equal(own.salesCents, 3_000);
  assert.equal(shiftGroupOf(week(null, null)), "Sin turno");
  assert.equal(shiftGroupOf(week(23 * 60, 7 * 60)).startsWith("Noche"), true);
});

test("conversión de PPV: enviados, pagados, % y precio medio pagado", () => {
  // El chat no trae marca de compra: los pagados salen de las compras de PPV.
  const ppv = ppvConversionOf(realistic(), Q, CUT);
  assert.equal(ppv.sent, 4);
  assert.equal(ppv.paid, 3);
  assert.equal(ppv.rate, 0.75);
  assert.equal(ppv.avgPaidCents, Math.round((2_500 + 1_500 + 3_000) / 3));
  assert.equal(ppv.paidSource, "ventas");
  // Con marca de compra en el chat manda el chat.
  const flagged = realistic();
  flagged.messages = flagged.messages.map((message) => (message.key === "m2" ? { ...message, purchased: true } : message.priceCents ? { ...message, purchased: false } : message));
  const chat = ppvConversionOf(flagged, { ...Q, basis: "net" }, CUT);
  assert.deepEqual([chat.sent, chat.paid, chat.rate, chat.avgPaidCents, chat.paidSource], [4, 1, 0.25, 2_000, "chat"]);
  assert.equal(ppvConversionOf({ ...realistic(), messages: [], transactions: [] }, Q, CUT).sent, null);
});

test("ingresos y fans por segmento (Whale, Low, Spender, Freeloader, New)", () => {
  const rows = segmentRevenueOf(realistic(), Q, CUT, NOW)!;
  const by = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(by.whale?.fans, 1);
  assert.equal(by.whale?.cents, 2_500 + 1_000);
  assert.equal(by.low?.fans, 2);
  assert.equal(by.low?.cents, 1_500);
  assert.equal(by.spender?.cents, 3_000);
  assert.equal(by.freeloader?.fans, 1);
  assert.equal(by.new?.fans, 1);
  assert.equal(by.new?.cents, 1_500);
  // Suscripciones sin fan (gráfico del corte) y el fan 802 sin ficha: «unknown».
  assert.equal(by.unknown?.cents, 4_541 + 4_000 + 999);
  assert.equal(segmentRevenueOf({ ...realistic(), fansSyncedCreatorIds: [] }, Q, CUT, NOW), null);
});

test("tiempo de respuesta y chats sin contestar", () => {
  const r = responseOf(realistic(), Q, CUT, NOW);
  assert.equal(r.avgMinutes, 20);
  assert.equal(r.medianMinutes, 20);
  assert.equal(r.unansweredCount, 1);
  assert.equal(r.unanswered[0]?.name, "Dan");
  assert.equal(r.unanswered[0]?.waitingMinutes, 90);
  assert.equal(responseOf({ ...realistic(), messages: [] }, Q, CUT, NOW).unansweredCount, null);
});

test("top 10 fans: por gasto real de la ficha, con creadora y sin mezclar el mismo id entre creadoras", () => {
  const view = summaryOf(realistic(), Q, CUT, NOW);
  assert.equal(view.topFans[0]?.creatorId, "c-allison");
  assert.equal(view.topFans[0]?.fanKey, "901");
  assert.equal(view.topFans[0]?.cents, 3_500);
  assert.equal(view.topFans[0]?.lifetimeCents, 25_000);
  assert.equal(view.topFans[0]?.name, "Mike");
  const joseMike = view.topFans.find((fan) => fan.creatorId === "c-jose" && fan.fanKey === "901");
  assert.equal(joseMike?.name, "Mike (Jose)");
  assert.equal(view.topFans.find((fan) => fan.fanKey === "802")?.name, "Pablo");
});

test("comparativa entre creadoras: facturación por creadora y canal", () => {
  const { rows } = creatorRowsOf(realistic(), Q, CUT);
  const by = Object.fromEntries(rows.map((row) => [row.creatorId, row.values]));
  assert.equal(by["c-jose"]?.total, 8_541);
  assert.equal(by["c-allison"]?.total, 5_000);
  assert.equal(by["c-rabbit"]?.total, 3_999);
});

test("PPV masivos no cuentan como enviados", () => {
  const data = realistic();
  data.messages = [
    ...data.messages,
    { creatorId: "c-allison", key: "mass-1", threadKey: "901", fanKey: "901", at: "2026-11-25T12:00:00Z", fromFan: false, priceCents: 2_000, purchased: false, authorId: "u-1", massId: "m-lote" },
  ];
  const ppv = ppvConversionOf(data, Q, CUT);
  assert.equal(ppv.sent, 4);
});

test("el top de fans prioriza el gasto real de la ficha frente a una compra suelta del rango", () => {
  const data = realistic();
  data.fans = [
    ...data.fans,
    { creatorId: "c-allison", fanKey: "999", name: "Ballena", handle: "ballena", status: "active", subscribedAt: "2025-01-01T00:00:00Z", expiresAt: null, renewAuto: true, spentCents: 120_000 },
  ];
  const view = summaryOf(data, Q, CUT, NOW);
  assert.equal(view.topFans[0]?.fanKey, "999");
  assert.equal(view.topFans[0]?.lifetimeCents, 120_000);
  assert.equal(view.topFans[0]?.cents, 0);
  assert.equal(view.topFans[0]?.purchases, 0);
});
