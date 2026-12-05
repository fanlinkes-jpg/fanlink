import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { accountBackgroundHeld, clearAccountChatPace, holdAccountBackground, withAccountApi, withAccountApiUi, withAccountApiVault } from "../sync/api-list-pace.ts";
import { clearVaultPace, folderReadPromoted, shareFolderRead } from "../sync/vault-pace.ts";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

let keep: ReturnType<typeof setInterval> | undefined;
before(() => { keep = setInterval(() => undefined, 1000); });
after(() => { if (keep) clearInterval(keep); });

test("CDF-49: con la bóveda abierta no arranca el fondo, pero sí lo que espera una persona", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const vault = withAccountApiVault("acc", async () => { order.push("vault"); await gate; });
  const background = withAccountApi("acc", async () => { order.push("fondo"); });
  const human = withAccountApiUi("acc", async () => { order.push("persona"); });
  release();
  await vault;
  await human;
  await tick(20);
  assert.deepEqual(order, ["vault", "persona"]);
  assert.equal(accountBackgroundHeld("acc"), true);
  // Al acabar el freno, el fondo sigue.
  holdAccountBackground("acc", 0);
  clearAccountChatPace();
  await Promise.race([background, tick(50)]);
});

test("CDF-49: el freno caduca y el fondo arranca solo", async () => {
  clearAccountChatPace();
  holdAccountBackground("acc2", 30);
  const order: string[] = [];
  const background = withAccountApi("acc2", async () => { order.push("fondo"); });
  await tick(10);
  assert.deepEqual(order, []);
  await background;
  assert.deepEqual(order, ["fondo"]);
  clearAccountChatPace();
});

test("CDF-49: una apertura manual enganchada a la lectura de fondo la sube de prioridad", async () => {
  clearVaultPace();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = shareFolderRead("c1", "f1", async () => { await gate; return 1; });
  assert.equal(folderReadPromoted("c1", "f1"), false);
  const joined = shareFolderRead("c1", "f1", async () => 2, true);
  assert.equal(folderReadPromoted("c1", "f1"), true);
  release();
  assert.equal(await joined, 1);
  await first;
  assert.equal(folderReadPromoted("c1", "f1"), false);
});

test("CDF-49: una lectura de conversación de persona (ui, cuando el fan escribe) pasa con la bóveda abierta", async () => {
  clearAccountChatPace();
  const order: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const vault = withAccountApiVault("acc3", async () => { order.push("bóveda"); await gate; });
  const chat = withAccountApiUi("acc3", async () => { order.push("conversación"); });
  release();
  await vault;
  await chat;
  assert.deepEqual(order, ["bóveda", "conversación"]);
  clearAccountChatPace();
});

test("CDF-49: el freno de fondo tiene tope y no se renueva sin fin", () => {
  clearAccountChatPace();
  const t0 = 1_000_000;
  holdAccountBackground("acc4", 6_000, t0);
  for (let i = 1; i <= 2; i += 1) holdAccountBackground("acc4", 6_000, t0 + i * 5_000);
  assert.equal(accountBackgroundHeld("acc4", t0 + 14_000), true);
  assert.equal(accountBackgroundHeld("acc4", t0 + 16_000), false);
  clearAccountChatPace();
});
