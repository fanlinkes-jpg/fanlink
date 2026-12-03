import assert from "node:assert/strict";
import test from "node:test";
import { addPickedMedia, isPaidMedia, massMessagePriceCents, mediaNeedsPrice, missingVaultMediaError, pieceHasPrice, priceAndMarkPaid, priceDialogInitial, removeMedia, setMediaPaid, sharedTierPrice, tiersToPrice } from "./media-pick.ts";
import { emptyPiece, emptyWizard, MAX_MEDIA, validateStep, type MassPiece, type MassWizard } from "./wizard.ts";

const now = new Date("2026-12-02T10:00:00Z");
const audience = { count: 3, clusters: [{ tier: "whale" as const, label: "Whale", count: 2 }, { tier: "top" as const, label: "Top", count: 1 }], drops: {} as never, missing: [] };
const withPiece = (piece: MassPiece): MassWizard => ({ ...emptyWizard(), name: "Prueba", messages: [piece] });
const errorsOf = (piece: MassPiece) => validateStep(2, withPiece(piece), { now, audience });

test("un medio nuevo entra gratis si el mensaje no tiene precio, y de pago si ya lo tiene", () => {
  const free = addPickedMedia(emptyPiece(), "c1", [{ id: "a", title: "A", creatorId: "c1" }]).piece;
  assert.deepEqual(free.vaultIds, ["a"]);
  assert.deepEqual(free.ppvVaultIds, []);
  const priced = addPickedMedia({ ...emptyPiece(), vaultIds: ["a"], ppvVaultIds: ["a"], prices: { whale: 1_000 } }, "c1", [{ id: "b", title: "B", creatorId: "c1" }]).piece;
  assert.deepEqual(priced.ppvVaultIds, ["a", "b"]);
});

test("no entran medios de otra creadora ni repetidos; al pasar de 12 se avisa y no se recorta en silencio", () => {
  const piece = addPickedMedia(emptyPiece(), "c1", [{ id: "a", title: "A", creatorId: "c1" }, { id: "x", title: "X", creatorId: "otra" }, { id: "a", title: "A", creatorId: "c1" }]);
  assert.deepEqual(piece.piece.vaultIds, ["a"]);
  assert.equal(piece.skippedOther, 1);
  assert.equal(piece.skippedLimit, 0);
  const many = addPickedMedia(emptyPiece(), "c1", Array.from({ length: MAX_MEDIA + 3 }, (_, i) => ({ id: `m${i}`, title: "", creatorId: "c1" })));
  assert.equal(many.piece.vaultIds.length, MAX_MEDIA);
  assert.equal(many.skippedLimit, 3);
});

test("un medio gratis y otro de pago con precio por tipo de fan es un mensaje válido", () => {
  let piece = addPickedMedia(emptyPiece(), "c1", [{ id: "a", title: "A", creatorId: "c1" }, { id: "b", title: "B", creatorId: "c1" }]).piece;
  assert.equal(mediaNeedsPrice(piece), true);
  piece = priceAndMarkPaid({ ...piece, body: "Hola" }, "b", 1_000, tiersToPrice(audience.clusters));
  assert.deepEqual(piece.vaultIds, ["a", "b"]);
  assert.deepEqual(piece.ppvVaultIds, ["b"]);
  assert.deepEqual(piece.prices, { whale: 1_000, top: 1_000 });
  assert.equal(isPaidMedia(piece, "a"), false);
  assert.equal(isPaidMedia(piece, "b"), true);
  assert.deepEqual(errorsOf(piece), []);
});

test("pasar a de pago con precio ya puesto no lo vuelve a pedir; sin medios de pago el precio se quita y se avisa", () => {
  let piece: MassPiece = { ...emptyPiece(), body: "Hola", vaultIds: ["a", "b"], ppvVaultIds: ["a"], prices: { whale: 500, top: 500 } };
  assert.equal(mediaNeedsPrice(piece), false);
  piece = setMediaPaid(piece, "b", true).piece;
  assert.deepEqual(piece.ppvVaultIds, ["a", "b"]);
  const first = setMediaPaid(piece, "a", false);
  assert.equal(first.clearedPrice, false);
  const last = setMediaPaid(first.piece, "b", false);
  assert.equal(last.clearedPrice, true);
  assert.deepEqual(last.piece.ppvVaultIds, []);
  assert.deepEqual(last.piece.prices, {});
  assert.equal(pieceHasPrice(last.piece), false);
  assert.deepEqual(errorsOf(last.piece), []);
});

test("quitar el último medio de pago avisa y quita el precio; quitar uno gratis no toca el precio", () => {
  const base: MassPiece = { ...emptyPiece(), body: "Hola", vaultIds: ["a", "b"], ppvVaultIds: ["b"], prices: { whale: 1_000, top: 1_000 } };
  const noPaid = removeMedia(base, "b");
  assert.equal(noPaid.clearedPrice, true);
  assert.deepEqual(noPaid.piece.vaultIds, ["a"]);
  assert.deepEqual(noPaid.piece.prices, {});
  assert.deepEqual(errorsOf(noPaid.piece), []);
  const noFree = removeMedia(base, "a");
  assert.equal(noFree.clearedPrice, false);
  assert.deepEqual(noFree.piece.prices, { whale: 1_000, top: 1_000 });
  assert.deepEqual(noFree.piece.ppvVaultIds, ["b"]);
});

test("sin audiencia por tipos (automáticos) el precio va a todos los tipos; con audiencia vacía, a ninguno", () => {
  assert.ok(tiersToPrice(null).length > 1);
  assert.deepEqual(tiersToPrice([]), []);
});

test("el diálogo de precio del masivo no admite céntimos ni más de 200 $ (B2)", () => {
  assert.deepEqual(massMessagePriceCents(""), { ok: true, cents: null });
  assert.deepEqual(massMessagePriceCents("Gratis"), { ok: true, cents: null });
  assert.deepEqual(massMessagePriceCents("10"), { ok: true, cents: 1_000 });
  assert.deepEqual(massMessagePriceCents("3"), { ok: true, cents: 300 });
  assert.deepEqual(massMessagePriceCents("200"), { ok: true, cents: 20_000 });
  assert.deepEqual(massMessagePriceCents("5,50"), { ok: false });
  assert.deepEqual(massMessagePriceCents("10.5"), { ok: false });
  assert.deepEqual(massMessagePriceCents("201"), { ok: false });
  assert.deepEqual(massMessagePriceCents("2"), { ok: false });
});

test("Cambiar precio usa el precio actual y detecta si los tipos ya tienen importes distintos (B3)", () => {
  const same = sharedTierPrice({ prices: { whale: 1_000, top: 1_000 } }, ["whale", "top"]);
  assert.deepEqual(same, { cents: 1_000, mixed: false });
  assert.equal(priceDialogInitial(same.cents), "10");
  const mixed = sharedTierPrice({ prices: { whale: 1_000, top: 2_000 } }, ["whale", "top"]);
  assert.equal(mixed.mixed, true);
  assert.equal(mixed.cents, null);
  assert.equal(priceDialogInitial(mixed.cents), "");
  const empty = sharedTierPrice({ prices: {} }, ["whale", "top"]);
  assert.deepEqual(empty, { cents: null, mixed: false });
});

test("un medio ausente se nombra por su id (B7)", () => {
  assert.match(missingVaultMediaError(["foto-verano"]), /foto-verano/);
  assert.match(missingVaultMediaError(["a", "b"]), /a, b/);
});
