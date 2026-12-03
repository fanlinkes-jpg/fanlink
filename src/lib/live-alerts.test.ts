import assert from "node:assert/strict";
import { test } from "node:test";
import { alertKindOfNotification, alertTitle, DEFAULT_ALERT_PREFS, freshAlerts, parseAlertPrefs, summarizeAlerts, type AlertEvent } from "./live-alerts.ts";

const ev = (id: string, kind: AlertEvent["kind"], patch: Partial<AlertEvent> = {}): AlertEvent => ({
  id, kind, creatorId: "c", fanKey: "f", fanName: "Ana", threadKey: "f", amountCents: null, excerpt: null, at: "2026-11-29T10:00:00Z", ...patch,
});

test("solo avisan compras, suscripciones nuevas y propinas de OnlyFans", () => {
  assert.equal(alertKindOfNotification("ppv"), "compra");
  assert.equal(alertKindOfNotification("subscription"), "suscripcion");
  assert.equal(alertKindOfNotification("tip"), "propina");
  assert.equal(alertKindOfNotification("renewal"), null);
  assert.equal(alertKindOfNotification("agency"), null);
});

test("un aviso no se repite y los tipos apagados no avisan pero se dan por vistos", () => {
  const seen = new Set<string>();
  const prefs = { ...DEFAULT_ALERT_PREFS, kinds: { ...DEFAULT_ALERT_PREFS.kinds, propina: false } };
  const first = freshAlerts(seen, [ev("1", "mensaje"), ev("2", "propina")], prefs);
  assert.deepEqual(first.map((e) => e.id), ["1"]);
  assert.deepEqual(freshAlerts(seen, [ev("1", "mensaje"), ev("2", "propina"), ev("3", "compra")], prefs).map((e) => e.id), ["3"]);
});

test("el texto lleva el importe solo si lo hay y muchos avisos se juntan", () => {
  assert.equal(alertTitle(ev("a", "compra", { amountCents: 2500 })), "Ana ha comprado $25.00");
  assert.equal(alertTitle(ev("b", "mensaje", { fanName: null })), "Un fan te ha escrito");
  assert.equal(alertTitle(ev("c", "suscripcion")), "Ana se ha suscrito");
  const many = Array.from({ length: 5 }, (_, i) => ev(String(i), i < 3 ? "mensaje" : "compra"));
  assert.deepEqual(summarizeAlerts(many).map((s) => s.title), ["3 × un fan escribe", "2 × un fan compra"]);
  assert.equal(summarizeAlerts(many.slice(0, 2)).length, 2);
});

test("las preferencias guardadas se leen con valores por defecto si faltan o están rotas", () => {
  assert.deepEqual(parseAlertPrefs(null), DEFAULT_ALERT_PREFS);
  assert.deepEqual(parseAlertPrefs("{no json"), DEFAULT_ALERT_PREFS);
  const p = parseAlertPrefs(JSON.stringify({ kinds: { compra: false, mensaje: "x" }, sound: false }));
  assert.equal(p.kinds.compra, false);
  assert.equal(p.kinds.mensaje, true);
  assert.equal(p.sound, false);
  assert.equal(p.system, false);
});

test("el aviso de whale lleva el nombre y su gasto, y se puede apagar", () => {
  const event = { id: "w:1", kind: "whale" as const, creatorId: "c-1", fanKey: "f", fanName: "Gran Whale", threadKey: "f", amountCents: 45_000, excerpt: null, at: "2026-11-30T10:00:00Z" };
  assert.equal(alertTitle(event), "Whale en línea: Gran Whale ($450.00 gastados)");
  assert.equal(alertTitle({ ...event, fanName: null, amountCents: null }), "Whale en línea: Un fan");
  const off = { ...DEFAULT_ALERT_PREFS, kinds: { ...DEFAULT_ALERT_PREFS.kinds, whale: false } };
  assert.deepEqual(freshAlerts(new Set(), [event], off), []);
  assert.equal(freshAlerts(new Set(), [event], DEFAULT_ALERT_PREFS).length, 1);
});
