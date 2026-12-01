import assert from "node:assert/strict";
import { test } from "node:test";
import { isPlaceholderHandle, ofHandleLabel, reconcileCreatorHandle } from "./creator-handle.ts";

test("«@nueva» y vacío son relleno; un @ escrito a mano no", () => {
  assert.equal(isPlaceholderHandle("@nueva"), true);
  assert.equal(isPlaceholderHandle(" Nueva "), true);
  assert.equal(isPlaceholderHandle(""), true);
  assert.equal(isPlaceholderHandle("@jose"), false);
});

test("el @ sale del username de OnlyFans o es null (Sin datos)", () => {
  assert.equal(ofHandleLabel("ofreal"), "@ofreal");
  assert.equal(ofHandleLabel("@ofreal"), "@ofreal");
  assert.equal(ofHandleLabel(null), null);
  assert.equal(ofHandleLabel("  "), null);
});

test("la ficha con «@nueva» pasa al @ real; sin dato real queda vacía, no «@nueva»", () => {
  assert.equal(reconcileCreatorHandle("@nueva", "ofreal"), "@ofreal");
  assert.equal(reconcileCreatorHandle("", "ofreal"), "@ofreal");
  assert.equal(reconcileCreatorHandle("@nueva", null), "");
  assert.equal(reconcileCreatorHandle("@escrito", "ofreal"), "@escrito");
});

import { creatorHandleCell } from "./creator-handle.ts";

test("columna «ID del Creador»: @ de OnlyFans; sin dato, «Sin datos», nunca «nueva»", () => {
  assert.equal(creatorHandleCell("ofreal", "@nueva"), "@ofreal");
  assert.equal(creatorHandleCell("@ofreal", ""), "@ofreal");
  assert.equal(creatorHandleCell(null, "@nueva"), "Sin datos");
  assert.equal(creatorHandleCell(undefined, ""), "Sin datos");
  assert.equal(creatorHandleCell("", "nueva"), "Sin datos");
  assert.equal(creatorHandleCell(null, "@escrito"), "@escrito");
  for (const [identity, handle] of [["ofreal", "@nueva"], [null, "@nueva"], [null, ""]] as const) {
    assert.equal(creatorHandleCell(identity, handle).toLowerCase().includes("nueva"), false);
  }
});
