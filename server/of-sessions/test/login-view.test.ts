import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Page } from "playwright";
import type { WebSocket } from "ws";
import { issueLoginTicket, loginInputCommand, loginInputCommands, loginKeyGapMs, serveLoginView, takeLoginTicket } from "../live/login-view.ts";
import { loginUpgradeAllowed } from "../live/attach.ts";

function keyParams(command: { params: Record<string, unknown> } | { params: object } | undefined): Record<string, unknown> {
  return (command?.params ?? {}) as Record<string, unknown>;
}

test("login embebido: el pase es de un solo uso y caduca", () => {
  const id = issueLoginTicket({ userId: "u", accountId: "a", creatorId: "c" }, 1_000);
  assert.deepEqual(takeLoginTicket(id, 2_000), { userId: "u", accountId: "a", creatorId: "c" });
  assert.equal(takeLoginTicket(id, 2_000), null);
  const old = issueLoginTicket({ userId: "u", accountId: "a", creatorId: "c" }, 1_000);
  assert.equal(takeLoginTicket(old, 1_000 + 31_000), null);
});

test("login embebido: socket solo desde la misma app y sin pase en la URL", () => {
  assert.equal(loginUpgradeAllowed("/api/login-view", "https://app.fanlinkcrm.com", "app.fanlinkcrm.com"), true);
  assert.equal(loginUpgradeAllowed("/api/login-view", "https://otro.example", "app.fanlinkcrm.com"), false);
  assert.equal(loginUpgradeAllowed("/api/login-view?ticket=x", "https://app.fanlinkcrm.com", "app.fanlinkcrm.com"), false);
  assert.equal(loginUpgradeAllowed("/api/otra", "https://app.fanlinkcrm.com", "app.fanlinkcrm.com"), false);
});

test("login embebido: teclado sí, cambiar el tamaño de la página no", () => {
  const viewport = { width: 1440, height: 900 };
  assert.equal(loginInputCommand({ type: "resize", width: 800, height: 600 }, viewport), null);
  const typed = loginInputCommand({ type: "text", text: "hola" }, viewport);
  assert.equal(typed?.method, "Input.dispatchKeyEvent");
  assert.equal((typed?.params as Record<string, unknown>).type, "keyDown");
  assert.equal((typed?.params as Record<string, unknown>).text, "h");
  const click = loginInputCommand({ type: "mouse", action: "down", x: 720, y: 450, canvasWidth: 1440, canvasHeight: 900, button: "left" }, viewport);
  assert.equal(click?.method, "Input.dispatchMouseEvent");
});

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent: Array<string | Buffer> = [];
  send(data: string | Buffer) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.emit("close");
  }
}

function fakePage() {
  const cdp = new EventEmitter() as EventEmitter & { calls: Array<[string, unknown]>; send: (m: string, p?: unknown) => Promise<unknown>; detach: () => Promise<void> };
  cdp.calls = [];
  cdp.send = async (method, params) => {
    cdp.calls.push([method, params]);
    return {};
  };
  cdp.detach = async () => undefined;
  const page = {
    viewportSize: () => ({ width: 1440, height: 900 }),
    isClosed: () => false,
    context: () => ({ newCDPSession: async () => cdp }),
  };
  return { page: page as unknown as Page, cdp };
}

test("login embebido: emite frames, lleva el ratón y se cierra sola al terminar el login", async () => {
  const socket = new FakeSocket();
  const { page, cdp } = fakePage();
  let running = true;
  let ticks = 0;
  const served = serveLoginView(socket as unknown as WebSocket, { userId: "u", accountId: "a", creatorId: "c" }, {
    loginPage: () => (running ? page : null),
    loginRunning: () => running,
    wait: async () => {
      ticks += 1;
      if (ticks === 1) {
        cdp.emit("Page.screencastFrame", { data: Buffer.from("jpeg").toString("base64"), sessionId: 7 });
        socket.emit("message", Buffer.from(JSON.stringify({ type: "mouse", action: "down", x: 10, y: 10, canvasWidth: 1440, canvasHeight: 900, button: "left" })), false);
        // El panel puede cambiar de tamaño: el login y el captcha siguen en 1440x900.
        socket.emit("message", Buffer.from(JSON.stringify({ type: "resize", width: 775, height: 885 })), false);
      }
      if (ticks === 2) running = false;
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  await served;
  const methods = cdp.calls.map(([method]) => method);
  assert.ok(methods.includes("Page.startScreencast"));
  assert.ok(methods.includes("Page.screencastFrameAck"));
  assert.ok(methods.includes("Input.dispatchMouseEvent"));
  assert.ok(methods.includes("Page.stopScreencast"));
  assert.ok(!methods.includes("Emulation.setDeviceMetricsOverride"), "el login no cambia el viewport");
  const cast = cdp.calls.find(([method]) => method === "Page.startScreencast")?.[1] as { maxWidth: number; maxHeight: number };
  assert.deepEqual([cast.maxWidth, cast.maxHeight], [1440, 900]);
  assert.ok(socket.sent.some((item) => Buffer.isBuffer(item)));
  assert.ok(socket.sent.some((item) => typeof item === "string" && item.includes('"done"')));
  assert.equal(socket.readyState, 3);
});

test("login embebido: si no llega la pestaña de login, avisa y cierra", async () => {
  const socket = new FakeSocket();
  let clock = 0;
  await serveLoginView(socket as unknown as WebSocket, { userId: "u", accountId: "a", creatorId: "c" }, {
    loginPage: () => null,
    loginRunning: () => false,
    now: () => clock,
    wait: async () => {
      clock += 1_000;
    },
  });
  assert.ok(socket.sent.some((item) => typeof item === "string" && item.includes('"bye"')));
  assert.equal(socket.readyState, 3);
});

test("login embebido: si el login acaba sin sesión guardada, avisa con ok=false", async () => {
  const socket = new FakeSocket();
  const { page } = fakePage();
  let running = true;
  await serveLoginView(socket as unknown as WebSocket, { userId: "u", accountId: "a", creatorId: "c" }, {
    loginPage: () => (running ? page : null),
    loginRunning: () => running,
    loginStored: async () => false,
    wait: async () => {
      running = false;
    },
  });
  assert.ok(socket.sent.some((item) => typeof item === "string" && item.includes('"ok":false')));
});

test("login embebido: Ctrl+A llega como atajo con modificador y el texto sin modificadores", () => {
  const viewport = { width: 1440, height: 900 };
  const selectAll = loginInputCommand({ type: "key", key: "a", code: "KeyA", down: true, modifiers: 2 }, viewport);
  assert.equal(selectAll?.method, "Input.dispatchKeyEvent");
  assert.deepEqual(
    selectAll && "params" in selectAll ? { type: selectAll.params.type, modifiers: (selectAll.params as Record<string, unknown>).modifiers, vk: (selectAll.params as Record<string, unknown>).windowsVirtualKeyCode } : null,
    { type: "rawKeyDown", modifiers: 2, vk: 65 },
  );
  // «@» es Mayús+2: Shift↓ (modifiers 8), Digit2 con text «@», Digit2↑, Shift↑.
  const at = loginInputCommands({ type: "text", text: "@" }, viewport, () => 0)!;
  assert.deepEqual(
    at.map((command) => {
      const params = keyParams(command);
      return [params.type, params.key, params.code, params.windowsVirtualKeyCode, params.modifiers ?? 0, params.text ?? null];
    }),
    [
      ["rawKeyDown", "Shift", "ShiftLeft", 16, 8, null],
      ["keyDown", "@", "Digit2", 50, 8, "@"],
      ["keyUp", "@", "Digit2", 50, 8, null],
      ["keyUp", "Shift", "ShiftLeft", 16, 0, null],
    ],
  );
});

test("login embebido: ASCII va en keyDown+keyUp con text y pausas; lo no ASCII en insertText; Enter lleva \\r", () => {
  const viewport = { width: 1920, height: 1080 };
  const randoms = [0, 0.5, 1, 0.2, 0.8, 0.1, 0.9, 0];
  let i = 0;
  const random = () => randoms[i++ % randoms.length]!;
  const hello = loginInputCommands({ type: "text", text: "abñ" }, viewport, random);
  assert.ok(hello);
  assert.equal(hello.length, 5);
  assert.equal(hello[0]!.method, "Input.dispatchKeyEvent");
  const first = keyParams(hello[0]);
  assert.deepEqual(
    { type: first.type, key: first.key, text: first.text, unmodifiedText: first.unmodifiedText },
    { type: "keyDown", key: "a", text: "a", unmodifiedText: "a" },
  );
  assert.equal(hello[0]!.delayBeforeMs, undefined);
  assert.equal(keyParams(hello[1]).type, "keyUp");
  assert.equal("text" in keyParams(hello[1]), false);
  assert.ok((hello[1]!.delayBeforeMs ?? 0) >= 25 && (hello[1]!.delayBeforeMs ?? 0) <= 80);
  assert.equal(keyParams(hello[2]).type, "keyDown");
  assert.equal(keyParams(hello[2]).text, "b");
  assert.equal(hello[4]!.method, "Input.insertText");
  assert.deepEqual(hello[4]!.params, { text: "ñ" });
  const enterDown = loginInputCommands({ type: "key", key: "Enter", code: "Enter", down: true }, viewport)!;
  const enter = keyParams(enterDown[0]);
  assert.equal(enter.type, "keyDown");
  assert.equal(enter.text, "\r");
  assert.equal(enter.unmodifiedText, "\r");
  assert.equal(enter.windowsVirtualKeyCode, 13);
  const enterUp = loginInputCommands({ type: "key", key: "Enter", code: "Enter", down: false }, viewport)!;
  assert.equal(keyParams(enterUp[0]).type, "keyUp");
  assert.equal("text" in keyParams(enterUp[0]), false);
  const gap = loginKeyGapMs(() => 0);
  assert.equal(gap, 25);
  assert.equal(loginKeyGapMs(() => 0.999), 80);
});
