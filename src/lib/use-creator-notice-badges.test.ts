import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeNoticeBadges } from "./notice-badges.ts";

test("un sondeo que salió antes de marcar no vuelve a subir el badge", () => {
  const marks = new Map([
    ["c-gaby", { unread: 0, epoch: 2 }],
  ]);
  // La lectura empezó en epoch 1, cuando aún había 6; la marca es posterior.
  const merged = mergeNoticeBadges(
    [{ creatorId: "c-gaby", unread: 6 }],
    marks,
    1,
  );
  assert.deepEqual(merged, {});
  // Una lectura que empieza después de la marca sí puede traer el 0 del servidor.
  assert.deepEqual(mergeNoticeBadges([{ creatorId: "c-gaby", unread: 0 }], marks, 2), {});
  // Y si llega una nueva de verdad, el recuento posterior a la marca cuenta.
  assert.deepEqual(mergeNoticeBadges([{ creatorId: "c-gaby", unread: 1 }], marks, 2), { "c-gaby": 1 });
});
