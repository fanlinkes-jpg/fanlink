import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { WebSocket } from "ws";
import { accountLoginSubmitGuard, resetAccountLoginSubmitGuards } from "../live/login-submit-guard.ts";
import { serveLoginView } from "../live/login-view.ts";
import { armLoginDiagnostics } from "../sessions/login-diag.ts";

/**
 * Login embebido con Chromium real: serveLoginView y armLoginDiagnostics reales;
 * onlyfans.com simulado con context.route. Sin tráfico a OnlyFans.
 */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const HTML = `<html><body style="margin:0"><form id=f onsubmit="return false">
<input id=em style="position:absolute;left:10px;top:10px;width:300px;height:30px">
<input id=pw type=password style="position:absolute;left:10px;top:50px;width:300px;height:30px">
<button id=go type=button style="position:absolute;left:10px;top:100px;width:200px;height:60px">Login</button></form>
<script>
window.__posts=0; window.__keyups=0; window.__mouseups=0;
async function post(){window.__posts++; try{await fetch('/api2/v2/users/login',{method:'POST',body:JSON.stringify({a:1})})}catch(e){}}
document.getElementById('go').addEventListener('click',post);
document.getElementById('f').addEventListener('keydown',e=>{if(e.key==='Enter')post()});
document.addEventListener('keyup',e=>{if(e.key==='Enter')window.__keyups++});
document.addEventListener('mouseup',()=>{window.__mouseups++});
</script></body></html>`;

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  send() {}
  close() {
    this.readyState = 3;
    this.emit("close");
  }
}

type Mode = { kind: "status"; status: number; delay: number } | { kind: "abort" } | { kind: "hang" };

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser.close();
});

async function setup(accountId: string, mode: () => Mode) {
  resetAccountLoginSubmitGuards();
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const server = { posts: 0 };
  await context.route("https://onlyfans.com/**", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.url().includes("/api2/v2/users/login")) {
      server.posts += 1;
      const current = mode();
      if (current.kind === "abort") return route.abort("connectionfailed");
      if (current.kind === "hang") return;
      await sleep(current.delay);
      return route
        .fulfill({
          status: current.status,
          contentType: "application/json",
          body: current.status === 400 ? '{"error":{"code":102,"message":"Captcha wrong"}}' : '{"userId":1}',
        })
        .catch(() => undefined);
    }
    return route.fulfill({ status: 200, contentType: "text/html", body: HTML });
  });
  const logs: string[] = [];
  armLoginDiagnostics(context, accountId, (line) => logs.push(line));
  let page: Page = await context.newPage();
  await page.goto("https://onlyfans.com/");
  const open = async () => {
    const socket = new FakeSocket();
    void serveLoginView(socket as unknown as WebSocket, { userId: "u", accountId, creatorId: "c" }, {
      loginPage: () => page,
      loginRunning: () => true,
      log: (line) => logs.push(line),
      wait: (ms) => sleep(Math.min(ms, 5)),
    });
    await sleep(700);
    return socket;
  };
  const point = (x: number, y: number, action: "down" | "up") =>
    Buffer.from(JSON.stringify({ type: "mouse", action, x, y, canvasWidth: 1440, canvasHeight: 900, button: "left" }));
  const click = (socket: FakeSocket, x = 100, y = 130) => {
    socket.emit("message", point(x, y, "down"), false);
    socket.emit("message", point(x, y, "up"), false);
  };
  const enter = (socket: FakeSocket) => {
    for (const down of [true, false]) socket.emit("message", Buffer.from(JSON.stringify({ type: "key", key: "Enter", code: "Enter", down })), false);
  };
  const guard = accountLoginSubmitGuard(accountId);
  return {
    context,
    server,
    logs,
    guard,
    open,
    click,
    enter,
    getPage: () => page,
    replacePage: async () => {
      page = await context.newPage();
      await page.goto("https://onlyfans.com/");
    },
    posts: () => page.evaluate(() => (window as unknown as { __posts: number }).__posts),
    close: () => context.close(),
  };
}

test("Chromium real: POST que falla de red (route.abort) no deja el bloqueo y el clic siguiente pasa", async () => {
  let mode: Mode = { kind: "abort" };
  const t = await setup("acc-abort", () => mode);
  try {
    const socket = await t.open();
    t.click(socket);
    await sleep(900);
    assert.equal(t.server.posts, 1);
    assert.equal(t.guard.blocked(), false, "tras requestfailed no queda bloqueado");
    mode = { kind: "status", status: 200, delay: 10 };
    t.click(socket);
    await sleep(500);
    assert.equal(t.server.posts, 2, "el clic siguiente pasa");
    assert.equal(t.logs.filter((line) => line.includes("ignorado=si")).length, 0);
  } finally {
    await t.close();
  }
});

test("Chromium real: POST colgado y cierre de la pestaña liberan el bloqueo; el clic en la pestaña nueva pasa", async () => {
  let mode: Mode = { kind: "hang" };
  const t = await setup("acc-hang", () => mode);
  try {
    const socket = await t.open();
    t.click(socket);
    await sleep(900);
    assert.equal(t.server.posts, 1);
    assert.equal(t.guard.blocked(), true, "con el POST colgado sigue bloqueado hasta el tope o el cierre");
    await t.getPage().close();
    await sleep(300);
    assert.equal(t.guard.blocked(), false, "cerrar la pestaña libera el bloqueo");
    mode = { kind: "status", status: 200, delay: 10 };
    await t.replacePage();
    const next = await t.open();
    t.click(next);
    await sleep(500);
    assert.equal(t.server.posts, 2, "el clic siguiente pasa");
  } finally {
    await t.close();
  }
});

test("Chromium real: dos clics a 0 ms y Enter desde dos sockets a 0 ms producen un solo POST", async () => {
  const t = await setup("acc-doble", () => ({ kind: "status", status: 400, delay: 400 }));
  try {
    const one = await t.open();
    const two = await t.open();
    t.click(one);
    t.click(one);
    t.click(two);
    await sleep(1_000);
    assert.equal(t.server.posts, 1, "tres clics seguidos, un POST");
    await t.getPage().focus("#em");
    t.enter(one);
    t.enter(two);
    await sleep(1_000);
    assert.equal(t.server.posts, 2, "Enter desde dos sockets, un POST más");
  } finally {
    await t.close();
  }
});

test("Chromium real: flujo 400 > captcha > segundo clic sigue pasando, y mouse up y Enter up no se descartan", async () => {
  let mode: Mode = { kind: "status", status: 400, delay: 300 };
  const t = await setup("acc-captcha", () => mode);
  try {
    const socket = await t.open();
    t.click(socket);
    await sleep(100);
    t.click(socket);
    await sleep(200);
    assert.equal(t.server.posts, 1, "el clic con el POST en vuelo se ignora");
    await sleep(500);
    assert.equal(t.guard.blocked(), false, "tras el 400 no hay bloqueo");
    mode = { kind: "status", status: 200, delay: 10 };
    t.click(socket);
    await sleep(500);
    assert.equal(t.server.posts, 2);
    // Con un POST en vuelo (200 lento) los eventos de subida siguen llegando a la página.
    await sleep(1_800);
    mode = { kind: "status", status: 200, delay: 600 };
    const ups = () => t.getPage().evaluate(() => (window as unknown as { __mouseups: number; __keyups: number }).__mouseups);
    const before = await ups();
    socket.emit("message", Buffer.from(JSON.stringify({ type: "mouse", action: "down", x: 100, y: 130, canvasWidth: 1440, canvasHeight: 900, button: "left" })), false);
    await sleep(150);
    socket.emit("message", Buffer.from(JSON.stringify({ type: "mouse", action: "up", x: 100, y: 130, canvasWidth: 1440, canvasHeight: 900, button: "left" })), false);
    await sleep(200);
    assert.equal(t.guard.blocked(), true, "POST en vuelo");
    await t.getPage().focus("#em");
    t.enter(socket);
    await sleep(200);
    const keyups = await t.getPage().evaluate(() => (window as unknown as { __keyups: number }).__keyups);
    assert.equal(keyups, 1, "el Enter up llega a la página aunque el Enter down se descarte");
    assert.equal((await ups()) - before >= 1, true, "el mouse up llegó a la página");
    assert.equal(t.server.posts, 3, "el Enter down con el POST en vuelo no envía otro");
  } finally {
    await t.close();
  }
});

test("Chromium real: clics en dos campos con 100 ms de pausa no se pierden (el clic fuera de un botón no arma el bloqueo)", async () => {
  const t = await setup("acc-campos", () => ({ kind: "status", status: 200, delay: 10 }));
  try {
    const socket = await t.open();
    t.click(socket, 100, 25);
    await sleep(100);
    t.click(socket, 100, 65);
    await sleep(500);
    const active = await t.getPage().evaluate(() => document.activeElement?.id);
    assert.equal(active, "pw", "el segundo clic llegó al campo de la contraseña");
    assert.equal(t.server.posts, 0);
    assert.equal(t.logs.filter((line) => line.includes("ignorado=si")).length, 0);
  } finally {
    await t.close();
  }
});
