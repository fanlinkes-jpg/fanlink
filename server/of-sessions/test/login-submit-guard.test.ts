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
} from "../live/login-submit-guard.ts";
import { armLoginDiagnostics } from "../sessions/login-diag.ts";
import { serveLoginView } from "../live/login-view.ts";
import type { Page } from "playwright";
import type { WebSocket } from "ws";

const CAPTCHA_WRONG = JSON.stringify({ error: { code: 102, message: "Captcha wrong" } });

test("tras un 400/102 el diagnóstico no reenvía users/login y deja los nombres de los campos", async () => {
  resetAccountLoginSubmitGuards();
  const lines: string[] = [];
  const context = new EventEmitter();
  armLoginDiagnostics(context as never, "acc-diag", (line) => lines.push(line));
  const body = JSON.stringify({ email: "jose@example.com", password: "hunter2", "e-recaptcha-response": "03AFcWeA".padEnd(80, "x") });
  const request = {
    url: () => "https://onlyfans.com/api2/v2/users/login",
    method: () => "POST",
    postData: () => body,
  };
  context.emit("request", request);
  const guard = accountLoginSubmitGuard("acc-diag");
  assert.equal(guard.blocked(), true);
  context.emit("response", {
    url: () => "https://onlyfans.com/api2/v2/users/login",
    status: () => 400,
    text: async () => CAPTCHA_WRONG,
    request: () => request,
  });
  await Promise.resolve();
  assert.equal(guard.blocked(), false);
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
  const post = {};
  guard.noteRequest(post, 0);
  assert.equal(guard.blocked(0), true);
  assert.equal(guard.blocked(10_000), true);
  guard.noteResponse(post, 400, 200);
  assert.equal(guard.blocked(200), false);
  assert.equal(guard.blocked(201), false);
});

test("tras un 200 hay un enfriamiento corto y luego los clics pasan", () => {
  const guard = createLoginSubmitGuard(LOGIN_SUBMIT_COOLDOWN_MS);
  const post = {};
  guard.noteRequest(post, 0);
  guard.noteResponse(post, 200, 1_000);
  assert.equal(guard.blocked(1_000), true);
  assert.equal(guard.blocked(1_000 + LOGIN_SUBMIT_COOLDOWN_MS - 1), true);
  assert.equal(guard.blocked(1_000 + LOGIN_SUBMIT_COOLDOWN_MS), false);
});

test("dos sockets de la misma cuenta comparten el bloqueo", () => {
  resetAccountLoginSubmitGuards();
  const one = accountLoginSubmitGuard("acc-shared");
  const two = accountLoginSubmitGuard("acc-shared");
  assert.equal(one, two);
  const post = {};
  one.noteRequest(post, 0);
  assert.equal(two.blocked(0), true);
  two.noteResponse(post, 400, 10);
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
  assert.equal(loginSubmitInputKind({ type: "mouse", action: "up" }), null);
  assert.equal(loginSubmitInputKind({ type: "key", key: "Enter", down: true }), "enter");
  assert.equal(loginSubmitInputKind({ type: "key", key: "Enter", down: false }), null);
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
  const post = {};
  guard.noteRequest(post, 5_000);
  socketA.emit("message", Buffer.from(clickPayload()), false);
  socketB.emit("message", Buffer.from(enterPayload(true)), false);
  socketB.emit("message", Buffer.from(enterPayload(false)), false);
  await flush();
  // Solo se descartan los de bajada: el Enter up sí llega a la página.
  const sentWhileBlocked = [...first.cdp.calls, ...second.cdp.calls].filter(([method]) => method.startsWith("Input."));
  assert.equal(sentWhileBlocked.length, 1);
  assert.equal((sentWhileBlocked[0]![1] as { type: string }).type, "keyUp");
  assert.ok(logs.some((line) => line.includes("input=mouse action=down") && line.includes("ignorado=si")));
  assert.ok(logs.some((line) => line.includes("input=key key=Enter down=si") && line.includes("ignorado=si")));
  assert.ok(logs.some((line) => line.includes("input=key key=Enter down=no") && !line.includes("ignorado=si")));
  assert.equal(logs.some((line) => line.includes("100") || line.includes("hunter") || line.includes("canvasWidth")), false);
  guard.noteResponse(post, 400, 5_000);
  assert.equal(guard.blocked(5_000), false);
  socketA.emit("message", Buffer.from(clickPayload()), false);
  await flush();
  assert.ok(first.cdp.calls.some(([method]) => method === "Input.dispatchMouseEvent"));
  assert.equal(guard.blocked(5_000), true, "el clic aceptado arma el bloqueo antes de ver la petición");
  assert.ok(logs.some((line) => line.includes("input=mouse action=down button=left") && !line.includes("ignorado=si")));
  running = false;
  await flush();
  await Promise.all([runA, runB]);
});

test("un POST que falla, termina sin respuesta o se cuelga no deja el bloqueo puesto", () => {
  const guard = createLoginSubmitGuard(1_500, 500, 30_000);
  const failed = {};
  guard.noteRequest(failed, 0);
  assert.equal(guard.blocked(1), true);
  guard.noteSettled(failed);
  assert.equal(guard.blocked(2), false, "requestfailed libera sin enfriamiento");

  const hung = {};
  const stale: string[] = [];
  const long = createLoginSubmitGuard(1_500, 3_000, 90_000, {
    warnAfterMs: 30_000,
    log: (line) => stale.push(line),
  });
  long.noteRequest(hung, 100);
  assert.equal(long.blocked(29_999), true);
  assert.equal(long.blocked(30_100), true, "a los 30 s el POST sigue bloqueando");
  assert.equal(stale.some((line) => line.includes("aviso=sigue-en-vuelo>30s")), true);
  assert.equal(stale[0]!.includes("envio=users/login"), true);
  assert.equal(long.blocked(90_100), false, "tope duro de 90 s");

  const afterCap = {};
  long.noteRequest(afterCap, 200_000);
  assert.equal(long.blocked(200_001), true);
  long.reset();
  assert.equal(long.blocked(200_002), false, "reset al empezar el login o cerrar la pestaña");
});

test("con topes inyectados un POST vivo no se suelta al avisar y el log sale una vez", () => {
  const lines: string[] = [];
  const guard = createLoginSubmitGuard(1_500, 200, 400, {
    warnAfterMs: 80,
    accountId: "acc-tope",
    log: (line) => lines.push(line),
  });
  const post = {};
  guard.noteRequest(post, 0);
  assert.equal(guard.blocked(79), true);
  assert.equal(lines.length, 0);
  assert.equal(guard.blocked(80), true);
  assert.deepEqual(lines, ["[fanlink:login] cuenta=acc-tope envio=users/login aviso=sigue-en-vuelo>30s"]);
  assert.equal(guard.blocked(200), true, "el aviso no suelta el POST");
  assert.equal(guard.blocked(399), true);
  assert.equal(guard.blocked(400), false, "tope inyectado de 400 ms");
  assert.equal(lines.length, 1, "el aviso no se repite");
});

test("la ventana armada por defecto dura 3 s y un captcha en vuelo la alarga", () => {
  const guard = createLoginSubmitGuard();
  guard.arm(0);
  assert.equal(guard.blocked(700), true, "a 700 ms sigue armado (el captcha invisible puede tardar más de 500 ms)");
  assert.equal(guard.blocked(2_999), true);
  assert.equal(guard.blocked(3_000), false);

  const captcha = {};
  guard.arm(10_000);
  guard.noteCaptchaRequest(captcha, 10_100);
  assert.equal(guard.blocked(13_000), true, "pasada la ventana, el captcha en vuelo mantiene el bloqueo");
  guard.noteCaptchaSettled(captcha);
  assert.equal(guard.blocked(13_001), false);

  const other = {};
  const token = guard.arm(20_000);
  guard.noteCaptchaRequest(other, 20_100);
  guard.disarm(token);
  assert.equal(guard.blocked(20_200), false, "soltar el armado no deja el captcha bloqueando");
});

test("un captcha que empieza con la ventana caducada no bloquea; uno colgado dentro de la ventana cae con el tope", () => {
  const guard = createLoginSubmitGuard(1_500, 3_000, 90_000);
  guard.arm(0);
  const late = {};
  guard.noteCaptchaRequest(late, 3_500);
  assert.equal(guard.blocked(3_501), false, "captcha tardío (recarga o petición colgada) sin POST: no bloquea");
  assert.equal(guard.blocked(60_000), false);

  const inside = {};
  guard.arm(100_000);
  guard.noteCaptchaRequest(inside, 100_500);
  assert.equal(guard.blocked(103_500), true, "captcha iniciado dentro de la ventana sigue bloqueando el botón");
  assert.equal(guard.blocked(190_499), true);
  assert.equal(guard.blocked(190_500), false, "cae con el tope de 90 s");
});

test("el aviso de POST vivo sale con su propio temporizador, sin llamar a blocked(), y no sale si el POST termina antes", async () => {
  const lines: string[] = [];
  const guard = createLoginSubmitGuard(1_500, 3_000, 90_000, { warnAfterMs: 60, accountId: "acc-timer", log: (line) => lines.push(line) });
  const slow = {};
  const quick = {};
  guard.noteRequest(slow);
  guard.noteRequest(quick);
  guard.noteSettled(quick);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(lines, ["[fanlink:login] cuenta=acc-timer envio=users/login aviso=sigue-en-vuelo>30s"]);
  guard.blocked();
  assert.equal(lines.length, 1, "no se repite");

  const gone: string[] = [];
  const other = createLoginSubmitGuard(1_500, 3_000, 90_000, { warnAfterMs: 40, log: (line) => gone.push(line) });
  other.noteRequest({});
  other.reset();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(gone, [], "reset cancela el temporizador");
});

test("una respuesta de otra petición no libera un POST en vuelo", () => {
  const guard = createLoginSubmitGuard(1_500);
  const one = {};
  const two = {};
  guard.noteRequest(one, 0);
  guard.noteRequest(two, 0);
  guard.noteResponse(one, 200, 10);
  assert.equal(guard.blocked(10), true);
  guard.noteResponse({}, 200, 10);
  assert.equal(guard.blocked(20), true);
  guard.noteResponse(two, 400, 30);
  assert.equal(guard.blocked(30), false);
});

test("armar al aceptar bloquea el segundo clic y se suelta a los 500 ms si no llega la petición", () => {
  const guard = createLoginSubmitGuard(1_500, 500);
  guard.arm(1_000);
  assert.equal(guard.blocked(1_001), true);
  assert.equal(guard.blocked(1_499), true);
  assert.equal(guard.blocked(1_500), false);
  const token = guard.arm(2_000);
  guard.disarm(token);
  assert.equal(guard.blocked(2_001), false, "un clic que no era el botón suelta el bloqueo");
  const stale = guard.arm(3_000);
  guard.arm(3_100);
  guard.disarm(stale);
  assert.equal(guard.blocked(3_101), true, "soltar un armado viejo no suelta el nuevo");
  guard.extendPending(3_400);
  assert.equal(guard.blocked(3_850), true);
  guard.extendPending(4_000);
  assert.equal(guard.blocked(4_001), false, "extender no crea un bloqueo");
});

test("el diagnóstico solo cuenta el POST: un GET a la misma ruta no libera, requestfailed sí", () => {
  resetAccountLoginSubmitGuards();
  const context = new EventEmitter();
  armLoginDiagnostics(context as never, "acc-post", () => undefined);
  const guard = accountLoginSubmitGuard("acc-post");
  const url = () => "https://onlyfans.com/api2/v2/users/login";
  const post = { url, method: () => "POST", postData: () => "{}" };
  const get = { url, method: () => "GET", postData: () => null };
  context.emit("request", post);
  context.emit("request", get);
  assert.equal(guard.blocked(), true);
  context.emit("response", { url, status: () => 200, text: async () => "{}", request: () => get });
  assert.equal(guard.blocked(), true);
  context.emit("requestfailed", post);
  assert.equal(guard.blocked(), false);
  context.emit("request", post);
  context.emit("close");
  assert.equal(guard.blocked(), false);
});

test("cerrar otra pestaña no suelta el bloqueo; cerrar la de login sí", () => {
  resetAccountLoginSubmitGuards();
  const login = new EventEmitter() as EventEmitter & { isClosed: () => boolean };
  const other = new EventEmitter() as EventEmitter & { isClosed: () => boolean };
  login.isClosed = () => false;
  other.isClosed = () => false;
  const pages = [login, other];
  const context = new EventEmitter() as EventEmitter & { pages: () => typeof pages };
  context.pages = () => pages;
  armLoginDiagnostics(context as never, "acc-tabs", () => undefined, () => login as never);
  context.emit("page", login);
  context.emit("page", other);
  const guard = accountLoginSubmitGuard("acc-tabs");
  const post = { url: () => "https://onlyfans.com/api2/v2/users/login", method: () => "POST", postData: () => "{}" };
  context.emit("request", post);
  assert.equal(guard.blocked(), true);
  other.isClosed = () => true;
  pages.splice(1, 1);
  other.emit("close");
  assert.equal(guard.blocked(), true, "cerrar otra pestaña no resetea");
  login.isClosed = () => true;
  pages.splice(0, 1);
  login.emit("close");
  assert.equal(guard.blocked(), false, "cerrar la pestaña de login sí resetea");
});

test("armar el diagnóstico de un login nuevo borra un bloqueo heredado", () => {
  resetAccountLoginSubmitGuards();
  const guard = accountLoginSubmitGuard("acc-nuevo");
  guard.noteRequest({});
  assert.equal(guard.blocked(), true);
  armLoginDiagnostics(new EventEmitter() as never, "acc-nuevo", () => undefined);
  assert.equal(guard.blocked(), false);
});
