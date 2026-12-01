import type { CDPSession, Page } from "playwright";
import type { RawData, WebSocket } from "ws";
import { deskCommand, parseLiveEvent, type DeskCommand, type DeskInput } from "./desk.ts";
import { BROWSER_FINGERPRINT } from "../sessions/browser-factory.ts";
import { captureSharp, SharpStill } from "./sharp.ts";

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

function isPrintableAscii(char: string): boolean {
  return char.length === 1 && char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) <= 0x7e;
}

const LOGIN_KEY_GAP_MIN_MS = 25;
const LOGIN_KEY_GAP_MAX_MS = 80;

export function loginKeyGapMs(random: () => number = Math.random): number {
  const span = LOGIN_KEY_GAP_MAX_MS - LOGIN_KEY_GAP_MIN_MS + 1;
  return LOGIN_KEY_GAP_MIN_MS + Math.floor(random() * span);
}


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
};

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState !== socket.OPEN) return;
  socket.send(JSON.stringify(payload));
}

export type LoginInputCommand = DeskCommand & { delayBeforeMs?: number };

function asciiKeyEvent(char: string, down: boolean): LoginInputCommand {
  const isLetter = /^[a-z]$/i.test(char);
  const isDigit = /^[0-9]$/.test(char);
  const code = isLetter ? `Key${char.toUpperCase()}` : isDigit ? `Digit${char}` : "";
  const vk = char.toUpperCase().charCodeAt(0);
  return {
    method: "Input.dispatchKeyEvent",
    params: {
      type: down ? "keyDown" : "keyUp",
      key: char,
      ...(code ? { code } : {}),
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      ...(down ? { text: char, unmodifiedText: char } : {}),
    },
  };
}

function enterKeyEvent(down: boolean, modifiers?: number): LoginInputCommand {
  return {
    method: "Input.dispatchKeyEvent",
    params: {
      type: down ? "keyDown" : "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      ...(down ? { text: "\r", unmodifiedText: "\r" } : {}),
      ...(modifiers ? { modifiers } : {}),
    },
  };
}

/** Expande el texto ASCII del login a keyDown (con `text`) + keyUp, con pausas. Lo que no es ASCII sigue en insertText. */
export function loginInputCommands(
  input: DeskInput,
  viewport: { width: number; height: number },
  random: () => number = Math.random,
): LoginInputCommand[] | null {
  if (input.type === "resize") return null;
  if (input.type === "text") {
    const out: LoginInputCommand[] = [];
    for (const char of [...input.text.slice(0, 4000)]) {
      if (isPrintableAscii(char)) {
        out.push({ ...asciiKeyEvent(char, true), delayBeforeMs: out.length === 0 ? undefined : loginKeyGapMs(random) });
        out.push({ ...asciiKeyEvent(char, false), delayBeforeMs: loginKeyGapMs(random) });
      } else {
        out.push({ method: "Input.insertText", params: { text: char }, delayBeforeMs: out.length === 0 ? undefined : loginKeyGapMs(random) });
      }
    }
    return out.length > 0 ? out : null;
  }
  if (input.type === "key" && input.key === "Enter") {
    return [enterKeyEvent(input.down, input.modifiers)];
  }
  if (input.type === "key" && isPrintableAscii(input.key) && (input.modifiers ?? 0) === 0) {
    return [{ ...asciiKeyEvent(input.key, input.down), delayBeforeMs: input.down ? undefined : loginKeyGapMs(random) }];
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
  console.info(`[fanlink:login] vista=crm abierta cuenta=${ticket.accountId}`);
  let inputQueue: Promise<void> = Promise.resolve();
  socket.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) return;
    const event = parseLiveEvent(typeof data === "string" ? data : data.toString("utf8"));
    if (!event || event.type === "auth" || event.type === "file" || event.type === "release" || event.type === "claim") return;
    const commands = loginInputCommands(event, viewport);
    if (!commands) return;
    sharp.touch();
    inputQueue = inputQueue.then(async () => {
      for (const command of commands) {
        if (closed) return;
        if (command.delayBeforeMs) await wait(command.delayBeforeMs);
        await session.send(command.method as "Input.dispatchMouseEvent", command.params as never).catch(() => undefined);
      }
    });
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
    console.info(`[fanlink:login] vista=crm cerrada cuenta=${ticket.accountId}`);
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
