import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAlertFeed } from "../notify/live-feed.ts";
import { noteOnlineRead, pickWhaleAlerts, WHALE_MIN_CENTS } from "../notify/whale-online.ts";
import { migratedDb } from "./pg-all.ts";

const T0 = new Date("2026-11-30T10:00:00Z");
const min = (m: number) => new Date(T0.getTime() + m * 60_000);

test("pickWhaleAlerts: línea base, corte en 201 $, ya en línea y gasto desconocido", () => {
  const fans = [
    { fanKey: "w", fanName: "Whale", spentCents: WHALE_MIN_CENTS },
    { fanKey: "t", fanName: "Top", spentCents: WHALE_MIN_CENTS - 1 },
    { fanKey: "n", fanName: "Sin gasto", spentCents: null },
  ];
  const base = { now: T0.getTime(), fans, seen: [], storedSpend: new Map<string, number | null>() };
  assert.deepEqual(pickWhaleAlerts({ ...base, prevReadAt: null }), []);
  assert.deepEqual(pickWhaleAlerts({ ...base, prevReadAt: T0.getTime() - 60_000 }).map((a) => a.fanKey), ["w"]);
  const already = [{ fanKey: "w", lastSeenAt: T0.getTime() - 60_000, lastAlertAt: null }];
  assert.deepEqual(pickWhaleAlerts({ ...base, prevReadAt: T0.getTime() - 60_000, seen: already }), []);
  const recent = [{ fanKey: "w", lastSeenAt: T0.getTime() - 3_600_000, lastAlertAt: T0.getTime() - 3_600_000 }];
  assert.deepEqual(pickWhaleAlerts({ ...base, prevReadAt: T0.getTime() - 60_000, seen: recent }), []);
  const stored = new Map<string, number | null>([["n", 30_000]]);
  assert.deepEqual(pickWhaleAlerts({ ...base, prevReadAt: T0.getTime() - 60_000, storedSpend: stored }).map((a) => a.fanKey).sort(), ["n", "w"]);
});

test("noteOnlineRead: la primera lectura no avisa, el whale que aparece sí, una sola vez, y solo ve su creadora quien la tiene", async () => {
  const { db, sql } = await migratedDb();
  try {
    const whale = { fanKey: "w1", fanName: "Gran Whale", spentCents: 36_000 }; // neto; el CRM enseña 450 $
    const low = { fanKey: "l1", fanName: "Low", spentCents: 1_500 };
    assert.equal((await noteOnlineRead(sql, "c-1", [whale, low], T0)).alerted, 0);
    // Sigue en línea: nada nuevo.
    assert.equal((await noteOnlineRead(sql, "c-1", [whale, low], min(10))).alerted, 0);
    // Se va y vuelve a los 20 minutos: no se le avisó nunca, pero tampoco había aviso previo que bloquee. Avisa.
    assert.equal((await noteOnlineRead(sql, "c-1", [low], min(20))).alerted, 0);
    assert.equal((await noteOnlineRead(sql, "c-1", [whale, low], min(30))).alerted, 1);
    // Entra y sale otra vez dentro de las 4 h: no repite.
    await noteOnlineRead(sql, "c-1", [], min(40));
    assert.equal((await noteOnlineRead(sql, "c-1", [whale], min(50))).alerted, 0);
    // Otra creadora tiene su propia línea base.
    assert.equal((await noteOnlineRead(sql, "c-2", [{ fanKey: "x", fanName: "X", spentCents: 79_200 }], min(60))).alerted, 0);
    await noteOnlineRead(sql, "c-2", [], min(61));
    assert.equal((await noteOnlineRead(sql, "c-2", [{ fanKey: "x", fanName: "X", spentCents: 79_200 }], min(62))).alerted, 1);

    const since = new Date(Date.now() - 60_000).toISOString();
    const rows = await sql.query<{ creator_id: string }>("select creator_id from of_whale_alert order by id");
    assert.deepEqual(rows.map((r) => r.creator_id), ["c-1", "c-2"]);
    await sql.query("update of_whale_alert set created_at = now()");
    const chatter = await loadAlertFeed(sql, { creatorIds: ["c-1"], since, allowMessages: true });
    assert.deepEqual(chatter.events.map((e) => [e.kind, e.creatorId, e.fanName, e.amountCents]), [["whale", "c-1", "Gran Whale", 45_000]]);
    assert.equal(chatter.events[0]?.threadKey, "w1");
    const noPerm = await loadAlertFeed(sql, { creatorIds: ["c-1"], since, allowMessages: false });
    assert.deepEqual(noPerm.events, []);
    const owner = await loadAlertFeed(sql, { creatorIds: null, since, allowMessages: true });
    assert.equal(owner.events.filter((e) => e.kind === "whale").length, 2);
  } finally {
    await db.close();
  }
});

test("noteOnlineRead usa el gasto guardado si la lectura no lo trae y no avisa sin ningún gasto", async () => {
  const { db, sql } = await migratedDb();
  try {
    await sql.query("insert into of_fan_read (creator_id, fan_key, handle, display_name, status, spent_cents, synced_at) values ('c-1','a','a','Con gasto','active',24000,now()), ('c-1','b','b','Sin gasto','active',null,now())");
    await noteOnlineRead(sql, "c-1", [], T0);
    const fans = [
      { fanKey: "a", fanName: "Con gasto", spentCents: null },
      { fanKey: "b", fanName: "Sin gasto", spentCents: null },
      { fanKey: "z", fanName: "Desconocido", spentCents: null },
    ];
    assert.equal((await noteOnlineRead(sql, "c-1", fans, min(5))).alerted, 1);
    const rows = await sql.query<{ fan_key: string; spent_cents: number }>("select fan_key, spent_cents from of_whale_alert");
    assert.deepEqual(rows, [{ fan_key: "a", spent_cents: 30000 }]);
  } finally {
    await db.close();
  }
});
