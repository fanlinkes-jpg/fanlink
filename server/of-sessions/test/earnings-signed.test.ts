import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { dashboardViewFor } from "../metrics/dashboard.ts";
import { markersAfterDrain } from "../sync/collect.ts";
import {
  earningsChartPath,
  madridDayRange,
  readSignedEarnings,
  reasonWithoutEarnings,
  saveSignedEarnings,
  shouldReadSignedEarnings,
  resolveSignedEarnings,
  signedEarningsLogLine,
  signedEarningsWarning,
  type SignedEarningsRead,
} from "../sync/earnings-signed.ts";
import type { OfGet } from "../sync/of-user-lists.ts";
import { parseEarningsJson } from "../sync/parse.ts";
import { saveCreatorRead, type ReadSql } from "../sync/store.ts";
import { creatorReport } from "../../../src/lib/creator-metrics.ts";

const NOW = new Date("2026-12-02T08:00:00.000Z"); // 09:00 en Madrid
const here = path.dirname(fileURLToPath(import.meta.url));

async function database(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  for (const file of ["0007_of_reads.sql", "0008_sync_schedule.sql", "0012_extended_read.sql", "0017_tx_cursor_key.sql", "0069_earning_kinds.sql", "0081_of_deleted_creator.sql"]) {
    await pg.exec(await readFile(path.resolve(here, "../../../migrations", file), "utf8"));
  }
  const sql: ReadSql = {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      return (await pg.query<T>(text, params)).rows;
    },
  };
  return { pg, sql };
}

const okPage = (body: unknown) => ({ ok: true as const, status: 200, body, reason: null, stop: false });
const failPage = (status: number | null) => ({ ok: false as const, status, body: null, reason: `fallo ${status}`, stop: status === 401 || status === 429 });
const getOf = (page: Awaited<ReturnType<OfGet>>, seen: string[] = []): OfGet => async (p) => {
  seen.push(p);
  return page;
};

const read = (over: Partial<Parameters<typeof saveCreatorRead>[2]> = {}) => ({
  earnings: [],
  fans: [],
  transactions: [],
  earningsCaptured: false,
  fansCaptured: false,
  reason: "sin datos todavía (ingresos)" as string | null,
  jsonPaths: [],
  ...over,
});

async function earnings(sql: ReadSql, id: string) {
  return sql.query<{ day: string; kind: string; amount_cents: number }>(
    "select to_char(day, 'YYYY-MM-DD') as day, kind, amount_cents from of_earning where creator_id = $1 order by day, kind",
    [id],
  );
}
async function syncState(sql: ReadSql, id: string) {
  const [row] = await sql.query<{ last_status: string; last_reason: string | null; earnings_synced_at: string | null; consecutive_failures: number }>(
    "select last_status, last_reason, earnings_synced_at, consecutive_failures from of_sync_state where creator_id = $1",
    [id],
  );
  return row;
}

// ── Fechas de Madrid ──────────────────────────────────────────────────────────

test("el rango usa días naturales de Madrid, también en los límites de medianoche y del cambio de hora", () => {
  // 23:30 UTC del 1 dic ya es 00:30 del 2 dic en Madrid (invierno, +1).
  assert.deepEqual(madridDayRange(new Date("2026-12-01T23:30:00.000Z"), 3), { start: "2026-11-30", end: "2026-12-02" });
  // 22:30 UTC del 30 jun ya es 00:30 del 1 jul en Madrid (verano, +2).
  assert.deepEqual(madridDayRange(new Date("2026-06-30T22:30:00.000Z"), 1), { start: "2026-07-01", end: "2026-07-01" });
  // 21:59 UTC del 30 jun aún es 30 jun en Madrid.
  assert.equal(madridDayRange(new Date("2026-06-30T21:59:00.000Z"), 1).end, "2026-06-30");
  // Día del cambio de hora (29 mar 2026): sigue siendo un día natural.
  assert.deepEqual(madridDayRange(new Date("2026-03-29T00:30:00.000Z"), 2), { start: "2026-03-28", end: "2026-03-29" });
  // Cruza fin de año y limita días absurdos.
  assert.deepEqual(madridDayRange(new Date("2027-01-02T10:00:00.000Z"), 5), { start: "2026-12-29", end: "2027-01-02" });
  assert.equal(madridDayRange(NOW, 30).start, "2026-11-03");
  assert.equal(madridDayRange(NOW, 100000).start, "2026-09-04");
  assert.equal(madridDayRange(NOW, Number.NaN).start, "2026-11-03");
});

test("la ruta lleva el rango parametrizado y solo un `by` conocido", () => {
  const range = { start: "2026-11-03", end: "2026-12-02" };
  // Misma forma que la URL capturada de Estado de cuenta > Ganancias (stats-capture.test.ts).
  const base = `/api2/v2/earnings/chart?startDate=2026-11-03%2000:00:00&endDate=2026-12-02%2023:59:59&withTotal=true&filter[total_amount]=total_amount`;
  assert.equal(earningsChartPath(range), base);
  assert.equal(earningsChartPath(range, { by: "tips" }), `${base}&by=tips`);
  assert.equal(earningsChartPath(range, { by: "x&y=1" }), base);
  assert.equal(
    earningsChartPath(range, { query: { startKey: "from", endKey: "to", startSuffix: "", endSuffix: "" } }),
    "/api2/v2/earnings/chart?from=2026-11-03&to=2026-12-02",
  );
});

// ── Veredicto de un GET ───────────────────────────────────────────────────────

test("un gráfico con puntos es ok; chartCount (operaciones) nunca es dinero", async () => {
  const seen: string[] = [];
  const body = {
    chartAmount: [{ date: "2026-12-01", count: 12.5 }, { date: "2026-12-02", count: 0 }],
    chartCount: [{ date: "2026-12-01", count: 9000 }, { date: "2026-12-02", count: 7 }],
    total: 12.5,
    gross: 12.5,
  };
  const result = await readSignedEarnings({ get: getOf(okPage(body), seen), now: NOW, days: 7 });
  assert.equal(result.outcome, "ok");
  assert.deepEqual(result.rows.map((row) => [row.day, row.kind, row.amountCents]), [["2026-12-01", "total", 1250], ["2026-12-02", "total", 0]]);
  assert.equal(seen.length, 1);
  assert.match(seen[0] ?? "", /^\/api2\/v2\/earnings\/chart\?startDate=2026-11-26%2000:00:00&endDate=2026-12-02%2023:59:59&withTotal=true&filter\[total_amount\]=total_amount$/);
  assert.equal(result.path, "/api2/v2/earnings/chart");
  assert.deepEqual(result.keys, ["chartAmount", "chartCount", "total", "gross"]);
});

test("un gráfico reconocido y vacío es un cero real (empty); un cero de 0 $ por día también es lectura válida", async () => {
  const empty = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [], chartCount: [], total: 0, gross: 0 })), now: NOW });
  assert.equal(empty.outcome, "empty");
  assert.equal(empty.rows.length, 0);
  const aggregateEmpty = await readSignedEarnings({
    get: getOf(okPage({ total: { chartAmount: [] }, tips: { chartAmount: [] }, subscribes: { chartAmount: [] } })),
    now: NOW,
  });
  assert.equal(aggregateEmpty.outcome, "empty");
});

test("la variante agregada por tipo guarda los bloques y el informe no cuenta total más tipos dos veces", async () => {
  const body = {
    total: { chartAmount: [{ date: "2026-12-02", count: 10 }], chartCount: [{ date: "2026-12-02", count: 3 }] },
    tips: { chartAmount: [{ date: "2026-12-02", count: 6 }] },
    chat_messages: { chartAmount: [{ date: "2026-12-02", count: 4 }] },
  };
  const result = await readSignedEarnings({ get: getOf(okPage(body)), now: NOW });
  assert.equal(result.outcome, "ok");
  assert.deepEqual(
    result.rows.map((row) => [row.kind, row.amountCents]).sort(),
    [["message", 400], ["tip", 600], ["total", 1000]],
  );
  const view = dashboardViewFor({
    access: { role: "owner", creatorIds: [] },
    accounts: [{ id: "a", creatorId: "c", label: "C", status: "active", connection: "live" }],
    reads: [
      {
        creatorId: "c",
        earningsSyncedAt: NOW.toISOString(),
        fansSyncedAt: null,
        lastStatus: "ok",
        lastReason: null,
        earnings: result.rows.map((row) => ({ day: row.day, kind: row.kind, amountCents: row.amountCents })),
        fans: [],
        transactions: [],
      },
    ],
    pauses: [],
    now: NOW,
  });
  assert.equal(view.dayGrossCents, 1000);
});

test("401, 403, 429, 5xx y sin respuesta son pending y no traen filas", async () => {
  for (const status of [401, 403, 429, 500, 503, null]) {
    const result = await readSignedEarnings({ get: getOf(failPage(status)), now: NOW });
    assert.equal(result.outcome, "pending", `status ${status}`);
    assert.equal(result.rows.length, 0);
    assert.equal(result.rateLimited, status === 429);
    assert.equal(result.reason, "sin datos todavía (ingresos)");
  }
  const lanza = await readSignedEarnings({ get: async () => { throw new Error("boom cookie=SECRETO"); }, now: NOW });
  assert.equal(lanza.outcome, "pending");
  assert.equal(JSON.stringify(lanza).includes("SECRETO"), false);
});

test("un 200 con otra forma (o sin cuerpo, o con importes negativos) es changed", async () => {
  for (const body of [null, "texto", [], {}, { ok: true }, { chartAmount: "x" }, { chartAmount: [1, 2, 3] }, { chartAmount: [{ date: "2026-12-01", count: -5 }] }, { list: [] }]) {
    const result = await readSignedEarnings({ get: getOf(okPage(body)), now: NOW });
    assert.equal(result.outcome, "changed", JSON.stringify(body));
    assert.equal(result.rows.length, 0);
  }
  // Un 204/201 aunque diga ok no vale: solo 200.
  const odd = await readSignedEarnings({ get: getOf({ ok: true, status: 204, body: { chartAmount: [] }, reason: null, stop: false }), now: NOW });
  assert.equal(odd.outcome, "pending");
});

test("filas fuera de la ventana pedida se descartan", async () => {
  const body = { chartAmount: [{ date: "2026-10-01", count: 5 }, { date: "2026-12-01", count: 7 }] };
  const result = await readSignedEarnings({ get: getOf(okPage(body)), now: NOW, days: 7 });
  assert.deepEqual(result.rows.map((row) => row.day), ["2026-12-01"]);
});

test("el tiempo agotado es pending y no deja la lectura colgada", async () => {
  const started = Date.now();
  const result = await readSignedEarnings({ get: () => new Promise(() => undefined), now: NOW, timeoutMs: 30 });
  assert.equal(result.outcome, "pending");
  assert.equal(result.status, null);
  assert.ok(Date.now() - started < 2000);
});

test("un solo GET: nada de reintentos ni paralelo, ni siquiera si falla", async () => {
  let calls = 0;
  let inflight = 0;
  let maxInflight = 0;
  const get: OfGet = async () => {
    calls += 1;
    inflight += 1;
    maxInflight = Math.max(maxInflight, inflight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inflight -= 1;
    return failPage(503);
  };
  await readSignedEarnings({ get, now: NOW });
  assert.equal(calls, 1);
  assert.equal(maxInflight, 1);
});

// ── Escritura ─────────────────────────────────────────────────────────────────

test("403/429/5xx/forma desconocida no escriben ni borran lo guardado por la lectura pasiva", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c1", read({ earnings: [{ day: "2026-12-01", kind: "total", amountCents: 5000, currency: "USD" }], earningsCaptured: true, reason: null }), NOW);
    const before = await earnings(sql, "c1");
    const stateBefore = await syncState(sql, "c1");
    for (const page of [failPage(403), failPage(429), failPage(500), okPage({ raro: true })]) {
      const result = await readSignedEarnings({ get: getOf(page), now: NOW });
      const saved = await saveSignedEarnings(sql, "c1", result, NOW);
      assert.equal(saved.written, false);
    }
    assert.deepEqual(await earnings(sql, "c1"), before);
    assert.deepEqual(await syncState(sql, "c1"), stateBefore);
  } finally {
    await pg.close();
  }
});

test("un gráfico bueno escribe, es idempotente (sin duplicados) y limpia «(ingresos)» sin tocar días fuera de la ventana", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(
      sql,
      "c2",
      read({ earnings: [{ day: "2026-09-01", kind: "total", amountCents: 999, currency: "USD" }], earningsCaptured: true, reason: "sin datos todavía (ingresos). sin datos todavía (fans)" }),
      NOW,
    );
    const body = { chartAmount: [{ date: "2026-12-01", count: 20 }, { date: "2026-12-02", count: 5 }], gross: 25 };
    const result = await readSignedEarnings({ get: getOf(okPage(body)), now: NOW });
    for (let turn = 0; turn < 3; turn += 1) {
      const saved = await saveSignedEarnings(sql, "c2", result, NOW);
      assert.equal(saved.written, true);
    }
    assert.deepEqual(await earnings(sql, "c2"), [
      { day: "2026-09-01", kind: "total", amount_cents: 999 },
      { day: "2026-12-01", kind: "total", amount_cents: 2000 },
      { day: "2026-12-02", kind: "total", amount_cents: 500 },
    ]);
    const state = await syncState(sql, "c2");
    assert.equal(state?.last_reason, "sin datos todavía (fans)");
    assert.ok(state?.earnings_synced_at);
  } finally {
    await pg.close();
  }
});

test("un cero real (gráfico vacío) pone a 0 solo la ventana y deja estado ok si no quedaba otra razón", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "jose", read({ reason: "sin datos todavía (ingresos)" }), NOW);
    assert.equal((await syncState(sql, "jose"))?.last_status, "error");
    const result = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [], chartCount: [], total: 0 })), now: NOW });
    assert.equal(result.outcome, "empty");
    const saved = await saveSignedEarnings(sql, "jose", result, NOW);
    assert.equal(saved.written, true);
    // Cero real: un total de 0 por cada día de la ventana (30 días: 3 nov – 2 dic), nada fuera de ella.
    const zeros = await earnings(sql, "jose");
    assert.equal(zeros.length, 30);
    assert.ok(zeros.every((row) => row.kind === "total" && row.amount_cents === 0));
    assert.equal(zeros[0]?.day, "2026-11-03");
    assert.equal(zeros[29]?.day, "2026-12-02");
    const state = await syncState(sql, "jose");
    assert.equal(state?.last_status, "ok");
    assert.equal(state?.last_reason, null);
    assert.equal(state?.consecutive_failures, 0);
    assert.ok(state?.earnings_synced_at);
  } finally {
    await pg.close();
  }
});

test("B1: un gráfico vacío en una cuenta que factura no pisa la ventana con ceros (filas > 0 o movimientos en la ventana)", async () => {
  const { pg, sql } = await database();
  try {
    const good = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [{ date: "2026-12-01", count: 50 }] })), now: NOW });
    assert.equal((await saveSignedEarnings(sql, "f", good, NOW)).written, true);
    const emptyRaw = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [] })), now: NOW });
    assert.equal(emptyRaw.outcome, "empty");
    const empty = await resolveSignedEarnings(sql, "f", emptyRaw);
    assert.equal(empty.outcome, "changed");
    assert.equal((await saveSignedEarnings(sql, "f", empty, NOW)).written, false);
    // Defensa: aunque se llame a save con el empty sin resolver, tampoco escribe.
    assert.equal((await saveSignedEarnings(sql, "f", emptyRaw, NOW)).written, false);
    assert.deepEqual(await earnings(sql, "f"), [{ day: "2026-12-01", kind: "total", amount_cents: 5000 }]);

    const txs = [{ txKey: "t-win", occurredAt: "2026-12-01T10:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" as const, fanKey: null, currency: "USD" }];
    await saveCreatorRead(sql, "tx", read({ transactions: txs, earnings: [], earningsCaptured: true, reason: null }), NOW);
    const emptyTx = await resolveSignedEarnings(sql, "tx", emptyRaw);
    assert.equal(emptyTx.outcome, "changed");
    assert.equal((await saveSignedEarnings(sql, "tx", emptyTx, NOW)).written, false);
    assert.deepEqual(await earnings(sql, "tx"), []);
  } finally {
    await pg.close();
  }
});

test("una razón más nueva que no habla de ingresos (login) no se pisa", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c3", read({ reason: "OnlyFans pide iniciar sesión de nuevo." }), NOW);
    const before = await syncState(sql, "c3");
    const result = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [{ date: "2026-12-02", count: 3 }] })), now: NOW });
    await saveSignedEarnings(sql, "c3", result, NOW);
    const after = await syncState(sql, "c3");
    assert.equal(after?.last_reason, before?.last_reason);
    assert.equal(after?.last_status, before?.last_status);
    assert.equal(after?.consecutive_failures, before?.consecutive_failures);
  } finally {
    await pg.close();
  }
});

test("si la creadora se borra mientras se espera a OnlyFans no se escribe nada y no revive", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c4", read({ reason: "sin datos todavía (ingresos)" }), NOW);
    const stateBefore = await syncState(sql, "c4");
    // El borrado ocurre durante el GET.
    const get: OfGet = async () => {
      await sql.query("insert into of_deleted_creator (creator_id, name, deleted_at) values ($1, $2, $3)", ["c4", "Borrada", NOW.toISOString()]);
      return okPage({ chartAmount: [{ date: "2026-12-02", count: 50 }] });
    };
    const result = await readSignedEarnings({ get, now: NOW });
    assert.equal(result.outcome, "ok");
    const saved = await saveSignedEarnings(sql, "c4", result, NOW);
    assert.deepEqual(saved, { written: false, why: "creadora-borrada" });
    assert.deepEqual(await earnings(sql, "c4"), []);
    assert.deepEqual(await syncState(sql, "c4"), stateBefore);
  } finally {
    await pg.close();
  }
});

test("un chatter sigue sin ver cifras aunque se guarden por la lectura firmada", async () => {
  const { pg, sql } = await database();
  try {
    await saveCreatorRead(sql, "c5", read({ reason: "sin datos todavía (ingresos)" }), NOW);
    const result = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [{ date: "2026-12-02", count: 800 }] })), now: NOW });
    await saveSignedEarnings(sql, "c5", result, NOW);
    const stored = (await earnings(sql, "c5")).map((row) => ({ day: row.day, kind: row.kind, amountCents: row.amount_cents }));
    assert.equal(stored[0]?.amountCents, 80000);
    const input = {
      accounts: [{ id: "a", creatorId: "c5", label: "C", status: "active", connection: "live" }],
      reads: [{ creatorId: "c5", earningsSyncedAt: NOW.toISOString(), fansSyncedAt: null, lastStatus: "ok", lastReason: null, earnings: stored, fans: [], transactions: [] }],
      pauses: [],
      now: NOW,
    };
    const chatter = dashboardViewFor({ ...input, access: { role: "member", creatorIds: ["c5"] } });
    assert.equal(chatter.dayGrossCents, null);
    assert.equal(chatter.monthGrossCents, null);
    assert.equal(JSON.stringify(chatter).includes("80000"), false);
    const owner = dashboardViewFor({ ...input, access: { role: "owner", creatorIds: [] } });
    assert.equal(owner.dayGrossCents, 80000);
  } finally {
    await pg.close();
  }
});

// ── Pequeños ──────────────────────────────────────────────────────────────────

test("reasonWithoutEarnings quita solo la parte de ingresos", () => {
  assert.equal(reasonWithoutEarnings("sin datos todavía (ingresos). sin datos todavía (fans)"), "sin datos todavía (fans)");
  assert.equal(reasonWithoutEarnings("página cambiada (ingresos)"), null);
  assert.equal(reasonWithoutEarnings("OnlyFans pide iniciar sesión de nuevo."), "OnlyFans pide iniciar sesión de nuevo.");
  assert.equal(reasonWithoutEarnings(null), null);
});

test("se pide por la API firmada siempre que la pasiva no trajo filas de gráfico, aunque «capturó» por movimientos; no depende de FANLINK_OF_STATS_PAGES", () => {
  const row = { day: "2026-12-01", kind: "total", amountCents: 100, currency: "USD" };
  assert.equal(shouldReadSignedEarnings({ earnings: [] }, {}), true);
  assert.equal(shouldReadSignedEarnings({ earnings: [row] }, {}), false);
  assert.equal(shouldReadSignedEarnings({ earnings: [], loginRequired: true }, {}), false);
  assert.equal(shouldReadSignedEarnings({ earnings: [], alreadyRunning: true }, {}), false);
  assert.equal(shouldReadSignedEarnings({ earnings: [] }, { FANLINK_EARNINGS_SIGNED: "false" }), false);
  assert.equal(shouldReadSignedEarnings({ earnings: [] }, { FANLINK_OF_STATS_PAGES: "false" }), true);
});

test("cuenta con movimientos y sin gráfico (las 3 que facturan): la lectura pasiva da ok por payouts/transactions y aun así se pide la firmada", async () => {
  const { pg, sql } = await database();
  try {
    const transactions = [{ txKey: "t1", occurredAt: "2026-12-01T10:00:00.000Z", grossCents: 1000, netCents: 800, kind: "tip" as const, fanKey: null, currency: "USD" }];
    const passive = read({ transactions, earnings: [], earningsCaptured: true, reason: null }) as Parameters<typeof saveCreatorRead>[2];
    await saveCreatorRead(sql, "factura", passive, NOW);
    assert.equal(passive.earningsCaptured, true);
    assert.equal(shouldReadSignedEarnings(passive, {}), true);
  } finally {
    await pg.close();
  }
});

test("pasiva con solo movimientos → firmada → pasiva con solo movimientos: no se borra la serie ni el histórico", async () => {
  const { pg, sql } = await database();
  try {
    const passive = () => read({ earnings: [], earningsCaptured: true, reason: null });
    await saveCreatorRead(sql, "sec", read({ earnings: [{ day: "2026-08-01", kind: "total", amountCents: 700, currency: "USD" }], earningsCaptured: true, reason: null }), NOW);
    await saveCreatorRead(sql, "sec", passive(), NOW);
    const body = { chartAmount: [{ date: "2026-12-01", count: 20 }, { date: "2026-12-02", count: 5 }] };
    const signed = await readSignedEarnings({ get: getOf(okPage(body)), now: NOW });
    assert.equal((await saveSignedEarnings(sql, "sec", signed, NOW)).written, true);
    const afterSigned = await earnings(sql, "sec");
    assert.equal(afterSigned.length, 3);
    // Otras dos pasivas sin filas de gráfico: nada cambia.
    await saveCreatorRead(sql, "sec", passive(), NOW);
    await saveCreatorRead(sql, "sec", passive(), NOW);
    assert.deepEqual(await earnings(sql, "sec"), afterSigned);
    // Una pasiva CON filas reemplaza solo el tramo de días que trae; lo anterior (histórico) y lo de fuera se queda.
    await saveCreatorRead(sql, "sec", read({ earnings: [{ day: "2026-12-02", kind: "total", amountCents: 900, currency: "USD" }], earningsCaptured: true, reason: null }), NOW);
    assert.deepEqual(await earnings(sql, "sec"), [
      { day: "2026-08-01", kind: "total", amount_cents: 700 },
      { day: "2026-12-01", kind: "total", amount_cents: 2000 },
      { day: "2026-12-02", kind: "total", amount_cents: 900 },
    ]);
  } finally {
    await pg.close();
  }
});

// ── tips: el total y su desglose no se cuentan dos veces ───────────────────────

test("tips + tips_post/profile/chat: manda el total de tips (10 $ son 10 $, no 20 $); solo desglose: se suma; sin tips: nada", () => {
  const day = "2026-12-01";
  const both = parseEarningsJson({
    total: { chartAmount: [{ date: day, count: 10 }] },
    tips: { chartAmount: [{ date: day, count: 10 }] },
    tips_post: { chartAmount: [{ date: day, count: 4 }] },
    tips_profile: { chartAmount: [{ date: day, count: 2 }] },
    tips_chat: { chartAmount: [{ date: day, count: 4 }] },
  }, NOW);
  assert.equal(both.filter((row) => row.kind === "tip").reduce((sum, row) => sum + row.amountCents, 0), 1000);
  const partsOnly = parseEarningsJson({
    tips_post: { chartAmount: [{ date: day, count: 4 }] },
    tips_chat: { chartAmount: [{ date: day, count: 6 }] },
  }, NOW);
  assert.equal(partsOnly.filter((row) => row.kind === "tip").reduce((sum, row) => sum + row.amountCents, 0), 1000);
  const only = parseEarningsJson({ tips: { chartAmount: [{ date: day, count: 3 }] } }, NOW);
  assert.equal(only.filter((row) => row.kind === "tip").reduce((sum, row) => sum + row.amountCents, 0), 300);
});

// ── Día de Madrid en los puntos del gráfico ────────────────────────────────────

test("un punto con instante UTC cae en su día de Madrid; un AAAA-MM-DD suelto se queda como viene", () => {
  const rows = parseEarningsJson({
    chartAmount: [
      { date: "2026-12-01T23:00:00Z", count: 5 },
      { date: "2026-12-01T22:59:00.000Z", count: 7 },
      { date: "2026-11-30", count: 1 },
      { date: 1_795_000_000_000, count: 2 },
    ],
  }, NOW);
  const byDay = Object.fromEntries(rows.map((row) => [row.day, row.amountCents]));
  assert.equal(byDay["2026-12-02"], 500);
  assert.equal(byDay["2026-12-01"], 700);
  assert.equal(byDay["2026-11-30"], 100);
});

// ── La cola no cuenta para el tiempo máximo ────────────────────────────────────

test("sin timeoutMs no se descarta una petición lenta (la cola no consume el tiempo; el límite va en el fetch)", async () => {
  const slow: OfGet = async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return okPage({ chartAmount: [{ date: "2026-12-01", count: 5 }] });
  };
  const result = await readSignedEarnings({ get: slow, now: NOW });
  assert.equal(result.outcome, "ok");
});

// ── 401/403: aviso ─────────────────────────────────────────────────────────────

test("un 401 o 403 deja un aviso en el log, sin tocar nada; otro estado no avisa", async () => {
  for (const status of [401, 403]) {
    const result = await readSignedEarnings({ get: getOf(failPage(status)), now: NOW });
    const warning = signedEarningsWarning("c9", result);
    assert.ok(warning?.includes(`status=${status}`));
    assert.ok(warning?.includes("AVISO"));
    assert.equal(result.rows.length, 0);
  }
  for (const status of [429, 500, 200]) assert.equal(signedEarningsWarning("c9", { status, path: "/api2/v2/earnings/chart" }), null);
});

// ── Informe: «Sin datos» y desglose por tipos del gráfico ──────────────────────

test("informe: earningsSynced por movimientos sin gráfico ni ventas hoy es «Sin datos» (null), no 0 $; con gráfico (aunque vacío por ceros) es 0 real", () => {
  const base = { now: NOW, period: "day" as const, fansSynced: false, fans: [], transactions: [] };
  assert.equal(creatorReport({ ...base, earningsSynced: true, earnings: [] }).grossCents, null);
  assert.equal(creatorReport({ ...base, earningsSynced: true, earnings: [{ day: "2026-12-02", kind: "total", amountCents: 0 }] }).grossCents, 0);
});

test("informe: el desglose por tipo sale del gráfico cuando no hay movimientos en el periodo", () => {
  const report = creatorReport({
    now: NOW,
    period: "week",
    fansSynced: false,
    fans: [],
    transactions: [],
    earningsSynced: true,
    earnings: [
      { day: "2026-12-01", kind: "subscription", amountCents: 3000 },
      { day: "2026-12-01", kind: "tip", amountCents: 1000 },
      { day: "2026-12-02", kind: "tip", amountCents: 500 },
      { day: "2026-12-02", kind: "total", amountCents: 4500 },
      { day: "2026-09-01", kind: "message", amountCents: 9999 },
    ],
  });
  assert.deepEqual(report.byKind, [{ kind: "subscription", grossCents: 3000 }, { kind: "tip", grossCents: 1500 }]);
});

test("el log lleva ruta sin query, estado y claves; nunca valores ni cookies", async () => {
  const body = { chartAmount: [{ date: "2026-12-02", count: 123.45 }], sess: "COOKIE-SECRETA", total: 1 };
  const result: SignedEarningsRead = await readSignedEarnings({ get: getOf(okPage(body)), now: NOW });
  const line = signedEarningsLogLine("c6", result, { written: true, why: "ok" });
  assert.match(line, /ruta=\/api2\/v2\/earnings\/chart status=200 resultado=ok filas=1 puntos=1 fuera=0 fecha=NNNN-NN-NN claves=chartAmount,sess,total escrito=sí$/);
  // Solo el formato de la fecha del primer punto: nunca la fecha real, ni con hora.
  const stamped = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [{ date: "2026-12-01T23:00:00.000Z", count: 9.87 }] })), now: NOW });
  const stampedLine = signedEarningsLogLine("c6", stamped, null);
  assert.match(stampedLine, / fecha=NNNN-NN-NNTNN:NN:NN\.NNNZ /);
  assert.equal(stampedLine.includes("2026-12-01"), false);
  assert.equal(stampedLine.includes("987"), false);
  assert.equal(line.includes("startDate"), false);
  assert.equal(line.includes("COOKIE-SECRETA"), false);
  assert.equal(line.includes("123"), false);
});

// ── Hueco del último drain en collect.ts ─────────────────────────────────────

test("lo que llega mientras se leen los marcadores del DOM se espera antes de calcular el motivo", async () => {
  const seen = { early: false, late: false };
  const pending: Promise<void>[] = [Promise.resolve().then(() => { seen.early = true; })];
  const markers = await markersAfterDrain(async () => {
    // Una respuesta de OnlyFans llega durante page.evaluate: observe() la encola en `pending`.
    pending.push(new Promise<void>((resolve) => setTimeout(() => { seen.late = true; resolve(); }, 20)));
    return { earnings: [], fans: [] };
  }, pending);
  assert.deepEqual(markers, { earnings: [], fans: [] });
  assert.deepEqual(seen, { early: true, late: true });
  assert.equal(pending.length, 0);
  // Si leer el DOM falla, igualmente se vacía lo pendiente y se devuelve null.
  const rest: Promise<void>[] = [];
  const failed = await markersAfterDrain(async () => {
    rest.push(Promise.resolve());
    throw new Error("page cerrada");
  }, rest);
  assert.equal(failed, null);
  assert.equal(rest.length, 0);
});

// ── Por qué un 200 da changed con filas=0 ─────────────────────────────────────

test("puntos como pares [fecha, importe] dan filas (antes: changed filas=0)", async () => {
  const body = { chartAmount: [["2026-12-01", 12.5], ["2026-12-02T00:00:00+00:00", "3.10"]], total: 15.6 };
  const result = await readSignedEarnings({ get: getOf(okPage(body)), now: NOW, days: 7 });
  assert.equal(result.outcome, "ok");
  assert.deepEqual(result.rows.map((row) => [row.day, row.kind, row.amountCents]), [["2026-12-01", "total", 1250], ["2026-12-02", "total", 310]]);
  assert.deepEqual(parseEarningsJson({ total: { chartAmount: [["2026-12-01", 1]] } }, NOW).map((row) => row.amountCents), [100]);
});

test("changed con filas=0: el log dice si eran puntos sin fecha o fuera de la ventana", async () => {
  const outside = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [{ date: "2025-01-01T00:00:00+00:00", count: 10 }] })), now: NOW, days: 7 });
  assert.equal(outside.outcome, "changed");
  assert.match(signedEarningsLogLine("c7", outside, null), /resultado=changed filas=0 puntos=1 fuera=1 fecha=NNNN-NN-NNTNN:NN:NN\+NN:NN claves=chartAmount$/);
  const bare = await readSignedEarnings({ get: getOf(okPage({ chartAmount: [12.5, 0], chartCount: [1, 0], total: 12.5 })), now: NOW, days: 7 });
  assert.equal(bare.outcome, "changed");
  assert.match(signedEarningsLogLine("c7", bare, null), /resultado=changed filas=0 puntos=2 fuera=0 claves=chartAmount,chartCount,total$/);
  const unknown = await readSignedEarnings({ get: getOf(okPage({ list: [] })), now: NOW, days: 7 });
  assert.match(signedEarningsLogLine("c7", unknown, null), /resultado=changed filas=0 puntos=0 fuera=0 claves=list$/);
});
