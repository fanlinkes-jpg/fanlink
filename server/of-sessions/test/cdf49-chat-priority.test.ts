import assert from "node:assert/strict";
import test from "node:test";
import { clearAccountChatPace, withAccountApi, withAccountApiChat, withAccountApiVault } from "../sync/api-list-pace.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("CDF-49: el chat pasa delante de la bóveda y del fondo; la bóveda solo avanza sin chat esperando", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  // Una página de bóveda ya en curso: no se corta.
  const v1 = withAccountApiVault("acc-49", async () => { order.push("v1"); await gate; });
  await tick();
  const v2 = withAccountApiVault("acc-49", async () => { order.push("v2"); });
  const v3 = withAccountApiVault("acc-49", async () => { order.push("v3"); });
  const bg = withAccountApi("acc-49", async () => { order.push("bg"); });
  const c1 = withAccountApiChat("acc-49", async () => { order.push("c1"); });
  const c2 = withAccountApiChat("acc-49", async () => { order.push("c2"); });
  release();
  await Promise.all([v1, v2, v3, c1, c2]);
  // El fondo queda frenado por la bóveda (VAULT_HOLD_MS); no lo esperamos.
  assert.deepEqual(order, ["v1", "c1", "c2", "v2", "v3"]);
  await bg;
  assert.deepEqual(order.slice(-1), ["bg"]);
  clearAccountChatPace();
});

test("CDF-49: entre dos peticiones de chat cabe como mucho una página de bóveda", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const c1 = withAccountApiChat("acc-49b", async () => { order.push("c1"); await gate; });
  await tick();
  const vs = [1, 2, 3].map((n) => withAccountApiVault("acc-49b", async () => {
    order.push(`v${n}`);
    // Mientras corre la primera página llega otra petición de chat.
    if (n === 1) void withAccountApiChat("acc-49b", async () => { order.push("c2"); });
  }));
  release();
  await Promise.all([c1, ...vs]);
  await tick();
  assert.deepEqual(order, ["c1", "v1", "c2", "v2", "v3"]);
  clearAccountChatPace();
});

test("CDF-49: una sola petición a la vez por cuenta también con chat (no sube el ritmo)", async () => {
  clearAccountChatPace();
  let current = 0;
  let max = 0;
  const job = async () => { current += 1; max = Math.max(max, current); await tick(); current -= 1; };
  await Promise.all([withAccountApiChat("acc-49c", job), withAccountApiChat("acc-49c", job), withAccountApiVault("acc-49c", job), withAccountApi("acc-49c", job, "ui")]);
  assert.equal(max, 1);
  clearAccountChatPace();
});
