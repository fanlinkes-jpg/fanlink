import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFanSpend, loadPaidPpv, loadSmartFans } from "../campaigns/smart-data.ts";
import { fansInGroup } from "../../../src/lib/smart-lists.ts";
import { migratedDb } from "./pg-all.ts";

const now = new Date("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

test("las listas leen la base y no mezclan creadoras", async () => {
  const { db, sql } = await migratedDb();
  try {
    const fan = (creator: string, key: string, spent: number) =>
      sql.query(
        "insert into of_fan_read (creator_id, fan_key, display_name, status, spent_cents, synced_at) values ($1,$2,$3,'active',$4,now())",
        [creator, key, `Fan ${key}`, spent],
      );
    await fan("c-1", "w1", 30_000);
    await fan("c-1", "w2", 30_000);
    await fan("c-1", "low", 2_000);
    await fan("c-2", "w1", 30_000);
    const msg = (creator: string, key: string, k: string, fromFan: boolean, days: number, price: number | null, bought: boolean | null) =>
      sql.query(
        `insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, price_cents, purchased)
         values ($1,$2,$3,$4,$5,'x',$6,now(),$7,$8)`,
        [creator, k, key, key, fromFan, ago(days), price, bought],
      );
    await msg("c-1", "w1", "m1", true, 70, null, null);
    await msg("c-1", "w2", "m2", true, 2, null, null);
    await msg("c-1", "w1", "m3", false, 71, 1500, true);
    await msg("c-1", "low", "m4", false, 5, 2500, false);
    await msg("c-2", "w1", "m5", true, 1, null, null);
    await sql.query(
      "insert into of_transaction (creator_id, tx_key, occurred_at, gross_cents, kind, fan_key, currency, synced_at) values ('c-1','t1',$1,1500,'message','w1','USD',now()), ('c-1','t2',$2,999,'renewal','low','USD',now())",
      [ago(71), ago(3)],
    );
    await sql.query("insert into of_fan_profile (creator_id, fan_key, nickname, updated_by) values ('c-1','w1','Willy','u')");

    const fans = await loadSmartFans(sql, "c-1");
    assert.equal(fans.length, 3);
    assert.equal(fans.find((f) => f.fanKey === "w1")?.nickname, "Willy");
    assert.equal(fans.find((f) => f.fanKey === "w1")?.spentCents, 37_500);
    assert.equal(fans.find((f) => f.fanKey === "w1")?.tipsCents, null);
    const recover = fansInGroup(fans, "recuperar", { now }).fans.map((f) => f.fanKey);
    assert.deepEqual(recover, ["w1"]);
    const inactive = fansInGroup(fans, "inactivos", { now });
    assert.deepEqual(inactive.fans.map((f) => f.fanKey), ["w1"]);
    assert.equal(inactive.sinDatos, 0);
    const other = await loadSmartFans(sql, "c-2");
    assert.deepEqual(fansInGroup(other, "recuperar", { now }).fans, []);
    assert.deepEqual(await loadPaidPpv(sql, "c-1"), [{ fanKey: "w1", priceCents: 1500 }]);
    assert.deepEqual(await loadPaidPpv(sql, "c-2"), []);
    // El PPV propio sin marca de pagado en el chat (OnlyFans no la da) cuenta si hay un movimiento «message».
    await sql.query(
      "insert into of_transaction (creator_id, tx_key, occurred_at, gross_cents, kind, fan_key, currency, synced_at) values ('c-1','t3',$1,1477,'message','low','USD',now()), ('c-1','t4',$1,500,'tip','low','USD',now())",
      [ago(2)],
    );
    const paid = (await loadPaidPpv(sql, "c-1")).sort((a, b) => a.priceCents - b.priceCents);
    assert.deepEqual(paid, [{ fanKey: "low", priceCents: 1477 }, { fanKey: "w1", priceCents: 1500 }]);
    const spend = await loadFanSpend(sql, "c-1");
    // OnlyFans da el neto (2000): el CRM enseña el bruto, neto / 0,8.
    assert.equal(spend.get("low"), 2500);
    assert.equal(spend.has("zzz"), false);
  } finally {
    await db.close();
  }
});

test("propinas y compras vistas en el chat (event_kind) dan fecha de última compra y marcan que da propinas", async () => {
  const { db, sql } = await migratedDb();
  try {
    await sql.query(
      "insert into of_fan_read (creator_id, fan_key, display_name, status, spent_cents, synced_at) values ('c-1','tip','T','active',4000,now()), ('c-1','nada','N','active',4000,now())",
    );
    await sql.query(
      `insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, event_kind, event_cents)
       values ('c-1','e1','tip','tip',true,'propina',$1,now(),'propina',1000), ('c-1','e2','tip','tip',true,'compra',$2,now(),'compra',2000)`,
      [ago(40), ago(4)],
    );
    const fans = await loadSmartFans(sql, "c-1");
    const tip = fans.find((fan) => fan.fanKey === "tip")!;
    assert.equal(tip.lastPurchaseAt, ago(4));
    assert.equal(tip.tipsCents, 1000, "una propina vista en el chat ya dice que da propinas");
    const nada = fans.find((fan) => fan.fanKey === "nada")!;
    assert.equal(nada.tipsCents, null, "sin dato no se inventa un 0");
    assert.equal(nada.lastPurchaseAt, null);
  } finally {
    await db.close();
  }
});
