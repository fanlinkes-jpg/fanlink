import assert from "node:assert/strict";
import test from "node:test";
import { fileCountLabel, firstCoverId, folderGridColumns } from "./vault-folder-tile.ts";

test("el recuento suma lo conocido y no inventa cifras", () => {
  assert.equal(fileCountLabel([3, 4, null, 0]), "7 archivos");
  assert.equal(fileCountLabel([1, null, null, null]), "1 archivo");
  assert.equal(fileCountLabel([0, 0, 0, 0]), "0 archivos");
  assert.equal(fileCountLabel([null, undefined, null, null]), null);
  assert.equal(fileCountLabel([]), null);
});

test("la portada es el primer medio con miniatura", () => {
  assert.equal(firstCoverId([{ id: "a1", kind: "audio" }, { id: "b2", kind: "video" }]), "b2");
  assert.equal(firstCoverId([{ id: "a1", kind: "audio" }]), null);
  assert.equal(firstCoverId([]), null);
  assert.equal(firstCoverId(undefined), null);
});

test("2 columnas en móvil y 3 desde 600 px", () => {
  assert.equal(folderGridColumns(360), 2);
  assert.equal(folderGridColumns(599), 2);
  assert.equal(folderGridColumns(600), 3);
});
