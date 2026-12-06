import assert from "node:assert/strict";
import { test } from "node:test";
import { createRefreshCoalescer, sameJson, shouldPaintChatList } from "./refresh-coalescer.ts";

test("lecturas de la lista a la vez: una en curso y una sola repetición para todos los que pidieron mientras tanto", async () => {
  const gates: Array<() => void> = [];
  let runs = 0;
  const refresh = createRefreshCoalescer(() => {
    runs += 1;
    return new Promise<void>((resolve) => { gates.push(resolve); });
  });
  const first = refresh();
  const second = refresh();
  const third = refresh();
  assert.equal(runs, 1);
  assert.equal(second, third);
  gates[0]!();
  await first;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(runs, 2);
  let secondDone = false;
  void second.then(() => { secondDone = true; });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(secondDone, false);
  gates[1]!();
  await Promise.all([second, third]);
  assert.equal(runs, 2);
  // Pasado todo, la siguiente petición vuelve a ejecutar.
  const again = refresh();
  assert.equal(runs, 3);
  gates[2]!();
  await again;
});

test("un fallo de la lectura no deja el coalescedor atascado", async () => {
  let runs = 0;
  const refresh = createRefreshCoalescer(async () => {
    runs += 1;
    throw new Error("red");
  });
  await refresh();
  await refresh();
  assert.equal(runs, 2);
});

test("sameJson: igual contenido = sin repintar; distinto o primera vez = sí", () => {
  const first = sameJson(null, { a: 1, list: [1, 2] });
  assert.equal(first.same, false);
  assert.equal(sameJson(first.text, { a: 1, list: [1, 2] }).same, true);
  assert.equal(sameJson(first.text, { a: 1, list: [1, 3] }).same, false);
});

test("M3: una respuesta idéntica no se pinta; la primera y un cambio sí", () => {
  const first = shouldPaintChatList(null, { threads: [1, 2] });
  assert.equal(first.paint, true);
  const same = shouldPaintChatList(first.text, { threads: [1, 2] });
  assert.equal(same.paint, false);
  assert.equal(same.text, first.text);
  const changed = shouldPaintChatList(first.text, { threads: [1, 3] });
  assert.equal(changed.paint, true);
});
