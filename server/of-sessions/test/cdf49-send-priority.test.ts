import assert from "node:assert/strict";
import test from "node:test";
import {
  clearAccountChatPace,
  withAccountApi,
  withAccountApiChat,
  withAccountApiSend,
  withAccountApiVault,
} from "../sync/api-list-pace.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("CDF-49: un envío con la cola llena de bóveda, gasto y fondo sale el siguiente", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  // Una petición ya en curso (el envío no la corta).
  const inflight = withAccountApi("acc-send", async () => { order.push("inflight"); await gate; }, "background");
  await tick();
  const vault = withAccountApiVault("acc-send", async () => { order.push("vault"); });
  const spend = withAccountApiChat("acc-send", async () => { order.push("spend"); });
  const bg = withAccountApi("acc-send", async () => { order.push("bg"); });
  const send = withAccountApiSend("acc-send", async () => { order.push("send"); });
  release();
  await Promise.all([inflight, vault, spend, send]);
  assert.deepEqual(order, ["inflight", "send", "spend", "vault"]);
  await bg;
  assert.deepEqual(order, ["inflight", "send", "spend", "vault", "bg"]);
  clearAccountChatPace();
});

test("CDF-49: con envío en cola sigue habiendo una sola petición a la vez por cuenta", async () => {
  clearAccountChatPace();
  let current = 0;
  let max = 0;
  const job = async () => { current += 1; max = Math.max(max, current); await tick(); current -= 1; };
  await Promise.all([
    withAccountApiSend("acc-send-1", job),
    withAccountApiSend("acc-send-1", job),
    withAccountApiChat("acc-send-1", job),
    withAccountApiVault("acc-send-1", job),
    withAccountApi("acc-send-1", job),
  ]);
  assert.equal(max, 1);
  clearAccountChatPace();
});
