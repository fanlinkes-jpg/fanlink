/** Automáticos (fase 1: plantillas y editor). DATOS DE PRUEBA: cuenta inventada. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_TEMPLATES, AUTO_TRIGGERS, newAuto, normalizeAuto, validateAuto } from "./auto.ts";

test("hay 7 plantillas, una por disparador, y todas avisan de que están sin probar contra OnlyFans", () => {
  assert.equal(AUTO_TEMPLATES.length, 7);
  assert.deepEqual(AUTO_TEMPLATES.map((item) => item.trigger), [...AUTO_TRIGGERS]);
  for (const item of AUTO_TEMPLATES) {
    assert.match(item.source, /Sin probar contra OnlyFans/);
    assert.match(item.body, /\{name\}/);
  }
});

test("una plantilla nueva es válida tal cual", () => {
  for (const trigger of AUTO_TRIGGERS) assert.deepEqual(validateAuto(newAuto("cuenta-prueba", trigger)), [], trigger);
  assert.equal(newAuto("c", "caduca_pronto").daysBefore, 3);
  assert.equal(newAuto("c", "online").frequency, "siempre");
  assert.equal(newAuto("c", "bienvenida").frequency, "una");
});

test("el editor valida nombre, fechas, días antes, colección y desenvío", () => {
  const base = newAuto("c", "caduca_pronto");
  assert.match(validateAuto({ ...base, name: "" }).join(" "), /nombre/);
  assert.match(validateAuto({ ...base, startsAt: "2026-12-10T10:00:00Z", endsAt: "2026-12-09T10:00:00Z" }).join(" "), /después del inicio/);
  assert.match(validateAuto({ ...base, daysBefore: 0 }).join(" "), /1 a 30 días/);
  assert.match(validateAuto({ ...base, messages: [] }).join(" "), /Falta el mensaje/);
  assert.match(validateAuto({ ...base, messages: [{ ...base.messages[0]!, prices: { whale: 1_000 } }] }).join(" "), /necesita al menos un medio/);
  assert.match(validateAuto({ ...base, unsend: { enabled: true, hours: 0, minutes: 0 } }).join(" "), /al menos 1 minuto/);
  assert.deepEqual(validateAuto({ ...base, messages: [base.messages[0]!, { ...base.messages[0]!, delayMinutes: 120 }] }), []);
});

test("normalizeAuto rehace lo que llega del navegador; un disparador inventado no pasa", () => {
  const auto = normalizeAuto({ creatorId: "c", trigger: "inventado", name: "x", frequency: "siempre", messages: [{ body: "hola" }] });
  assert.match(validateAuto(auto).join(" "), /Disparador no válido/);
  const ok = normalizeAuto({ creatorId: "c", trigger: "caduca_pronto", name: "x", frequency: "una", daysBefore: "5", messages: [{ body: "hola" }], startsAt: "2026-12-10T10:00" });
  assert.equal(ok.daysBefore, 5);
  assert.equal(ok.stopOnReply, true);
  assert.ok(ok.startsAt?.endsWith("Z"));
  assert.deepEqual(validateAuto(ok), []);
});
