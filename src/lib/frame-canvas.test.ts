import assert from "node:assert/strict";
import { test } from "node:test";
import { planFrame } from "./frame-canvas.ts";

test("el buffer no cambia al alternar entre el fotograma 1x y la captura nítida 2x", () => {
  let logical: { width: number; height: number } | null = null;
  const buffers: string[] = [];
  for (const [w, h] of [[1440, 900], [2880, 1800], [1440, 900], [1440, 900], [2880, 1800]] as const) {
    const plan = planFrame(logical, { width: w, height: h });
    logical = plan.logical;
    buffers.push(`${plan.buffer.width}x${plan.buffer.height}`);
  }
  assert.deepEqual(new Set(buffers), new Set(["2880x1800"]));
  assert.deepEqual(logical, { width: 1440, height: 900 });
});

test("el buffer solo cambia cuando cambia el viewport, y vuelve a ser estable con panel impar", () => {
  const first = planFrame(null, { width: 775, height: 885 });
  assert.deepEqual(first.buffer, { width: 1550, height: 1770 });
  const sharp = planFrame(first.logical, { width: 1550, height: 1770 });
  assert.deepEqual(sharp.buffer, first.buffer);
  assert.deepEqual(sharp.logical, { width: 775, height: 885 });
  const resized = planFrame(sharp.logical, { width: 1440, height: 900 });
  assert.deepEqual(resized.logical, { width: 1440, height: 900 });
  assert.deepEqual(resized.buffer, { width: 2880, height: 1800 });
});
