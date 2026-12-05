import assert from "node:assert/strict";
import test from "node:test";
import { creatorBadgeLabel } from "./creator-badge-label.ts";

test("la burbuja plegada dice el total y las dos cifras cuando hay chats y avisos", () => {
  assert.equal(creatorBadgeLabel(3, 2), "5 en total: 3 chats sin leer y 2 avisos");
  assert.equal(creatorBadgeLabel(1, 1), "2 en total: 1 chat sin leer y 1 aviso");
});

test("con una sola cifra, dice solo esa", () => {
  assert.equal(creatorBadgeLabel(4, 0), "4 chats sin leer");
  assert.equal(creatorBadgeLabel(0, 1), "1 aviso");
});

test("sin nada pendiente no hay texto", () => {
  assert.equal(creatorBadgeLabel(0, 0), "");
  assert.equal(creatorBadgeLabel(-2, 0), "");
});
