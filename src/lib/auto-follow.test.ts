import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTOFOLLOW_EXECUTION,
  compareAutofollowRows,
  followCountsOf,
  formatFollowCount,
  formatLastFollowed,
  formatMadridDateTime,
  madridDaysAgo,
  matchesAutofollowFilter,
  matchesCreatorQuery,
  sumKnown,
  type FollowCounts,
} from "./auto-follow.ts";

const noonUtc = (isoDay: string) => new Date(`${isoDay}T11:00:00.000Z`);

test("la ejecución real queda apagada y no se puede encender con un flag de este módulo", () => {
  assert.equal(AUTOFOLLOW_EXECUTION, false);
  assert.equal(Object.isFrozen(Object.freeze({ executionEnabled: AUTOFOLLOW_EXECUTION })), true);
});

test("sin lectura completa de Seguidos todo es Sin datos, no un cero", () => {
  const counts = followCountsOf({ complete: false, total: 12, followedAt: ["2026-12-01T10:00:00.000Z"] });
  assert.deepEqual(counts, {
    total: null,
    today: null,
    yesterday: null,
    days7: null,
    days30: null,
    lastFollowedAt: null,
    followingSyncedAt: null,
    datesComplete: false,
  });
  assert.equal(formatFollowCount(counts.total), "Sin datos");
  assert.equal(formatLastFollowed(counts.lastFollowedAt), "Sin datos");
});

test("lista completa vacía: ceros reales y último seguido Sin datos", () => {
  const counts = followCountsOf({ complete: true, total: 0, followedAt: [], followingSyncedAt: "2026-12-01T01:00:00.000Z" });
  assert.equal(counts.total, 0);
  assert.equal(counts.today, 0);
  assert.equal(counts.yesterday, 0);
  assert.equal(counts.days7, 0);
  assert.equal(counts.days30, 0);
  assert.equal(counts.lastFollowedAt, null);
  assert.equal(counts.datesComplete, true);
  assert.equal(formatFollowCount(0), "0");
  assert.equal(formatLastFollowed(null), "Sin datos");
});

test("si falta la fecha de algún follow, los periodos son Sin datos y el total sí se enseña", () => {
  const counts = followCountsOf({
    complete: true,
    total: 3,
    followedAt: ["2026-12-01T08:00:00.000Z", null, "2026-11-30T08:00:00.000Z"],
    now: noonUtc("2026-12-01"),
  });
  assert.equal(counts.total, 3);
  assert.equal(counts.today, null);
  assert.equal(counts.yesterday, null);
  assert.equal(counts.days7, null);
  assert.equal(counts.days30, null);
  assert.equal(counts.lastFollowedAt, null);
  assert.equal(counts.datesComplete, false);
});

test("parte los follows por día de calendario en Europe/Madrid, no por UTC", () => {
  // 1 dic 2026 00:30 en Madrid = 30 nov 2026 23:30 UTC. Cuenta como hoy (1 dic), no como ayer.
  const now = new Date("2026-12-01T10:00:00.000+01:00");
  const todayMadrid = "2026-11-30T23:30:00.000Z";
  const yesterdayMadrid = "2026-11-30T10:00:00.000+01:00";
  const sixDaysAgo = "2026-11-25T12:00:00.000+01:00";
  const sevenDaysAgo = "2026-11-24T12:00:00.000+01:00";
  const twentyNine = "2026-11-02T12:00:00.000+01:00";
  const thirty = "2026-11-01T12:00:00.000+01:00";
  const counts = followCountsOf({
    complete: true,
    total: 6,
    followedAt: [todayMadrid, yesterdayMadrid, sixDaysAgo, sevenDaysAgo, twentyNine, thirty],
    now,
  });
  assert.equal(madridDaysAgo(todayMadrid, now), 0);
  assert.equal(madridDaysAgo(yesterdayMadrid, now), 1);
  assert.equal(counts.total, 6);
  assert.equal(counts.today, 1);
  assert.equal(counts.yesterday, 1);
  assert.equal(counts.days7, 3, "hoy, ayer y hace 6 días; hace 7 días ya no entra");
  assert.equal(counts.days30, 5, "hace 30 días (1 nov) queda fuera de la ventana de 30");
  assert.equal(counts.lastFollowedAt, "2026-11-30T23:30:00.000Z");
  assert.equal(formatMadridDateTime(counts.lastFollowedAt), "01/12/2026, 00:30");
});

test("formatea la hora de Madrid en español y el buscador ignora mayúsculas", () => {
  assert.equal(formatMadridDateTime("2026-11-30T23:43:49.000Z"), "01/12/2026, 00:43");
  assert.equal(matchesCreatorQuery("Baby Rabbit", "esrabbit", "rabbit"), true);
  assert.equal(matchesCreatorQuery("Jose", "bigpoppa1111", "POPPA"), true);
  assert.equal(matchesCreatorQuery("Jose", "bigpoppa1111", "Allison"), false);
  assert.equal(matchesAutofollowFilter(true, "all"), true);
  assert.equal(matchesAutofollowFilter(false, "on"), false);
  assert.equal(matchesAutofollowFilter(false, "off"), true);
});

test("ordena por cifra y pone las filas sin dato al final; la suma ignora los huecos", () => {
  const row = (name: string, counts: Partial<FollowCounts>) => ({
    name,
    enabled: false,
    counts: {
      total: null, today: null, yesterday: null, days7: null, days30: null,
      lastFollowedAt: null, followingSyncedAt: null, datesComplete: false, ...counts,
    },
  });
  const rows = [row("Zoe", { total: 2 }), row("Ana", { total: 10 }), row("Bea", { total: null })];
  const sorted = [...rows].sort((a, b) => compareAutofollowRows(a, b, "total", "desc"));
  assert.deepEqual(sorted.map((item) => item.name), ["Ana", "Zoe", "Bea"]);
  assert.equal(sumKnown(rows.map((item) => item.counts.total)), 12);
  assert.equal(sumKnown([null, null]), null);
});
