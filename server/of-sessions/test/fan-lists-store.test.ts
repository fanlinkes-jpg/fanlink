import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_LISTS, CriteriaError } from "../../../src/lib/fan-lists.ts";
import {
  criteriaById, dataGaps, deleteCustomList, ensureBaseLists, listFanLists, memberKeys, refreshFanLists, refreshIfStale, resetBaseCriteria, saveBaseCriteria, saveCustomList,
} from "../campaigns/fan-lists-store.ts";
import { migratedDb } from "./pg-all.ts";

const now = new Date("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

async function seed(sql: Awaited<ReturnType<typeof migratedDb>>["sql"]) {
  // Gastos en neto de OnlyFans: el CRM enseña neto / 0,8.
  const fan = (creator: string, key: string, net: number | null, status: string, subDays: number | null, renew: boolean | null) =>
    sql.query(
      "insert into of_fan_read (creator_id, fan_key, display_name, status, spent_cents, subscribed_at, renew_auto, synced_at) values ($1,$2,$3,$4,$5,$6,$7,now())",
      [creator, key, `Fan ${key}`, status, net, subDays == null ? null : ago(subDays), renew],
    );
  await fan("c-1", "ballena", 20_000, "active", 300, true); // 250 $ en el CRM
  await fan("c-1", "limite", 16_000, "active", 300, false); // 200 $: Top, no Whale
  await fan("c-1", "gratis", 0, "active", 90, true);
  await fan("c-1", "nuevo", 0, "active", 5, true);
  await fan("c-1", "caducado", 2_000, "expired", 200, false);
  await fan("c-2", "ballena", 20_000, "active", 300, true);
  await sql.query(
    "insert into of_transaction (creator_id, tx_key, occurred_at, gross_cents, kind, fan_key, currency, synced_at) values ('c-1','t0',$1,500,'tip','ballena','USD',now()), ('c-1','t1',$2,2000,'message','ballena','USD',now())",
    [ago(300), ago(2)],
  );
  await sql.query(
    "insert into of_chat_thread (creator_id, thread_key, fan_key, synced_at, tips_cents, messages_cents) values ('c-1','th1','limite',now(),0,5000)",
  );
  // Listas de OnlyFans leídas hasta el final: sin esto el estado y la renovación serían «Sin datos».
  for (const creator of ["c-1", "c-2"]) {
    for (const key of ["active", "expired", "following", "rebill_on", "rebill_off"]) {
      await sql.query("insert into of_list_sync (creator_id, list_key, fans_count, complete) values ($1,$2,0,true)", [creator, key]);
    }
  }
  await sql.query("insert into of_list_member (creator_id, list_key, fan_key) values ('c-1','rebill_on','ballena'), ('c-1','rebill_off','limite'), ('c-1','following','ballena'), ('c-1','following','caducado')");
}

const key = (lists: Awaited<ReturnType<typeof listFanLists>>, base: string) => lists.find((item) => item.baseKey === base)!;

test("las listas base se crean solas por creadora, sin duplicarse, y no se mezclan", async () => {
  const { db, sql } = await migratedDb();
  try {
    await ensureBaseLists(sql, "c-1");
    await ensureBaseLists(sql, "c-1");
    const one = await listFanLists(sql, "c-1");
    const two = await listFanLists(sql, "c-2");
    assert.equal(one.length, BASE_LISTS.length);
    assert.equal(two.length, BASE_LISTS.length);
    assert.deepEqual(one.map((l) => l.kind), one.map(() => "base"));
    assert.equal(new Set([...one, ...two].map((l) => l.id)).size, BASE_LISTS.length * 2);
    assert.ok(one.some((l) => l.baseKey === "seguidos") && one.some((l) => l.baseKey === "caducados"));
  } finally {
    await db.close();
  }
});

test("el cálculo usa el gasto del CRM (bruto), guarda los miembros y un fan está en varias listas", async () => {
  const { db, sql } = await migratedDb();
  try {
    await seed(sql);
    const lists = await refreshFanLists(sql, "c-1", now);
    const members = async (base: string) => (await memberKeys(sql, key(lists, base).id)).sort();
    assert.deepEqual(await members("whale"), ["ballena"]);
    assert.deepEqual(await members("top"), ["limite"]);
    assert.deepEqual(await members("freeloader"), ["gratis", "nuevo"], "Freeloader = 0 $, también los recién suscritos");
    assert.deepEqual(await members("low"), ["caducado"], "25 $ es Low; los de 0 $ nunca");
    assert.deepEqual(await members("nuevos"), ["nuevo"]);
    assert.deepEqual(await members("caducados-con-gasto"), ["caducado"]);
    assert.deepEqual(await members("gasto-7d"), ["ballena"]);
    assert.deepEqual(await members("ppv-sin-propinas"), ["limite"]);
    assert.deepEqual(await members("renovacion-off"), ["limite"]);
    assert.ok((await members("fans")).includes("ballena") && (await members("whale")).includes("ballena"));
    assert.equal(key(lists, "whale").count, 1);
    assert.equal(key(lists, "ppv-sin-propinas").noData, 3, "gratis, nuevo y caducado no tienen desglose: Sin datos; ballena tiene una propina en movimientos: da propinas");
    assert.ok(key(lists, "whale").refreshedAt);
    // Otra creadora, sus propias listas: c-2 no recibe fans de c-1.
    const other = await refreshFanLists(sql, "c-2", now);
    assert.deepEqual(await memberKeys(sql, key(other, "whale").id), ["ballena"]);
    assert.equal((await memberKeys(sql, key(other, "top").id)).length, 0);
  } finally {
    await db.close();
  }
});

test("editar los umbrales de una base recalcula, «valores por defecto» los restaura y las cifras malas se rechazan", async () => {
  const { db, sql } = await migratedDb();
  try {
    await seed(sql);
    let lists = await refreshFanLists(sql, "c-1", now);
    const whale = key(lists, "whale");
    await saveBaseCriteria(sql, "c-1", whale.id, { spendOverCents: 22_000 }, "u1");
    lists = await refreshFanLists(sql, "c-1", now);
    assert.equal(key(lists, "whale").criteria.spendOverCents, 22_000);
    assert.equal(key(lists, "whale").count, 1, "250 $ sigue por encima de 220 $");
    await saveBaseCriteria(sql, "c-1", whale.id, { spendOverCents: 30_000 }, "u1");
    lists = await refreshFanLists(sql, "c-1", now);
    assert.equal(key(lists, "whale").count, 0);
    await assert.rejects(() => saveBaseCriteria(sql, "c-1", whale.id, { spendOverCents: -5 }, "u1"), CriteriaError);
    await assert.rejects(() => saveBaseCriteria(sql, "c-1", key(lists, "fans").id, { spendOverCents: 5 }, "u1"), CriteriaError);
    await resetBaseCriteria(sql, "c-1", whale.id, "u1");
    lists = await refreshFanLists(sql, "c-1", now);
    assert.equal(key(lists, "whale").criteria.spendOverCents, 20_000);
    assert.equal(key(lists, "whale").count, 1);
    // No se puede editar la lista base de otra creadora con el id de esta.
    await assert.rejects(() => resetBaseCriteria(sql, "c-2", whale.id, "u1"), CriteriaError);
    // Editar otra base (nuevos) solo cambia los días; lo demás de la regla no se toca.
    await saveBaseCriteria(sql, "c-1", key(lists, "nuevos").id, { subAgeMaxDays: 15, status: "expired" }, "u1");
    lists = await listFanLists(sql, "c-1");
    assert.deepEqual(key(lists, "nuevos").criteria, { subAgeMaxDays: 15 });
  } finally {
    await db.close();
  }
});

test("listas propias: crear, editar, borrar; las base no se borran; límites y permisos de creadora", async () => {
  const { db, sql } = await migratedDb();
  try {
    await seed(sql);
    await assert.rejects(() => saveCustomList(sql, "c-1", { name: "", criteria: { status: "active" } }, "u"), CriteriaError);
    await assert.rejects(() => saveCustomList(sql, "c-1", { name: "Vacía", criteria: {} }, "u"), CriteriaError);
    const made = await saveCustomList(sql, "c-1", { name: "  Mis   fans  ", criteria: { spendOverCents: 1_000, status: "active", subAgeMinDays: 30 } }, "u");
    assert.equal(made.kind, "custom");
    assert.equal(made.name, "Mis fans");
    await refreshFanLists(sql, "c-1", now, made.id);
    assert.deepEqual((await memberKeys(sql, made.id)).sort(), ["ballena", "limite"]);
    const edited = await saveCustomList(sql, "c-1", { id: made.id, name: "Mis fans", criteria: { spendOverCents: 20_000 } }, "u");
    assert.equal(edited.count, null, "al editar queda por recalcular");
    await refreshFanLists(sql, "c-1", now, made.id);
    assert.deepEqual(await memberKeys(sql, made.id), ["ballena"]);
    assert.equal((await criteriaById(sql, "c-1")).has(made.id), true);
    assert.equal((await criteriaById(sql, "c-2")).has(made.id), false);
    // Editar o borrar con la creadora equivocada no hace nada.
    await assert.rejects(() => saveCustomList(sql, "c-2", { id: made.id, name: "x", criteria: { status: "active" } }, "u"), CriteriaError);
    assert.equal(await deleteCustomList(sql, "c-2", made.id), false);
    const baseId = key(await listFanLists(sql, "c-1"), "whale").id;
    assert.equal(await deleteCustomList(sql, "c-1", baseId), false, "una lista base no se borra");
    assert.equal(await deleteCustomList(sql, "c-1", made.id), true);
    assert.equal((await memberKeys(sql, made.id)).length, 0, "los miembros se borran con la lista");
    assert.equal((await listFanLists(sql, "c-1")).length, BASE_LISTS.length);
  } finally {
    await db.close();
  }
});

test("refreshIfStale calcula lo que nunca se calculó o tiene más de 8 horas, y los huecos de datos se cuentan", async () => {
  const { db, sql } = await migratedDb();
  try {
    await seed(sql);
    const first = await refreshIfStale(sql, "c-1", now);
    assert.ok(first.every((l) => l.refreshedAt));
    await sql.query("insert into of_fan_read (creator_id, fan_key, display_name, status, synced_at) values ('c-1','nuevo2','x','active',now())");
    const fresh = await refreshIfStale(sql, "c-1", new Date(now.getTime() + 3_600_000));
    assert.equal(key(fresh, "fans").count, first.find((l) => l.baseKey === "fans")!.count, "con menos de 8 h no recalcula");
    const later = await refreshIfStale(sql, "c-1", new Date(now.getTime() + 9 * 3_600_000));
    assert.equal(key(later, "fans").count, (first.find((l) => l.baseKey === "fans")!.count ?? 0) + 1);
    const gaps = await dataGaps(sql, "c-1");
    assert.equal(gaps.fans, 6);
    assert.equal(gaps.noSpend, 1);
    assert.equal(gaps.noSubscribed, 1);
    assert.equal(gaps.noRenewal, 3, "activos que no están ni en Renew On ni en Renew Off");
    assert.equal(gaps.active, 5);
    assert.equal(gaps.expired, 1);
    assert.equal(gaps.ofLists.length, 5);
    assert.equal(gaps.noBreakdown, 5);
    assert.equal(gaps.hasMovements, true);
    assert.equal((await dataGaps(sql, "c-2")).hasMovements, false);
  } finally {
    await db.close();
  }
});

test("Freeloader guardado con el valor por defecto antiguo (30 días) pasa solo al nuevo; uno editado se respeta", async () => {
  const { db, sql } = await migratedDb();
  try {
    await seed(sql);
    let lists = await listFanLists(sql, "c-1");
    await sql.query("update fan_list set criteria = $2::jsonb where id = $1", [key(lists, "freeloader").id, JSON.stringify({ spendUpToCents: 0, subAgeMinDays: 30 })]);
    lists = await refreshFanLists(sql, "c-1", now);
    assert.deepEqual(key(lists, "freeloader").criteria, { spendUpToCents: 0 });
    assert.equal(key(lists, "freeloader").count, 2);
    await sql.query("update fan_list set criteria = $2::jsonb where id = $1", [key(lists, "freeloader").id, JSON.stringify({ spendUpToCents: 0, subAgeMinDays: 60 })]);
    lists = await listFanLists(sql, "c-1");
    assert.deepEqual(key(lists, "freeloader").criteria, { spendUpToCents: 0, subAgeMinDays: 60 });
  } finally {
    await db.close();
  }
});
