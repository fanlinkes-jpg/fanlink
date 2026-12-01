import assert from "node:assert/strict";
import test from "node:test";
import {
  VAULT_GRID_CLASS,
  VAULT_MODAL_FRAME_CLASS,
  vaultGridColumns,
  vaultModalBox,
} from "./vault-grid.ts";

test("el modal cabe en la ventana y no supera 1200×900", () => {
  assert.deepEqual(vaultModalBox(1024, 640), { width: 992, height: 608 });
  assert.deepEqual(vaultModalBox(1280, 800), { width: 1200, height: 768 });
  assert.deepEqual(vaultModalBox(1440, 900), { width: 1200, height: 868 });
  assert.deepEqual(vaultModalBox(1920, 1080), { width: 1200, height: 900 });
  assert.match(VAULT_MODAL_FRAME_CLASS, /min\(1200px,calc\(100vw-2rem\)\)/);
  assert.match(VAULT_MODAL_FRAME_CLASS, /min\(900px,calc\(100dvh-2rem\)\)/);
});

test("la cuadrícula usa auto-fill y se adapta al ancho disponible", () => {
  assert.equal(vaultGridColumns(320), 2);
  assert.equal(vaultGridColumns(500), 3);
  assert.equal(vaultGridColumns(660), 4);
  assert.equal(vaultGridColumns(868), 5);
  assert.equal(vaultGridColumns(1020), 6);
  assert.equal(vaultGridColumns(2000), 13);
  assert.match(VAULT_GRID_CLASS, /auto-fill,minmax\(140px,1fr\)/);
  assert.match(VAULT_GRID_CLASS, /overflow-y-auto/);
});
