import assert from "node:assert/strict";
import { test } from "node:test";
import { identityPatchFromRead } from "../sync/session-link.ts";

const NOW = "2026-12-01T21:00:00.000Z";
const read = { username: "ofreal", name: "Nombre OF", userId: "4242" };

test("sin username de OnlyFans no hay patch: no se inventa el @", () => {
  assert.equal(identityPatchFromRead({ identityHandle: null, identityUserId: null }, null, NOW), null);
  assert.equal(identityPatchFromRead({ identityHandle: null, identityUserId: null }, { username: null, name: "X", userId: "1" }, NOW), null);
  assert.equal(identityPatchFromRead({ identityHandle: null, identityUserId: null }, { username: "  @ ", name: null, userId: null }, NOW, true), null);
});

test("una sesión sin @ lo recibe de users/me", () => {
  const patch = identityPatchFromRead({ identityHandle: null, identityUserId: null }, read, NOW);
  assert.deepEqual(patch, { identityHandle: "ofreal", identityName: "Nombre OF", identityUserId: "4242", identityLabel: "ofreal", identityCheckedAt: NOW });
});

test("si ya está guardado el mismo @ y el mismo id, no se reescribe", () => {
  assert.equal(identityPatchFromRead({ identityHandle: "OfReal", identityUserId: "4242" }, read, NOW), null);
});

test("un id distinto del guardado es otra cuenta: no se toca", () => {
  assert.equal(identityPatchFromRead({ identityHandle: "otra", identityUserId: "999" }, read, NOW), null);
});

test("el login recién hecho manda: sustituye la identidad anterior", () => {
  const patch = identityPatchFromRead({ identityHandle: "otra", identityUserId: "999" }, read, NOW, true);
  assert.equal(patch?.identityHandle, "ofreal");
  assert.equal(patch?.identityUserId, "4242");
});

test("el @ de OnlyFans se guarda sin la arroba", () => {
  assert.equal(identityPatchFromRead({ identityHandle: null, identityUserId: null }, { ...read, username: "@ofreal" }, NOW)?.identityHandle, "ofreal");
});
