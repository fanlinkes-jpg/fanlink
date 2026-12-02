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

/** Espera hasta que se cumpla la condición (robusto frente a carga) y devuelve el último valor. */
async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, timeoutMs = 4_000): Promise<T> {
  const started = Date.now();
  let value = await read();
  while (!ok(value) && Date.now() - started < timeoutMs) {
    await sleep(25);
    value = await read();
  }
  return value;
}

const HTML = `<html><body style="margin:0"><form id=f onsubmit="return false">
<input id=em style="position:absolute;left:10px;top:10px;width:300px;height:30px">
<input id=pw type=password style="position:absolute;left:10px;top:50px;width:300px;height:30px">
<button id=go type=button style="position:absolute;left:10px;top:100px;width:200px;height:60px">Login</button></form>
<script>
window.__posts=0; window.__attempts=0; window.__keyups=0; window.__mouseups=0;
async function post(){
  window.__attempts++;
  if (window.__noPost) return;
  window.__posts++;
  if (window.__captchaUrl) fetch(window.__captchaUrl,{method:'POST',body:'t'}).catch(()=>{});
  const wait=Number(window.__prePostDelay||0);
  if (wait) await new Promise(r=>setTimeout(r,wait));
  try{await fetch('/api2/v2/users/login',{method:'POST',body:JSON.stringify({a:1})})}catch(e){}
}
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

const IFRAME_HTML = `<html><body style="margin:0;height:100%">
<script>window.__ifrClicks=0;document.addEventListener('mousedown',()=>{window.__ifrClicks++});</script>
</body></html>`;

const HTML_WIDGETS = HTML.replace(
  "</form>",
  `</form>
<label id=lbl style="position:absolute;left:10px;top:180px;width:220px;height:30px">Recordarme <input id=rm type=checkbox></label>
<iframe id=cap src="https://www.google.com/recaptcha/api2/anchor" style="position:absolute;left:10px;top:220px;width:300px;height:80px"></iframe>`,
);

type SetupOpts = {
  pendingMs?: number;
  maxRequestMs?: number;
  warnAfterMs?: number;
  html?: string;
  hangCaptcha?: boolean;
};

async function setup(accountId: string, mode: () => Mode, opts: SetupOpts = {}) {
  resetAccountLoginSubmitGuards();
  const logs: string[] = [];
  accountLoginSubmitGuard(accountId, {
    pendingMs: opts.pendingMs,
    maxRequestMs: opts.maxRequestMs,
    warnAfterMs: opts.warnAfterMs,
    log: (line) => logs.push(line),
  });
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const server = { posts: 0 };
  await context.route("https://www.google.com/recaptcha/**", async (route) => {
    if (opts.hangCaptcha && route.request().url().includes("/api2/reload")) return;
    return route.fulfill({ status: 200, contentType: "text/html", body: IFRAME_HTML });
  });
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
    return route.fulfill({ status: 200, contentType: "text/html", body: opts.html ?? HTML });
  });
  let page: Page;
  armLoginDiagnostics(context, accountId, (line) => logs.push(line), () => page);
  page = await context.newPage();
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
    attempts: () => page.evaluate(() => (window as unknown as { __attempts: number }).__attempts),
    active: () => page.evaluate(() => document.activeElement?.id ?? ""),
    iframeClicks: async () => {
      const frame = page.frames().find((item) => item.url().includes("recaptcha"));
      return frame ? frame.evaluate(() => (window as unknown as { __ifrClicks: number }).__ifrClicks) : -1;
    },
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
    // Se espera a que el primer clic haya enfocado el correo (bajo carga puede tardar) y luego 100 ms.
    assert.equal(await until(t.active, (id) => id === "em"), "em", "el primer clic llegó al campo del correo");
    await sleep(100);
    t.click(socket, 100, 65);
    assert.equal(await until(t.active, (id) => id === "pw"), "pw", "el segundo clic llegó al campo de la contraseña");
    assert.equal(t.server.posts, 0);
    assert.equal(t.logs.filter((line) => line.includes("ignorado=si")).length, 0);
  } finally {
    await t.close();
  }
});

test("Chromium real: POST retrasado 1,2 s y clic a 0,7 s producen un solo POST (ventana de 3 s)", async () => {
  const t = await setup("acc-retraso", () => ({ kind: "status", status: 200, delay: 10 }));
  try {
    await t.getPage().evaluate(() => {
      (window as unknown as { __prePostDelay: number }).__prePostDelay = 1_200;
    });
    const socket = await t.open();
    t.click(socket);
    await sleep(700);
    t.click(socket);
    await sleep(1_800);
    assert.equal(t.server.posts, 1, "el segundo clic a 700 ms se ignora mientras el POST aún no ha salido");
  } finally {
    await t.close();
  }
});

test("Chromium real: captcha en vuelo mantiene el bloqueo con ventana inyectada de 200 ms", async () => {
  const t = await setup("acc-captcha-vuelo", () => ({ kind: "status", status: 200, delay: 10 }), {
    pendingMs: 200,
    hangCaptcha: true,
  });
  try {
    await t.getPage().evaluate(() => {
      const w = window as unknown as { __prePostDelay: number; __captchaUrl: string };
      w.__prePostDelay = 800;
      w.__captchaUrl = "https://www.google.com/recaptcha/api2/reload";
    });
    const socket = await t.open();
    t.click(socket);
    await sleep(400);
    assert.equal(t.guard.blocked(), true, "pasada la ventana, el captcha colgado sigue bloqueando");
    t.click(socket);
    await sleep(800);
    assert.equal(t.server.posts, 1);
  } finally {
    await t.close();
  }
});

test("Chromium real: tope inyectado avisa y no suelta el POST vivo; el clic no dispara otro", async () => {
  const t = await setup("acc-tope", () => ({ kind: "hang" }), {
    pendingMs: 50,
    warnAfterMs: 200,
    maxRequestMs: 1_200,
  });
  try {
    const socket = await t.open();
    t.click(socket);
    const started = Date.now();
    while (t.server.posts < 1 && Date.now() - started < 2_000) await sleep(20);
    assert.equal(t.server.posts, 1);
    assert.equal(t.guard.blocked(), true);
    const afterPost = Date.now();
    const hasWarn = () => t.logs.some((line) => line.includes("aviso=sigue-en-vuelo>30s"));
    // Sin llamar a blocked(): el aviso sale por su temporizador propio.
    while (!hasWarn() && Date.now() - afterPost < 1_000) await sleep(20);
    assert.equal(hasWarn(), true, "el aviso sale sin que nadie llame a blocked()");
    assert.equal(t.guard.blocked(), true, "el aviso no suelta el POST en vuelo");
    t.click(socket);
    await sleep(200);
    assert.equal(t.server.posts, 1, "el aviso no suelta el POST en vuelo");
    await sleep(1_200);
    assert.equal(t.guard.blocked(), false, "el tope inyectado de 1,2 s sí lo suelta");
  } finally {
    await t.close();
  }
});

test("Chromium real: cerrar otra pestaña no suelta el POST colgado", async () => {
  const t = await setup("acc-otra-tab", () => ({ kind: "hang" }));
  try {
    const socket = await t.open();
    t.click(socket);
    await sleep(500);
    assert.equal(t.server.posts, 1);
    assert.equal(t.guard.blocked(), true);
    const extra = await t.context.newPage();
    await extra.goto("https://onlyfans.com/about");
    await extra.close();
    await sleep(300);
    assert.equal(t.guard.blocked(), true, "cerrar otra pestaña no resetea el bloqueo");
    t.click(socket);
    await sleep(300);
    assert.equal(t.server.posts, 1);
  } finally {
    await t.close();
  }
});

test("Chromium real: clic en etiqueta o en el iframe del captcha no come el clic siguiente; tras un 400 el iframe recibe el clic", async () => {
  let mode: Mode = { kind: "status", status: 400, delay: 50 };
  const t = await setup("acc-iframe", () => mode, { html: HTML_WIDGETS });
  try {
    const socket = await t.open();
    t.click(socket, 100, 195);
    await sleep(300);
    t.click(socket, 100, 25);
    await sleep(400);
    const active = await t.getPage().evaluate(() => document.activeElement?.id);
    assert.equal(active, "em", "el clic en la etiqueta no impide enfocar el correo");
    assert.equal(t.logs.filter((line) => line.includes("ignorado=si")).length, 0);

    t.click(socket, 100, 130);
    await sleep(400);
    assert.equal(t.server.posts, 1);
    const frame = t.getPage().frames().find((item) => item.url().includes("recaptcha"));
    assert.equal(Boolean(frame), true, "el iframe del captcha está cargado");
    const before = await frame!.evaluate(() => (window as unknown as { __ifrClicks: number }).__ifrClicks);
    t.click(socket, 80, 250);
    await sleep(400);
    const after = await frame!.evaluate(() => (window as unknown as { __ifrClicks: number }).__ifrClicks);
    assert.equal(after - before >= 1, true, "tras el 400, el clic llega al iframe del captcha");
  } finally {
    await t.close();
  }
});

const setFlags = (t: { getPage: () => Page }, flags: Record<string, unknown>) =>
  t.getPage().evaluate((values) => Object.assign(window, values), flags);

test("Chromium real: Login sin POST no impide clics en los campos (0,7, 1,5 y 3,3 s) ni en el iframe; solo el botón espera", async () => {
  const t = await setup("acc-ventana-campos", () => ({ kind: "status", status: 200, delay: 10 }), { html: HTML_WIDGETS });
  try {
    await setFlags(t, { __noPost: true });
    const socket = await t.open();
    const frameReady = await until(() => t.iframeClicks(), (n) => n >= 0);
    assert.equal(frameReady >= 0, true, "el iframe del captcha está cargado");
    const t0 = Date.now();
    t.click(socket); // Login sin POST: arma la ventana de 3 s
    assert.equal(await until(t.attempts, (n) => n === 1), 1);

    await sleep(Math.max(0, 700 - (Date.now() - t0)));
    t.click(socket, 100, 25);
    assert.equal(await until(t.active, (id) => id === "em"), "em", "a 0,7 s el clic en el correo pasa");

    await sleep(Math.max(0, 1_500 - (Date.now() - t0)));
    t.click(socket, 100, 65);
    assert.equal(await until(t.active, (id) => id === "pw"), "pw", "a 1,5 s el clic en la contraseña pasa");

    const ifr = await t.iframeClicks();
    t.click(socket, 80, 250);
    assert.equal(await until(() => t.iframeClicks(), (n) => n > ifr), ifr + 1, "dentro de la ventana el clic llega al iframe del captcha");

    t.click(socket); // otro Login dentro de la ventana: se ignora
    await sleep(250);
    assert.equal(await t.attempts(), 1, "el segundo Login dentro de la ventana se ignora");
    assert.equal(t.logs.filter((line) => line.includes("input=mouse action=down") && line.includes("ignorado=si")).length, 1);

    await sleep(Math.max(0, 3_300 - (Date.now() - t0)));
    t.click(socket, 100, 25);
    assert.equal(await until(t.active, (id) => id === "em"), "em", "a 3,3 s el clic en el correo pasa");
    t.click(socket);
    assert.equal(await until(t.attempts, (n) => n === 2), 2, "pasada la ventana, Login pasa otra vez");
  } finally {
    await t.close();
  }
});

test("Chromium real: Login pulsado cada 2 s sin POST: un clic ignorado no alarga la ventana (pasan el 1.º y el 3.º)", async () => {
  const t = await setup("acc-cada-2s", () => ({ kind: "status", status: 200, delay: 10 }));
  try {
    await setFlags(t, { __noPost: true });
    const socket = await t.open();
    const t0 = Date.now();
    for (let i = 0; i < 4; i += 1) {
      await sleep(Math.max(0, i * 2_000 - (Date.now() - t0)));
      t.click(socket);
    }
    await sleep(300);
    const ignored = t.logs.filter((line) => line.includes("input=mouse action=down") && line.includes("ignorado=si")).length;
    assert.equal(await t.attempts(), 2, "clics a 0, 2, 4 y 6 s: pasan el de 0 s y el de 4 s");
    assert.equal(ignored, 2);
  } finally {
    await t.close();
  }
});

test("Chromium real: captcha tardío con la ventana caducada no bloquea ningún clic", async () => {
  const t = await setup("acc-captcha-tardio", () => ({ kind: "status", status: 200, delay: 10 }), {
    pendingMs: 300,
    hangCaptcha: true,
  });
  try {
    await setFlags(t, { __noPost: true });
    const socket = await t.open();
    t.click(socket); // Login sin POST
    assert.equal(await until(t.attempts, (n) => n === 1), 1);
    await sleep(700); // la ventana de 300 ms ya caducó
    await t.getPage().evaluate(() => {
      void fetch("https://www.google.com/recaptcha/api2/reload", { method: "POST", body: "t" }).catch(() => undefined);
    });
    await sleep(300);
    assert.equal(t.guard.blocked(), false, "un captcha que empieza con la ventana caducada no bloquea");
    await setFlags(t, { __noPost: false });
    t.click(socket);
    assert.equal(await until(t.posts, (n) => n === 1), 1, "Login pasa pese al captcha colgado");
  } finally {
    await t.close();
  }
});

test("Chromium real: captcha colgado dentro de la ventana bloquea solo Login/Enter hasta el tope; campos e iframe pasan", async () => {
  const t = await setup("acc-captcha-colgado", () => ({ kind: "status", status: 200, delay: 10 }), {
    pendingMs: 200,
    maxRequestMs: 1_800,
    hangCaptcha: true,
    html: HTML_WIDGETS,
  });
  try {
    await setFlags(t, { __prePostDelay: 60_000, __captchaUrl: "https://www.google.com/recaptcha/api2/reload" });
    const socket = await t.open();
    await until(() => t.iframeClicks(), (n) => n >= 0);
    t.click(socket);
    assert.equal(await until(t.posts, (n) => n === 1), 1);
    await sleep(500); // ventana de 200 ms caducada, captcha colgado en vuelo
    assert.equal(t.guard.blocked(), true, "el captcha colgado iniciado en la ventana mantiene el bloqueo");

    t.click(socket, 100, 25);
    assert.equal(await until(t.active, (id) => id === "em"), "em", "el campo recibe el clic");
    const ifr = await t.iframeClicks();
    t.click(socket, 80, 250);
    assert.equal(await until(() => t.iframeClicks(), (n) => n > ifr), ifr + 1, "el iframe recibe el clic");

    t.click(socket);
    await sleep(250);
    assert.equal(await t.posts(), 1, "Login se ignora mientras el captcha cuelga");
    t.enter(socket);
    await sleep(250);
    assert.equal(await t.posts(), 1, "Enter también");

    await until(() => t.guard.blocked(), (b) => !b, 3_000);
    assert.equal(t.guard.blocked(), false, "el tope de 1,8 s suelta el captcha colgado");
    t.click(socket);
    assert.equal(await until(t.posts, (n) => n === 2), 2, "tras el tope Login pasa otra vez");
  } finally {
    await t.close();
  }
});
