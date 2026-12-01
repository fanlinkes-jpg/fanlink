import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
  LOGIN_SUBMIT_COOLDOWN_MS,
  accountLoginSubmitGuard,
  createLoginSubmitGuard,
  loginInputLogLine,
  loginSubmitInputKind,
  resetAccountLoginSubmitGuards,
  shouldAutoRetryLogin,
} from "../live/login-submit-guard.ts";
import { armLoginDiagnostics } from "../sessions/login-diag.ts";
import { serveLoginView } from "../live/login-view.ts";
import type { Page } from "playwright";
import type { WebSocket } from "ws";

const CAPTCHA_WRONG = JSON.stringify({ error: { code: 102, message: "Captcha wrong" } });

test("tras un 400/102 no se reintenta users/login solo", () => {
  assert.equal(shouldAutoRetryLogin(400, CAPTCHA_WRONG), false);
  assert.equal(shouldAutoRetryLogin(200, "{}"), false);
  assert.equal(shouldAutoRetryLogin(401, "{}"), false);
  assert.equal(shouldAutoRetryLogin(403, "{}"), false);
});

test("tras un 400/102 el diagnóstico no reenvía users/login y deja los nombres de los campos", async () => {
  resetAccountLoginSubmitGuards();
  const lines: string[] = [];
  const context = new EventEmitter();
  armLoginDiagnostics(context as never, "acc-diag", (line) => lines.push(line));
  const body = JSON.stringify({ email: "jose@example.com", password: "hunter2", "e-recaptcha-response": "03AFcWeA".padEnd(80, "x") });
  context.emit("request", {
    url: () => "https://onlyfans.com/api2/v2/users/login",
    method: () => "POST",
    postData: () => body,
  });
  const guard = accountLoginSubmitGuard("acc-diag");
  assert.equal(guard.blocked(1_000), true);
  assert.equal(shouldAutoRetryLogin(400, CAPTCHA_WRONG), false);
  context.emit("response", {
    url: () => "https://onlyfans.com/api2/v2/users/login",
    status: () => 400,
    text: async () => CAPTCHA_WRONG,
  });
  await Promise.resolve();
  assert.equal(guard.blocked(1_000), false);
  const sends = lines.filter((line) => line.includes("envio=users/login"));
  assert.equal(sends.length, 1);
  assert.ok(sends[0]!.includes("campos=e-recaptcha-response,email,password"));
  assert.equal(sends[0]!.includes("hunter2"), false);
  assert.equal(sends[0]!.includes("jose@example.com"), false);
  assert.ok(lines.some((line) => line.includes("respuesta=users/login") && line.includes("status=400") && line.includes("rechazo=captcha")));
  assert.equal(lines.filter((line) => line.includes("envio=users/login")).length, 1);
});

test("mientras el POST vuela se bloquean clics y Enter; tras un 400 los clics vuelven a pasar", () => {
  const guard = createLoginSubmitGuard(1_500);
  assert.equal(guard.blocked(0), false);
  guard.noteRequest(0);
  assert.equal(guard.blocked(0), true);
  assert.equal(guard.blocked(10_000), true);
  guard.noteResponse(400, 200);
  assert.equal(guard.blocked(200), false);
  assert.equal(guard.blocked(201), false);
});

test("tras un 200 hay un enfriamiento corto y luego los clics pasan", () => {
  const guard = createLoginSubmitGuard(LOGIN_SUBMIT_COOLDOWN_MS);
  guard.noteRequest(0);
  guard.noteResponse(200, 1_000);
  assert.equal(guard.blocked(1_000), true);
  assert.equal(guard.blocked(1_000 + LOGIN_SUBMIT_COOLDOWN_MS - 1), true);
  assert.equal(guard.blocked(1_000 + LOGIN_SUBMIT_COOLDOWN_MS), false);
});

test("dos sockets de la misma cuenta comparten el bloqueo", () => {
  resetAccountLoginSubmitGuards();
  const one = accountLoginSubmitGuard("acc-shared");
  const two = accountLoginSubmitGuard("acc-shared");
  assert.equal(one, two);
  one.noteRequest(0);
  assert.equal(two.blocked(0), true);
  two.noteResponse(400, 10);
  assert.equal(one.blocked(10), false);
  assert.equal(accountLoginSubmitGuard("acc-otra").blocked(10), false);
});

test("el log de input solo anota ratón down/up y Enter/Tab/Escape, sin coordenadas ni caracteres", () => {
  const down = loginInputLogLine("acc-log", { type: "mouse", action: "down", button: "left", x: 720, y: 450 } as never);
  assert.equal(down, "[fanlink:login] cuenta=acc-log input=mouse action=down button=left");
  assert.equal(down!.includes("720"), false);
  assert.equal(loginInputLogLine("acc-log", { type: "mouse", action: "up", button: "right" }, true), "[fanlink:login] cuenta=acc-log input=mouse action=up button=right ignorado=si");
  assert.equal(loginInputLogLine("acc-log", { type: "key", key: "Enter", down: true }), "[fanlink:login] cuenta=acc-log input=key key=Enter down=si");
  assert.equal(loginInputLogLine("acc-log", { type: "key", key: "Tab", down: false }), "[fanlink:login] cuenta=acc-log input=key key=Tab down=no");
  assert.equal(loginInputLogLine("acc-log", { type: "key", key: "Escape", down: true }), "[fanlink:login] cuenta=acc-log input=key key=Escape down=si");
  assert.equal(loginInputLogLine("acc-log", { type: "key", key: "a", down: true }), null);
  assert.equal(loginInputLogLine("acc-log", { type: "text", text: "hunter2" } as never), null);
  assert.equal(loginInputLogLine("acc-log", { type: "mouse", action: "move" }), null);
  assert.equal(loginSubmitInputKind({ type: "mouse", action: "down" }), "mouse");
  assert.equal(loginSubmitInputKind({ type: "key", key: "Enter" }), "enter");
  assert.equal(loginSubmitInputKind({ type: "key", key: "Tab" }), null);
  assert.equal(loginSubmitInputKind({ type: "text" }), null);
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

function clickPayload() {
  return JSON.stringify({ type: "mouse", action: "down", x: 100, y: 80, canvasWidth: 1440, canvasHeight: 900, button: "left" });
}

function enterPayload(down = true) {
  return JSON.stringify({ type: "key", key: "Enter", code: "Enter", down });
}

test("la vista ignora clics y Enter de dos sockets mientras vuela el POST, y tras un 400 los clics vuelven a pasar", async () => {
  resetAccountLoginSubmitGuards();
  const accountId = "acc-vista";
  const guard = accountLoginSubmitGuard(accountId);
  const logs: string[] = [];
  const first = fakePage();
  const second = fakePage();
  const socketA = new FakeSocket();
  const socketB = new FakeSocket();
  let running = true;
  const waiters: Array<() => void> = [];
  const bump = async () => {
    await new Promise<void>((resolve) => waiters.push(resolve));
  };
  const serve = (socket: FakeSocket, page: Page) =>
    serveLoginView(socket as unknown as WebSocket, { userId: "u", accountId, creatorId: "c" }, {
      loginPage: () => (running ? page : null),
      loginRunning: () => running,
      wait: bump,
      now: () => 5_000,
      log: (line) => logs.push(line),
    });
  const runA = serve(socketA, first.page);
  const runB = serve(socketB, second.page);
  const flush = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    for (const release of waiters.splice(0)) release();
    await new Promise((resolve) => setImmediate(resolve));
  };
  await flush();
  guard.noteRequest(5_000);
  socketA.emit("message", Buffer.from(clickPayload()), false);
  socketB.emit("message", Buffer.from(enterPayload(true)), false);
  socketB.emit("message", Buffer.from(enterPayload(false)), false);
  await flush();
  const sentWhileBlocked = [...first.cdp.calls, ...second.cdp.calls].filter(([method]) => method.startsWith("Input."));
  assert.equal(sentWhileBlocked.length, 0);
  assert.ok(logs.some((line) => line.includes("input=mouse action=down") && line.includes("ignorado=si")));
  assert.ok(logs.some((line) => line.includes("input=key key=Enter") && line.includes("ignorado=si")));
  assert.equal(logs.some((line) => line.includes("100") || line.includes("hunter") || line.includes("canvasWidth")), false);
  guard.noteResponse(400, 5_000);
  assert.equal(guard.blocked(5_000), false);
  socketA.emit("message", Buffer.from(clickPayload()), false);
  await flush();
  assert.ok(first.cdp.calls.some(([method]) => method === "Input.dispatchMouseEvent"));
  assert.ok(logs.some((line) => line.includes("input=mouse action=down button=left") && !line.includes("ignorado=si")));
  running = false;
  await flush();
  await Promise.all([runA, runB]);
});
