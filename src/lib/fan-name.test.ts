import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultNickname, fillFanTokens, firstWord, hasFanTokens, nombreOf } from "./fan-name.ts";

test("{nombre} es la primera palabra del apodo y, sin apodo, del nombre", () => {
  assert.equal(nombreOf({ nickname: "Juanito Pérez", name: "Juan" }), "Juanito");
  assert.equal(nombreOf({ nickname: null, name: "  María José  " }), "María");
  assert.equal(nombreOf({ nickname: "  ", name: "Luis R" }), "Luis");
  assert.equal(nombreOf({ nickname: null, name: null }), null);
  assert.equal(firstWord(""), null);
});

test("rellena los tres tokens y avisa de lo que falta sin inventar", () => {
  const ok = fillFanTokens("Hola {nombre} ({usuario}) {nombrecompleto}", { nickname: "Pepe Gil", name: "Jose", handle: "pg1" });
  assert.equal(ok.text, "Hola Pepe (pg1) Pepe Gil");
  assert.deepEqual(ok.missing, []);
  const gap = fillFanTokens("Hola {nombre} {usuario}", { nickname: null, name: null, handle: null });
  assert.equal(gap.text, "Hola {nombre} {usuario}");
  assert.deepEqual(gap.missing, ["nombre", "usuario"]);
});

test("el apodo por defecto es el nombre de OnlyFans y vacío no cuenta", () => {
  assert.equal(defaultNickname(" Ana 🔥 "), "Ana 🔥");
  assert.equal(defaultNickname("   "), null);
  assert.equal(defaultNickname(null), null);
});

test("hasFanTokens detecta etiquetas sin rellenar", () => {
  assert.equal(hasFanTokens("Hola {nombre}"), true);
  assert.equal(hasFanTokens("Mira {usuario}, {nombrecompleto}"), true);
  assert.equal(hasFanTokens("Hola Willy"), false);
  assert.equal(hasFanTokens("{otro}"), false);
});

test("{name}: apodo de la ficha → primer nombre real de OnlyFans → «baby»", async () => {
  const { fillMassName, isAutoOfName, massNameOf } = await import("./fan-name.ts");
  // DATOS DE PRUEBA
  assert.equal(massNameOf({ nickname: "Cariño", name: "John Smith" }), "Cariño");
  assert.equal(massNameOf({ nickname: "John Smith", name: "John Smith" }), "John", "el apodo copiado del nombre no cuenta como apodo");
  assert.equal(massNameOf({ nickname: null, name: "John Smith" }), "John");
  assert.equal(massNameOf({ nickname: "  ", name: "Ana" }), "Ana");
  assert.equal(massNameOf({ nickname: null, name: "u123456789" }), "baby");
  assert.equal(massNameOf({ nickname: "u123456789", name: "u123456789" }), "baby");
  assert.equal(massNameOf({ nickname: "u987", name: null }), "baby");
  assert.equal(massNameOf({ nickname: null, name: null }), "baby");
  assert.equal(massNameOf({ nickname: null, name: "" }), "baby");
  assert.equal(isAutoOfName("U42"), true);
  assert.equal(isAutoOfName("ulises"), false);
  assert.equal(fillMassName("Hola {name}, ¿{name}?", { nickname: null, name: "Pepe Luis" }), "Hola Pepe, ¿Pepe?");
  assert.equal(fillMassName("Hola {name}", { nickname: null, name: null }), "Hola baby");
  assert.equal(fillMassName("Sin hueco", { nickname: null, name: null }), "Sin hueco");
});
