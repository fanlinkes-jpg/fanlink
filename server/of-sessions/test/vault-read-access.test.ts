import assert from "node:assert/strict";
import { test } from "node:test";
import { vaultReadAccessError } from "../sync/vault-read.ts";

test("el chat sigue exigiendo el permiso de mensajes", () => {
  assert.equal(vaultReadAccessError({ role: "owner", perms: [] }), null);
  assert.equal(vaultReadAccessError({ role: "member", perms: ["mensajes"] }), null);
  assert.match(vaultReadAccessError({ role: "member", perms: ["vault"] }) ?? "", /permiso para escribir/);
  assert.match(vaultReadAccessError({ role: "member", perms: ["campanas"] }) ?? "", /permiso para escribir/);
});

test("desde el masivo se acepta el permiso de bóveda o el de masivos, con un error claro", () => {
  assert.equal(vaultReadAccessError({ role: "member", perms: ["vault"] }, "masivo"), null);
  assert.equal(vaultReadAccessError({ role: "member", perms: ["campanas"] }, "masivo"), null);
  assert.equal(vaultReadAccessError({ role: "member", perms: ["mensajes"] }, "masivo"), null);
  assert.match(vaultReadAccessError({ role: "member", perms: [] }, "masivo") ?? "", /permiso de bóveda o el de masivos/);
});
