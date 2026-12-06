import test from "node:test";
import assert from "node:assert/strict";
import { MOBILE_CHAT_QUERY, isMobileChat, parseMensajesSearch, visibleSafeAreaBottom, visualViewportBox } from "./mobile-thread.ts";

test("hilo=1 abre el hilo en móvil; el resto se ignora", () => {
  assert.deepEqual(parseMensajesSearch({ hilo: "1" }), { hilo: 1 });
  assert.deepEqual(parseMensajesSearch({ hilo: 1 }), { hilo: 1 });
  assert.deepEqual(parseMensajesSearch({ hilo: "0" }), {});
  assert.deepEqual(parseMensajesSearch({ hilo: "abc" }), {});
  assert.deepEqual(parseMensajesSearch({}), {});
});

test("ficha=1 solo vale dentro de un hilo", () => {
  assert.deepEqual(parseMensajesSearch({ hilo: "1", ficha: "1" }), { hilo: 1, ficha: 1 });
  assert.deepEqual(parseMensajesSearch({ hilo: 1, ficha: 1 }), { hilo: 1, ficha: 1 });
  assert.deepEqual(parseMensajesSearch({ hilo: 1, ficha: "0" }), { hilo: 1 });
  assert.deepEqual(parseMensajesSearch({ ficha: 1 }), {});
});

test("móvil es por debajo de 768 px y sin matchMedia no lo es", () => {
  assert.equal(MOBILE_CHAT_QUERY, "(max-width: 767px)");
  assert.equal(isMobileChat(undefined), false);
  assert.equal(isMobileChat(() => ({ matches: true })), true);
  assert.equal(isMobileChat(() => ({ matches: false })), false);
  assert.equal(isMobileChat(() => { throw new Error("x"); }), false);
});

test("el hilo móvil sigue al viewport visual (teclado)", () => {
  assert.deepEqual(visualViewportBox({ height: 500.4, offsetTop: 12.6 }), { height: "500px", top: "13px" });
  assert.deepEqual(visualViewportBox({ height: 844, offsetTop: -3 }), { height: "844px", top: "0px" });
  assert.equal(visualViewportBox({ height: 0, offsetTop: 0 }), null);
  assert.equal(visualViewportBox(null), null);
});

test("el padding del composer no suma la zona segura dos veces", () => {
  const iphone = { visualHeight: 844, visualTop: 0, innerHeight: 844, screenHeight: 844, safeBottom: 34 };
  assert.equal(visibleSafeAreaBottom(iphone), 34);
  // Safari visible o teclado: el viewport visual ya termina por encima de la barra de inicio
  assert.equal(visibleSafeAreaBottom({ ...iphone, visualHeight: 800, innerHeight: 800 }), 8);
  assert.equal(visibleSafeAreaBottom({ ...iphone, visualHeight: 500, innerHeight: 500 }), 8);
  // Solape parcial
  assert.equal(visibleSafeAreaBottom({ ...iphone, visualHeight: 820, innerHeight: 820 }), 10);
  // Sin zona segura (Chrome en escritorio o emulación sin inset)
  assert.equal(visibleSafeAreaBottom({ ...iphone, safeBottom: 0 }), 8);
  // Emulador sin screen de dispositivo: se usa innerHeight
  assert.equal(visibleSafeAreaBottom({ visualHeight: 844, visualTop: 0, innerHeight: 844, screenHeight: 1440, safeBottom: 34 }), 34);
});
