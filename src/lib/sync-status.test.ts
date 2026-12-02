import assert from "node:assert/strict";
import test from "node:test";
import { creatorSyncTooltip, dashboardPartialNotes, dashboardSyncErrors, shortSyncReason, sourceLabel, syncStatusOf } from "./sync-status.ts";

const base = { earningsSyncedAt: null, fansSyncedAt: null, lastStatus: "idle" as const, lastReason: null };

test("chats y fuentes de dinero se cuentan por separado", () => {
  const status = syncStatusOf({
    ...base,
    chatSyncedAt: "2026-11-28T10:00:00.000Z",
    chatStatus: "ok",
    lastStatus: "error",
    lastReason: "página cambiada (ingresos). sin datos todavía (fans)",
  });
  assert.equal(status.chats.state, "ok");
  assert.equal(status.earnings.state, "error");
  assert.equal(status.earnings.reason, "página cambiada (ingresos)");
  assert.equal(status.fans.state, "error");
  assert.equal(status.fans.reason, "sin datos todavía (fans)");
});

test("un fallo solo de fans no tumba los ingresos buenos", () => {
  const status = syncStatusOf({
    ...base,
    earningsSyncedAt: "2026-11-28T08:00:00.000Z",
    lastStatus: "error",
    lastReason: "sin datos todavía (fans)",
  });
  assert.equal(status.earnings.state, "ok");
  assert.equal(status.fans.state, "error");
});

test("sin lectura ni error: Sin sincronizar, o no autorizada si la allowlist la deja fuera", () => {
  assert.equal(syncStatusOf(base).earnings.state, "none");
  const blocked = syncStatusOf({ ...base, readAllowed: false });
  assert.equal(blocked.earnings.state, "blocked");
  assert.match(sourceLabel(blocked.earnings), /FANLINK_READ_ALLOW_ACCOUNTS/);
});

test("el respaldo cuenta como dato parcial y lo dice", () => {
  const status = syncStatusOf({ ...base, earningsFallback: "notificaciones", fansFallback: "chats" });
  assert.equal(status.earnings.fallback, "notificaciones");
  assert.match(sourceLabel(status.earnings), /Parcial · desde notificaciones/);
  assert.match(sourceLabel(status.fans), /chats/);
});

test("si el corte ya se leyó pero faltan canales, sigue diciendo Parcial y no tapa la hora", () => {
  const status = syncStatusOf({
    ...base,
    earningsSyncedAt: "2026-11-28T16:00:00.000Z",
    lastStatus: "ok",
    earningsFallback: "notificaciones",
  });
  assert.equal(status.earnings.state, "ok");
  assert.equal(status.earnings.fallback, "notificaciones");
  assert.match(sourceLabel(status.earnings, Date.parse("2026-11-28T20:00:00.000Z")), /Parcial · corte \+ notificaciones/);
  assert.match(sourceLabel(status.earnings, Date.parse("2026-11-28T20:00:00.000Z")), /hace 4 h/);
});

test("un fallo genérico (login) afecta a las dos secciones y no enseña rutas", () => {
  const status = syncStatusOf({ ...base, lastStatus: "error", lastReason: "redirigido a login https://onlyfans.com/x" });
  assert.equal(status.earnings.state, "error");
  assert.equal(status.fans.state, "error");
  assert.equal(shortSyncReason("redirigido a login https://onlyfans.com/x"), "Sesión caducada: pulsa Reconectar");
});

test("el dashboard solo avisa cuando hay un error real, no por un respaldo ni por falta de lectura", () => {
  const ok = {
    name: "Alba",
    ...syncStatusOf({
      earningsSyncedAt: "2026-11-28T10:00:00.000Z",
      fansSyncedAt: "2026-11-28T10:00:00.000Z",
      chatSyncedAt: "2026-11-28T10:00:00.000Z",
      chatStatus: "ok" as const,
      lastStatus: "ok" as const,
      lastReason: null,
    }),
  };
  const fallback = {
    name: "Jose",
    ...syncStatusOf({ ...base, earningsFallback: "notificaciones" as const, fansFallback: "chats" as const, chatSyncedAt: "2026-11-28T10:00:00.000Z", chatStatus: "ok" as const }),
  };
  const none = { name: "Nora", ...syncStatusOf(base) };
  assert.deepEqual(dashboardSyncErrors([ok, fallback, none]), []);

  const lucia = {
    name: "Lucía",
    ...syncStatusOf({
      ...base,
      chatSyncedAt: "2026-11-28T10:00:00.000Z",
      chatStatus: "ok" as const,
      lastStatus: "error" as const,
      lastReason: "página cambiada (ingresos). sin datos todavía (fans)",
    }),
  };
  assert.deepEqual(dashboardSyncErrors([ok, lucia]), [
    "Ingresos de Lucía: no se han podido actualizar",
    "Fans de Lucía: no se han podido actualizar",
  ]);

  const blocked = { name: "Jose", ...syncStatusOf({ ...base, readAllowed: false }) };
  // Sin lectura autorizada no es un error: va como «Parcial», sin la palabra blocked ni variables de entorno.
  assert.deepEqual(dashboardSyncErrors([blocked]), []);
  const notes = dashboardPartialNotes([blocked]);
  assert.equal(notes.partial, true);
  assert.deepEqual(notes.lines, ["Jose: todavía sin datos de chats, ingresos, fans"]);
  assert.doesNotMatch(notes.lines.join(" "), /blocked|FANLINK|error/i);
});

test("Parcial: faltan cuentas o la cifra sale de un respaldo; todo bien no avisa", () => {
  const ok = { name: "Ana", ...syncStatusOf({ ...base, earningsSyncedAt: "2026-11-28T10:00:00.000Z", fansSyncedAt: "2026-11-28T10:00:00.000Z", chatSyncedAt: "2026-11-28T10:00:00.000Z", chatStatus: "ok" }) };
  assert.deepEqual(dashboardPartialNotes([ok]), { partial: false, lines: [] });
  const respaldo = { name: "Eva", ...syncStatusOf({ ...base, chatSyncedAt: "2026-11-28T10:00:00.000Z", chatStatus: "ok", earningsFallback: "notificaciones", fansFallback: "chats", fansSyncedAt: "2026-11-28T10:00:00.000Z" }) };
  const notes = dashboardPartialNotes([ok, respaldo]);
  assert.equal(notes.partial, true);
  assert.deepEqual(notes.lines, [
    "Ingresos de Eva: solo con las notificaciones de compra",
    "Fans de Eva: solo con lo visto en los chats",
  ]);
  assert.equal(dashboardPartialNotes([]).partial, false);
});

test("el tooltip de Creadoras junta chats, ingresos y fans", () => {
  const status = syncStatusOf(base);
  const tip = creatorSyncTooltip(status);
  assert.match(tip, /Chats sincronizados: Sin sincronizar/);
  assert.match(tip, /Ingresos sincronizados: Sin sincronizar/);
  assert.match(tip, /Fans: Sin sincronizar/);
});
