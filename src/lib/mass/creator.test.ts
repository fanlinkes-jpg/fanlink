import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { lockedMassCreator, massCreatorRailHint, resolveMassCreator } from "./creator.ts";

const creators = [{ id: "a" }, { id: "b" }, { id: "c" }];

test("la creadora del masivo es la seleccionada en la columna izquierda", () => {
  assert.equal(resolveMassCreator({ sharedId: "b", creators }), "b");
  assert.equal(resolveMassCreator({ sharedId: "c", creators }), "c");
});

test("con «Todas», sin selección o una creadora desconocida, usa la primera", () => {
  assert.equal(resolveMassCreator({ sharedId: "all", creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: "", creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: null, creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: "zzz", creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: "b", creators: [] }), "");
});

test("un masivo duplicado o con atajo conserva su creadora; si ya no existe, la de la columna", () => {
  assert.equal(resolveMassCreator({ sharedId: "a", creators, forcedId: "c" }), "c");
  assert.equal(resolveMassCreator({ sharedId: "b", creators, forcedId: "ya-no-existe" }), "b");
});

test("el paso 1 del editor ya no tiene el desplegable «Creadora»", () => {
  const source = readFileSync(new URL("../../features/mass-editor.tsx", import.meta.url), "utf8");
  assert.equal(source.includes('aria-label="Creadora"'), false);
  assert.equal(/<Select\b/.test(source), false);
  assert.ok(source.includes("resolveMassCreator("));
});

test("al abrir se fija la creadora; un cambio de la columna izquierda no la cambia", () => {
  const opened = lockedMassCreator({ sharedId: "a", creators });
  assert.equal(opened, "a");
  assert.equal(lockedMassCreator({ sharedId: "b", creators, alreadyLocked: opened }), "a");
  assert.equal(lockedMassCreator({ sharedId: "b", creators, forcedId: "c", alreadyLocked: null }), "c");
});

test("el aviso de la columna izquierda no aparece si ya hay creadora fijada", () => {
  assert.equal(massCreatorRailHint(null), "(la de la columna izquierda)");
  assert.equal(massCreatorRailHint(undefined), "(la de la columna izquierda)");
  assert.equal(massCreatorRailHint(""), "(la de la columna izquierda)");
  assert.equal(massCreatorRailHint("a"), null);
});

test("el editor fija la creadora al abrir, omite el aviso con forcedId y muestra Creadora en Revisar", () => {
  const source = readFileSync(new URL("../../features/mass-editor.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("lockedMassCreator("));
  assert.ok(source.includes("massCreatorRailHint("));
  assert.ok(source.includes('data-testid="mass-review-creator"'));
  const page = readFileSync(new URL("../../features/mass-messages-page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes('data-testid="mass-confirm-creator"'));
  assert.match(page, /Creadora:/);
});
