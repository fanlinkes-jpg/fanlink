import assert from "node:assert/strict";
import test from "node:test";
import { addPickedMedia, isPaidMedia, mediaNeedsPrice, pieceHasPrice, priceAndMarkPaid, removeMedia, setMediaPaid, tiersToPrice } from "./media-pick.ts";
import { emptyPiece, emptyWizard, MAX_MEDIA, validateStep, type MassPiece, type MassWizard } from "./wizard.ts";

const now = new Date("2026-12-02T10:00:00Z");
const audience = { count: 3, clusters: [{ tier: "whale" as const, label: "Whale", count: 2 }, { tier: "top" as const, label: "Top", count: 1 }], drops: {} as never, missing: [] };
const withPiece = (piece: MassPiece): MassWizard => ({ ...emptyWizard(), name: "Prueba", messages: [piece] });
const errorsOf = (piece: MassPiece) => validateStep(2, withPiece(piece), { now, audience });

test("un medio nuevo entra gratis si el mensaje no tiene precio, y de pago si ya lo tiene", () => {
  const free = addPickedMedia(emptyPiece(), "c1", [{ id: "a", title: "A", creatorId: "c1" }]);
  assert.deepEqual(free.vaultIds, ["a"]);
  assert.deepEqual(free.ppvVaultIds, []);
  const priced = addPickedMedia({ ...emptyPiece(), vaultIds: ["a"], ppvVaultIds: ["a"], prices: { whale: 1_000 } }, "c1", [{ id: "b", title: "B", creatorId: "c1" }]);
  assert.deepEqual(priced.ppvVaultIds, ["a", "b"]);
});

test("no entran medios de otra creadora, repetidos ni más de MAX_MEDIA", () => {
  const piece = addPickedMedia(emptyPiece(), "c1", [{ id: "a", title: "A", creatorId: "c1" }, { id: "x", title: "X", creatorId: "otra" }, { id: "a", title: "A", creatorId: "c1" }]);
  assert.deepEqual(piece.vaultIds, ["a"]);
  const many = addPickedMedia(emptyPiece(), "c1", Array.from({ length: MAX_MEDIA + 3 }, (_, i) => ({ id: `m${i}`, title: "", creatorId: "c1" })));
  assert.equal(many.vaultIds.length, MAX_MEDIA);
});

test("un medio gratis y otro de pago con precio por tipo de fan es un mensaje válido", () => {
  let piece = addPickedMedia(emptyPiece(), "c1", [{ id: "a", title: "A", creatorId: "c1" }, { id: "b", title: "B", creatorId: "c1" }]);
  assert.equal(mediaNeedsPrice(piece), true);
  piece = priceAndMarkPaid({ ...piece, body: "Hola" }, "b", 1_000, tiersToPrice(audience.clusters));
  assert.deepEqual(piece.vaultIds, ["a", "b"]);
  assert.deepEqual(piece.ppvVaultIds, ["b"]);
  assert.deepEqual(piece.prices, { whale: 1_000, top: 1_000 });
  assert.equal(isPaidMedia(piece, "a"), false);
  assert.equal(isPaidMedia(piece, "b"), true);
  assert.deepEqual(errorsOf(piece), []);
});

test("pasar a de pago con precio ya puesto no lo vuelve a pedir; sin medios de pago el precio se quita", () => {
  let piece: MassPiece = { ...emptyPiece(), body: "Hola", vaultIds: ["a", "b"], ppvVaultIds: ["a"], prices: { whale: 500 } };
  assert.equal(mediaNeedsPrice(piece), false);
  piece = setMediaPaid(piece, "b", true);
  assert.deepEqual(piece.ppvVaultIds, ["a", "b"]);
  piece = setMediaPaid(setMediaPaid(piece, "a", false), "b", false);
  assert.deepEqual(piece.ppvVaultIds, []);
  assert.deepEqual(piece.prices, {});
  assert.equal(pieceHasPrice(piece), false);
  assert.deepEqual(errorsOf(piece), []);
});

test("quitar el último medio de pago deja el mensaje sin precio huérfano; quitar uno gratis no toca el precio", () => {
  const base: MassPiece = { ...emptyPiece(), body: "Hola", vaultIds: ["a", "b"], ppvVaultIds: ["b"], prices: { whale: 1_000 } };
  const noPaid = removeMedia(base, "b");
  assert.deepEqual(noPaid.vaultIds, ["a"]);
  assert.deepEqual(noPaid.prices, {});
  assert.deepEqual(errorsOf(noPaid), []);
  const noFree = removeMedia(base, "a");
  assert.deepEqual(noFree.prices, { whale: 1_000 });
  assert.deepEqual(noFree.ppvVaultIds, ["b"]);
});

test("sin audiencia por tipos (automáticos) el precio va a todos los tipos; con audiencia vacía, a ninguno", () => {
  assert.ok(tiersToPrice(null).length > 1);
  assert.deepEqual(tiersToPrice([]), []);
});
