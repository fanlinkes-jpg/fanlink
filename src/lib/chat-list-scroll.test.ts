import assert from "node:assert/strict";
import test from "node:test";
import { chatListDistanceFromBottom, chatListLoadNotice, chatListShouldLoadMore } from "./chat-list-scroll.ts";

test("al llegar al fondo pide la siguiente página y, si sigue abajo, vuelve a pedir", () => {
  const atBottom = { distanceFromBottom: 10, locked: false, ended: false, searching: false, notice: null };
  assert.equal(chatListShouldLoadMore(atBottom), true);
  // Tras una página con más resultados, el chatter sigue al fondo: hay que encadenar, no esperar otro scroll.
  assert.equal(chatListShouldLoadMore({ ...atBottom, distanceFromBottom: 0 }), true);
  assert.equal(chatListShouldLoadMore({ ...atBottom, locked: true }), false);
  assert.equal(chatListShouldLoadMore({ ...atBottom, ended: true }), false);
  assert.equal(chatListShouldLoadMore({ ...atBottom, searching: true }), false);
  assert.equal(chatListShouldLoadMore({ ...atBottom, notice: "No se han podido cargar más conversaciones." }), false);
  assert.equal(chatListShouldLoadMore({ ...atBottom, distanceFromBottom: 80 }), false);
  assert.equal(chatListShouldLoadMore({ ...atBottom, clientHeight: 0 }), false);
});

test("si OnlyFans no da más, se acaba; si falla, sale un aviso y no se queda cargando", () => {
  assert.deepEqual(chatListLoadNotice({ ok: true, done: true, reason: null }), { ended: true, notice: null });
  assert.deepEqual(chatListLoadNotice({ ok: true, done: false, reason: null }), { ended: false, notice: null });
  assert.deepEqual(chatListLoadNotice({ ok: false, done: false, reason: "Sin datos" }), { ended: false, notice: "Sin datos" });
  assert.deepEqual(chatListLoadNotice({ ok: false, done: false, reason: null }), {
    ended: false,
    notice: "No se han podido cargar más conversaciones.",
  });
  assert.equal(chatListDistanceFromBottom({ scrollHeight: 2000, scrollTop: 1950, clientHeight: 50 }), 0);
  assert.equal(chatListDistanceFromBottom({ scrollHeight: 2000, scrollTop: 100, clientHeight: 50 }) > 48, true);
});
