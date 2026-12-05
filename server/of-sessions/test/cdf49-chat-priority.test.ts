import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { clearAccountChatPace, withAccountApi, withAccountApiChat, withAccountApiUi, withAccountApiVault } from "../sync/api-list-pace.ts";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

let keep: ReturnType<typeof setInterval> | undefined;
before(() => { keep = setInterval(() => undefined, 1000); });
after(() => { if (keep) clearInterval(keep); });

test("CDF-49: sin la bóveda abierta (ui normal) el chat va delante y tras un chat se cede un turno a la ui", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  // Una página de bóveda ya en curso: no se corta.
  const v1 = withAccountApiUi("acc-49", async () => { order.push("v1"); await gate; });
  await tick();
  const v2 = withAccountApiUi("acc-49", async () => { order.push("v2"); });
  const v3 = withAccountApiUi("acc-49", async () => { order.push("v3"); });
  const bg = withAccountApi("acc-49", async () => { order.push("bg"); });
  const c1 = withAccountApiChat("acc-49", async () => { order.push("c1"); });
  const c2 = withAccountApiChat("acc-49", async () => { order.push("c2"); });
  release();
  await Promise.all([v1, v2, v3, c1, c2]);
  // Tras un chat se cede un turno a la bóveda, para que el chat continuo no la deje parada.
  // El fondo queda frenado por la bóveda (VAULT_HOLD_MS); no lo esperamos aquí.
  // Sin bóveda abierta no hay freno de fondo: el fondo puede colarse en un hueco, pero el orden de lo demás se mantiene.
  assert.deepEqual(order.filter((step) => step !== "bg"), ["v1", "c1", "v2", "c2", "v3"]);
  await bg;
  assert.ok(order.includes("bg"));
  clearAccountChatPace();
});

test("CDF-49: sin la bóveda abierta, entre dos peticiones de chat cabe como mucho una petición ui", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const c1 = withAccountApiChat("acc-49b", async () => { order.push("c1"); await gate; });
  await tick();
  const vs = [1, 2, 3].map((n) => withAccountApiUi("acc-49b", async () => {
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

test("CDF-49: con la bóveda abierta sus páginas van delante del chat y del fondo", async () => {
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
  // Bóveda abierta: máxima prioridad tras un envío (el chat espera).
  // El fondo queda frenado por la bóveda (VAULT_HOLD_MS); no lo esperamos aquí.
  assert.deepEqual(order, ["v1", "v2", "v3", "c1", "c2"]);
  await bg;
  assert.deepEqual(order.slice(-1), ["bg"]);
  clearAccountChatPace();
});

test("CDF-49: con la bóveda abierta, un chat que llega no se cuela entre sus páginas", async () => {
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
  assert.deepEqual(order, ["c1", "v1", "v2", "v3", "c2"]);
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

test("CDF-49: el hueco de 1,5 s se respeta aunque haya chat en cola", async () => {
  clearAccountChatPace();
  const { awaitAccountGap, REQUEST_GAP_MS } = await import("../sync/api-list-pace.ts");
  let now = 1_000_000;
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); now += ms; };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = withAccountApi("acc-gap", async () => {
    await awaitAccountGap("acc-gap", () => now, sleep);
    await gate;
  });
  await tick();
  const chat = withAccountApiChat("acc-gap", async () => {
    await awaitAccountGap("acc-gap", () => now, sleep);
  });
  release();
  await Promise.all([first, chat]);
  assert.deepEqual(waits, [REQUEST_GAP_MS]);
  clearAccountChatPace();
});

test("CDF-49: la bóveda y el fondo avanzan con chat continuo", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let chats = 0;
  let more = true;
  const queueNext = (): void => {
    if (!more) return;
    void withAccountApiChat("acc-cont", async () => {
      chats += 1;
      order.push("chat");
      if (more && chats < 30) queueNext();
    });
  };
  const vault = withAccountApiVault("acc-cont", async () => { order.push("vault"); });
  const bg = withAccountApi("acc-cont", async () => { order.push("bg"); });
  queueNext();
  const deadline = Date.now() + 12_000;
  while ((!(order.includes("vault") && order.includes("bg"))) && Date.now() < deadline) {
    await tick(50);
  }
  more = false;
  await Promise.all([vault, bg]);
  assert.ok(order.includes("vault"), `sin bóveda: ${order.join(",")}`);
  assert.ok(order.includes("bg"), `sin fondo: ${order.join(",")}`);
  assert.ok(order.indexOf("vault") < order.lastIndexOf("chat"), order.join(","));
  clearAccountChatPace();
});
