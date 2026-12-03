import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyKey, textFromComposition, textFromInput, type KeyLike } from "./login-keys.ts";

const key = (partial: Partial<KeyLike> & { key: string }): KeyLike => ({
  code: "",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...partial,
});

test("Option+2 en Mac español (@) va como texto, sin código ni Alt", () => {
  assert.deepEqual(classifyKey(key({ key: "@", code: "Digit2", altKey: true }), true), { kind: "text" });
  assert.equal(textFromInput({ inputType: "insertText", data: "@", isComposing: false }), "@");
});

test("AltGr en Windows (Ctrl+Alt) también es texto: @ # €", () => {
  for (const [char, code] of [["@", "Digit2"], ["#", "Digit3"], ["€", "KeyE"]] as const) {
    assert.deepEqual(classifyKey(key({ key: char, code, ctrlKey: true, altKey: true }), true), { kind: "text" }, char);
  }
});

test("ñ, ç, # y € sueltos son texto", () => {
  for (const char of ["ñ", "Ñ", "ç", "#", "€", "a", " ", "1"]) {
    assert.deepEqual(classifyKey(key({ key: char }), true), { kind: "text" }, char);
  }
});

test("tilde muerta: ´ se ignora y la composición manda á", () => {
  assert.deepEqual(classifyKey(key({ key: "Dead", code: "Quote" }), true), { kind: "ignore" });
  assert.deepEqual(classifyKey(key({ key: "a", code: "KeyA", isComposing: true }), true), { kind: "ignore" });
  assert.equal(textFromInput({ inputType: "insertCompositionText", data: "á", isComposing: true }), null);
  assert.equal(textFromComposition("á"), "á");
  assert.equal(textFromComposition("é"), "é");
  assert.equal(textFromComposition(""), null);
});

test("teclas especiales van con código: Enter, Backspace, Tab, flechas, Escape, Delete", () => {
  for (const name of ["Enter", "Backspace", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Escape", "Delete"]) {
    const verdict = classifyKey(key({ key: name, code: name }), true);
    assert.equal(verdict.kind, "key", name);
    if (verdict.kind === "key") assert.deepEqual(verdict.payload, { type: "key", key: name, code: name, down: true });
  }
  const shiftTab = classifyKey(key({ key: "Tab", code: "Tab", shiftKey: true }), false);
  assert.equal(shiftTab.kind === "key" && shiftTab.payload.modifiers, 8);
});

test("Cmd/Ctrl+A y +Z son atajo con Ctrl; Cmd+V, C y X se dejan al navegador (pegar)", () => {
  const cmdA = classifyKey(key({ key: "a", code: "KeyA", metaKey: true }), true);
  assert.equal(cmdA.kind, "key");
  if (cmdA.kind === "key") assert.deepEqual(cmdA.payload, { type: "key", key: "a", code: "KeyA", down: true, modifiers: 2 });
  const ctrlZ = classifyKey(key({ key: "z", code: "KeyZ", ctrlKey: true }), true);
  assert.equal(ctrlZ.kind === "key" && ctrlZ.payload.modifiers, 2);
  for (const letter of ["v", "c", "x"]) {
    assert.deepEqual(classifyKey(key({ key: letter, code: `Key${letter.toUpperCase()}`, metaKey: true }), true), { kind: "browser" });
  }
});

test("modificadores sueltos no mandan nada", () => {
  for (const name of ["Shift", "Alt", "AltGraph", "Meta", "Control"]) {
    assert.deepEqual(classifyKey(key({ key: name }), true), { kind: "ignore" });
  }
});
