import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  clearAccountChatPace,
  withAccountApi,
  withAccountApiChat,
  withAccountApiSend,
  withAccountApiVault,
} from "../sync/api-list-pace.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

let keep: ReturnType<typeof setInterval> | undefined;
before(() => { keep = setInterval(() => undefined, 1000); });
after(() => { if (keep) clearInterval(keep); });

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
  // Con la bóveda abierta (dueño, 02:00) su página va justo detrás del envío y delante del gasto.
  assert.deepEqual(order, ["inflight", "send", "vault", "spend"]);
  await bg;
  assert.deepEqual(order, ["inflight", "send", "vault", "spend", "bg"]);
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

test("CDF-49: un envío no espera detrás de lecturas de chat posteriores", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const inflight = withAccountApiChat("acc-later", async () => { order.push("chat-previa"); await gate; });
  await tick();
  const send = withAccountApiSend("acc-later", async () => { order.push("send"); });
  const later = [1, 2, 3].map((n) => withAccountApiChat("acc-later", async () => { order.push(`chat-${n}`); }));
  release();
  await Promise.all([inflight, send, ...later]);
  assert.deepEqual(order, ["chat-previa", "send", "chat-1", "chat-2", "chat-3"]);
  clearAccountChatPace();
});
