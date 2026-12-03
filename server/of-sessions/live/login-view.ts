import type { CDPSession, Page } from "playwright";
import type { RawData, WebSocket } from "ws";
import { deskCommand, parseLiveEvent, type DeskInput } from "./desk.ts";
import {
  asciiKeyFor,
  asciiKeyEvent,
  enterKeyEvent,
  loginKeyGapMs,
  runLoginCommands,
  textCommands,
  type LoginInputCommand,
} from "./login-keyboard.ts";
import { BROWSER_FINGERPRINT } from "../sessions/browser-factory.ts";
import { captureSharp, SharpStill } from "./sharp.ts";
import { accountLoginSubmitGuard, loginInputLogLine, loginSubmitInputKind } from "./login-submit-guard.ts";

/** Calidad del screencast en movimiento: equilibrio entre nitidez y latencia (≈15-60 KB por fotograma). */
export const LOGIN_CAST_QUALITY = 80;
/** Solo un fotograma en vuelo: si el anterior no ha salido, el nuevo se descarta (no se encola). */
export const LOGIN_MAX_BUFFERED = 160_000;

/**
 * Vista del login de OnlyFans dentro de la ficha Conectar del CRM.
 * Es un screencast CDP de la pestaña de login que abre Reconectar (con su
 * proxy y su sandbox) y lleva el ratón y el teclado de la dueña a esa
 * pestaña. No es noVNC ni abre ventanas en el navegador de la dueña.
 * Cuando el login termina (feed o cierre), la vista se cierra sola y el
 * Chrome del servidor sigue en segundo plano (el supervisor lo retoma).
 */
export type LoginTicket = { userId: string; accountId: string; creatorId: string };

export { loginKeyGapMs };
export type { LoginInputCommand };

const LOGIN_TICKET_MS = 30_000;
const WAIT_PAGE_MS = 45_000;

function ticketStore(): Map<string, LoginTicket & { expires: number }> {
  const holder = globalThis as typeof globalThis & { __fanlinkLoginTickets?: Map<string, LoginTicket & { expires: number }> };
  holder.__fanlinkLoginTickets ??= new Map();
  return holder.__fanlinkLoginTickets;
}

export function issueLoginTicket(ticket: LoginTicket, now = Date.now()): string {
  const id = crypto.randomUUID();
  ticketStore().set(id, { ...ticket, expires: now + LOGIN_TICKET_MS });
  return id;
}

export function takeLoginTicket(id: string, now = Date.now()): LoginTicket | null {
  const store = ticketStore();
  const ticket = store.get(id);
  store.delete(id);
  if (!ticket || ticket.expires <= now) return null;
  const { expires: _expires, ...rest } = ticket;
  return rest;
}

export type LoginViewDeps = {
  /** La pestaña de login de esa cuenta mientras Reconectar está en curso. */
  loginPage: (accountId: string) => Page | null;
  /** true mientras el login sigue abierto. */
  loginRunning: (accountId: string) => boolean;
  /** true si la sesión quedó guardada (la ficha pasa a activa). */
  loginStored?: (accountId: string) => Promise<boolean>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
};

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState !== socket.OPEN) return;
  socket.send(JSON.stringify(payload));
}

/** Expande el texto ASCII del login a keyDown (con `text`) + keyUp, con pausas. Lo que no es ASCII sigue en insertText. */
export function loginInputCommands(
  input: DeskInput,
  viewport: { width: number; height: number },
  random: () => number = Math.random,
): LoginInputCommand[] | null {
  if (input.type === "resize") return null;
  if (input.type === "text") {
    const out = textCommands(input.text, random);
    return out.length > 0 ? out : null;
  }
  if (input.type === "key" && input.key === "Enter") {
    return [enterKeyEvent(input.down, input.modifiers)];
  }
  if (input.type === "key" && (input.modifiers ?? 0) === 0) {
    const spec = asciiKeyFor(input.key);
    if (spec) return [{ ...asciiKeyEvent(spec, input.down), ...(input.down ? {} : { delayBeforeMs: loginKeyGapMs(random) }) }];
  }
  const command = deskCommand(input, viewport, true);
  if (!command || command.method === "resize") return null;
  return [command];
}

/** Compatibilidad: el primer comando, sin pausa. */
export function loginInputCommand(input: DeskInput, viewport: { width: number; height: number }) {
  const list = loginInputCommands(input, viewport, () => 0);
  return list?.[0] ?? null;
}

/** false solo si se sabe que en ese punto no hay botón ni enlace; ante la duda (error) true. */
export async function canSubmitAt(page: Page, x: number, y: number): Promise<boolean> {
  try {
    if (typeof page.evaluate !== "function") return true;
    return await page.evaluate(
      ([px, py]) => {
        const hit = document.elementFromPoint(px as number, py as number);
        if (!hit) return false;
        if (hit.tagName === "IFRAME") return false;
        // Solo botones y submit: un clic en un enlace o una etiqueta no arma el bloqueo.
        return Boolean(hit.closest("button, [role=button], input[type=submit], input[type=button]"));
      },
      [x, y],
    );
  } catch {
    return true;
  }
}

export async function serveLoginView(socket: WebSocket, ticket: LoginTicket, deps: LoginViewDeps): Promise<void> {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  let closed = false;
  socket.on("close", () => {
    closed = true;
  });
  send(socket, { type: "phase", name: "navegador" });
  const started = now();
  let page = deps.loginPage(ticket.accountId);
  while (!page && !closed && now() - started < WAIT_PAGE_MS) {
    if (!deps.loginRunning(ticket.accountId) && now() - started > 5_000) break;
    await wait(300);
    page = deps.loginPage(ticket.accountId);
  }
  if (closed) return;
  if (!page) {
    send(socket, { type: "bye", reason: "No se ha podido abrir OnlyFans. Pulsa Reconectar otra vez." });
    socket.close();
    return;
  }
  const viewport = page.viewportSize() ?? { width: BROWSER_FINGERPRINT.viewport.width, height: BROWSER_FINGERPRINT.viewport.height };
  let cdp: CDPSession | null = null;
  try {
    cdp = await page.context().newCDPSession(page);
  } catch {
    send(socket, { type: "bye", reason: "La página de OnlyFans se ha cerrado." });
    socket.close();
    return;
  }
  const session = cdp;
  const pushFrame = (jpeg: Buffer) => {
    if (socket.readyState !== socket.OPEN || socket.bufferedAmount > LOGIN_MAX_BUFFERED) return;
    socket.send(jpeg, { binary: true, compress: false });
  };
  const sharp = new SharpStill(
    () => captureSharp((method, params) => session.send(method as "Page.captureScreenshot", params as never) as Promise<unknown>, viewport),
    pushFrame,
  );
  session.on("Page.screencastFrame", (frame: { data: string; sessionId: number }) => {
    // El ack va primero y sin esperar: Chrome no frena el siguiente fotograma.
    void session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
    pushFrame(Buffer.from(frame.data, "base64"));
    sharp.touch();
  });
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: LOGIN_CAST_QUALITY,
    maxWidth: viewport.width,
    maxHeight: viewport.height,
    everyNthFrame: 1,
  }).catch(() => undefined);
  sharp.touch();
  send(socket, { type: "status", role: "control", send: false });
  send(socket, { type: "phase", name: "listo" });
  const log = deps.log ?? console.info;
  const guard = accountLoginSubmitGuard(ticket.accountId);
  log(`[fanlink:login] vista=crm abierta cuenta=${ticket.accountId}`);
  const loginPageNow = page;
  /** Cuánto se espera a page.evaluate para saber si el clic cae en un botón; ante la duda, se trata como botón. */
  const TARGET_MS = 750;
  const targetIsButton = (x: number, y: number): Promise<boolean> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(true), TARGET_MS);
      void canSubmitAt(loginPageNow, x, y).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          resolve(true);
        },
      );
    });
  // Un solo hilo por socket: cada evento se decide y se despacha en orden de llegada.
  let inputQueue: Promise<void> = Promise.resolve();
  // Solo un mouse up / Enter up cuyo down fue aceptado y armó el bloqueo alarga la ventana.
  let armedMouseDown = false;
  let armedEnterDown = false;
  const handle = async (event: DeskInput): Promise<void> => {
    if (closed) return;
    const submitKind = loginSubmitInputKind(event);
    const commands = loginInputCommands(event, viewport);
    // Se resuelve el objetivo ANTES de descartar: solo el botón submit y Enter se descartan.
    let isSubmitTarget = submitKind === "enter";
    if (submitKind === "mouse") {
      const point = commands?.[0];
      if (point && point.method === "Input.dispatchMouseEvent") {
        const { x, y } = point.params as { x: number; y: number };
        isSubmitTarget = await targetIsButton(x, y);
      } else {
        isSubmitTarget = true;
      }
    }
    const at = now();
    const ignored = Boolean(submitKind && isSubmitTarget && guard.blocked(at));
    const line = loginInputLogLine(ticket.accountId, event, ignored);
    if (line) log(line);
    if (submitKind === "mouse") armedMouseDown = false;
    if (submitKind === "enter") armedEnterDown = false;
    if (ignored) return;
    if (!submitKind) {
      // El mouse up y el Enter up pasan siempre; solo alargan la ventana si su down la armó.
      if (event.type === "mouse" && event.action === "up" && armedMouseDown) {
        guard.extendPending(at);
      }
      if (event.type === "key" && event.key === "Enter" && armedEnterDown) {
        guard.extendPending(at);
      }
      if (event.type === "mouse" && event.action === "up") armedMouseDown = false;
      if (event.type === "key" && event.key === "Enter") armedEnterDown = false;
    }
    if (!commands) return;
    if (submitKind && isSubmitTarget) {
      // El bloqueo se arma aquí, al aceptar el clic en un botón o el Enter, no cuando Playwright ve la petición.
      guard.arm(at);
      if (submitKind === "mouse") armedMouseDown = true;
      else armedEnterDown = true;
    }
    sharp.touch();
    await runLoginCommands(
      (method, params) => session.send(method as "Input.dispatchMouseEvent", params as never),
      commands,
      wait,
      () => closed,
    );
  };
  socket.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) return;
    const event = parseLiveEvent(typeof data === "string" ? data : data.toString("utf8"));
    if (!event || event.type === "auth" || event.type === "file" || event.type === "release" || event.type === "claim") return;
    inputQueue = inputQueue.then(() => handle(event)).catch(() => undefined);
  });
  try {
    for (;;) {
      if (closed) break;
      const current = deps.loginPage(ticket.accountId);
      if (!deps.loginRunning(ticket.accountId) || current !== page || page.isClosed()) {
        // El login suelta la pestaña justo antes de terminar; se espera a que acabe.
        for (let i = 0; i < 20 && deps.loginRunning(ticket.accountId); i += 1) await wait(250);
        const ok = deps.loginStored ? await deps.loginStored(ticket.accountId).catch(() => false) : true;
        send(socket, { type: "done", ok });
        break;
      }
      await wait(700);
    }
  } finally {
    sharp.stop();
    await session.send("Page.stopScreencast").catch(() => undefined);
    await session.detach().catch(() => undefined);
    log(`[fanlink:login] vista=crm cerrada cuenta=${ticket.accountId}`);
    if (!closed) socket.close();
  }
}

export function acceptLoginSocket(socket: WebSocket, deps: () => Promise<LoginViewDeps>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.close();
      resolve();
    }, 5_000);
    const onMessage = (data: RawData, isBinary: boolean) => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      const event = isBinary ? null : parseLiveEvent(typeof data === "string" ? data : data.toString("utf8"));
      const ticket = event?.type === "auth" ? takeLoginTicket(event.ticket) : null;
      if (!ticket) {
        send(socket, { type: "bye", reason: "El pase ha caducado. Pulsa Reconectar otra vez." });
        socket.close();
        resolve();
        return;
      }
      void deps()
        .then((resolved) => serveLoginView(socket, ticket, resolved))
        .catch(() => socket.close())
        .finally(resolve);
    };
    socket.on("message", onMessage);
  });
}
