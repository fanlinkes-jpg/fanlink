import { test } from "node:test";
import assert from "node:assert/strict";
import { createMoveThrottle } from "./move-throttle.ts";

test("solo sale el último movimiento por fotograma", () => {
  const sent: Record<string, unknown>[] = [];
  const queue: (() => void)[] = [];
  const throttle = createMoveThrottle((p) => sent.push(p), (run) => queue.push(run));
  for (let x = 0; x < 10; x += 1) throttle.move({ type: "mouse", action: "move", x });
  assert.equal(queue.length, 1);
  queue.shift()?.();
  assert.deepEqual(sent, [{ type: "mouse", action: "move", x: 9 }]);
});

test("clics y teclas no se pierden y van detrás del movimiento pendiente", () => {
  const sent: Record<string, unknown>[] = [];
  const queue: (() => void)[] = [];
  const throttle = createMoveThrottle((p) => sent.push(p), (run) => queue.push(run));
  throttle.move({ action: "move", x: 5 });
  throttle.send({ action: "down", x: 5 });
  throttle.send({ action: "up", x: 5 });
  throttle.send({ type: "key", key: "Enter" });
  queue.shift()?.();
  assert.deepEqual(sent.map((p) => p.action ?? p.key), ["move", "down", "up", "Enter"]);
});
