import assert from "node:assert/strict";
import test from "node:test";
import { ACCOUNT_API_CONCURRENCY, accountApiUrgentWaiting, clearAccountChatPace, mapLimited, withAccountApi } from "../sync/api-list-pace.ts";

test("mapLimited deja correr 3 tareas a la vez, no de una en una", async () => {
  let current = 0;
  let max = 0;
  const seen: number[] = [];
  await mapLimited([1, 2, 3, 4, 5], async (item) => {
    current += 1;
    max = Math.max(max, current);
    seen.push(item);
    await new Promise((resolve) => setTimeout(resolve, 30));
    current -= 1;
  }, ACCOUNT_API_CONCURRENCY);
  assert.equal(max, 3);
  assert.deepEqual(seen.sort((a, b) => a - b), [1, 2, 3, 4, 5]);
});

test("las peticiones de la UI se cuelan delante de las de fondo y no se pisan entre sí", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  const bg = withAccountApi("acc-prio", async () => {
    order.push("bg-start");
    await first;
    order.push("bg-end");
  }, "background");
  await new Promise((resolve) => setTimeout(resolve, 5));
  const moreBg = withAccountApi("acc-prio", async () => { order.push("bg2"); }, "background");
  const ui = withAccountApi("acc-prio", async () => { order.push("ui"); }, "ui");
  release();
  await Promise.all([bg, moreBg, ui]);
  assert.deepEqual(order, ["bg-start", "bg-end", "ui", "bg2"]);
  clearAccountChatPace();
});

test("accountApiUrgentWaiting es verdadero solo si hay una petición de la UI en cola", async () => {
  clearAccountChatPace();
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  const bg = withAccountApi("acc-urg", () => first, "background");
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(accountApiUrgentWaiting("acc-urg"), false);
  const ui = withAccountApi("acc-urg", async () => undefined, "ui");
  assert.equal(accountApiUrgentWaiting("acc-urg"), true);
  release();
  await Promise.all([bg, ui]);
  assert.equal(accountApiUrgentWaiting("acc-urg"), false);
  clearAccountChatPace();
});
