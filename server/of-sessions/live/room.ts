import type { BrowserContext } from "playwright";
import type { RawData, WebSocket } from "ws";
import { attributeLiveSend, liveSendMatchesGesture } from "../sync/chat-store.ts";
import {
  claimControl,
  draftAfterKey,
  draftAfterPaste,
  liveChallengeControl,
  liveControlAllowed,
  liveDeskBrowse,
  liveFps,
  liveLog,
  liveQuality,
  liveRoomKey,
  liveTypingEnabled,
  liveViewerAccepted,
  parseLiveEvent,
  releaseControl,
  releaseIdleController,
  takeLiveEventSlot,
  type LiveRole,
} from "./desk.ts";
import { LIVE_LOGIN_NOTICE } from "./challenge.ts";
import { isTargetClosedMessage, LIVE_CLOSED_NOTICE, shouldReviveLive } from "./closed.ts";
import { startLiveCast, type LiveCast } from "./session.ts";
import { FrameStats } from "./frame-stats.ts";
import { FrameSender } from "./frame-sender.ts";
import { liveContextOpen } from "./window.ts";
import { noteLiveHold, registerLiveStopper, releaseLiveHold } from "./hold.ts";
import { takeLiveTicket, type LiveTicket } from "./tickets.ts";

type Viewer = { socket: WebSocket; userId: string; role: LiveRole; stamps: number[]; out?: FrameSender };

type Room = {
  key: string;
  accountId: string;
  ticket: LiveTicket;
  viewers: Viewer[];
  holder: string | null;
  heldSince: string | null;
  lastGestureAt: string | null;
  draftBody: string;
  holderUsedAt: number;
  cast: LiveCast | null;
  context: BrowserContext | null;
  release: (() => Promise<void>) | null;
  reviving: boolean;
  revives: number;
  opening: boolean;
  closing: boolean;
  loginSeen: boolean;
  controlTimer: ReturnType<typeof setTimeout> | null;
  idle: ReturnType<typeof setTimeout> | null;
  notice: string;
};

const rooms = new Map<string, Room>();
const opening = new Map<string, Promise<Room>>();

/** Cierra la sala de esa cuenta antes de abrir el Chromium de Conectar. */
export async function interruptLiveAccount(accountId: string): Promise<void> {
  const mine = [...rooms.values()].filter((room) => room.accountId === accountId);
  await Promise.all(mine.map((room) => stopRoom(room, "La cuenta se está conectando de nuevo.")));
}

registerLiveStopper((accountId) => interruptLiveAccount(accountId));

function liveRoomGraceMs(): number {
  const fromGrace = liveGraceFrom(process.env.FANLINK_LIVE_GRACE_MS, 30 * 60_000);
  if (fromGrace != null) return fromGrace;
  const fromRoom = liveGraceFrom(process.env.FANLINK_LIVE_ROOM_GRACE_MS, 120_000);
  if (fromRoom != null) return fromRoom;
  return 60_000;
}

function liveGraceFrom(raw: string | undefined, max: number): number | null {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > max) return null;
  return value;
}

type LiveOpener = {
  borrow: (accountId: string) => Promise<{ context: BrowserContext; release: () => Promise<void> }>;
  open: typeof startLiveCast;
};

let liveOpener: LiveOpener | null = null;

/** El test de la sala sustituye el Chromium. En producción queda vacío. */
export function useLiveOpener(opener: LiveOpener | null): void {
  liveOpener = opener;
}

export async function stopLiveRooms(): Promise<void> {
  await Promise.all([...rooms.values()].map((room) => stopRoom(room)));
}

async function borrowAccount(accountId: string): Promise<{ context: BrowserContext; release: () => Promise<void> }> {
  const { getOfSessionManager } = await import("../../../src/lib/of-sessions-runtime.server.ts");
  return (await getOfSessionManager()).borrowLiveProfile(accountId);
}

/** El ticket llega en el primer mensaje, no en la URL. */
export function acceptLiveSocket(socket: WebSocket): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.close();
      resolve();
    }, 5_000);
    const onMessage = (data: RawData, isBinary: boolean) => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      if (isBinary) {
        socket.close();
        resolve();
        return;
      }
      const text = typeof data === "string" ? data : data.toString("utf8");
      const event = parseLiveEvent(text);
      if (!event || event.type !== "auth") {
        socket.close();
        resolve();
        return;
      }
      void joinLive(socket, event.ticket).then(resolve, () => {
        socket.close();
        resolve();
      });
    };
    socket.on("message", onMessage);
  });
}

export async function joinLive(socket: WebSocket, ticketId: string): Promise<void> {
  const ticket = takeLiveTicket(ticketId);
  if (!ticket) {
    refuseLive(socket, "live", "El pase del directo no vale. Recarga la página.");
    return;
  }
  try {
    sendJson(socket, { type: "phase", name: "navegador" });
    const earlySize: { current: { width: number; height: number } | null } = { current: null };
    const rememberSize = (data: RawData, isBinary: boolean) => {
      if (isBinary) return;
      const text = typeof data === "string" ? data : data.toString("utf8");
      const event = parseLiveEvent(text);
      if (event?.type === "resize") earlySize.current = { width: event.width, height: event.height };
    };
    socket.on("message", rememberSize);
    const room = await ensureRoom(ticket, (name) => sendJson(socket, { type: "phase", name }));
    socket.off("message", rememberSize);
    if (room.idle) {
      clearTimeout(room.idle);
      room.idle = null;
    }
    if (!liveViewerAccepted(room.viewers.length)) {
      refuseLive(socket, room.accountId, "Ya hay demasiada gente en esta página.");
      return;
    }
  const claimed = claimControl(room.holder, ticket.userId);
  if (claimed.role === "control" && room.heldSince == null) {
    room.heldSince = new Date().toISOString();
    room.holderUsedAt = Date.now();
  }
  room.holder = claimed.holder;
  const viewer: Viewer = { socket, userId: ticket.userId, role: claimed.role, stamps: [] };
  room.viewers.push(viewer);
  if (earlySize.current && room.cast) {
    void room.cast.send({ type: "resize", width: earlySize.current.width, height: earlySize.current.height });
  }
  sendJson(socket, statusOf(room, viewer.role));
  if (room.notice) sendJson(socket, { type: "notice", reason: room.notice });
  if (claimed.role === "control") {
    console.info(liveLog("control", { accountId: room.accountId, userId: ticket.userId, fps: liveFps(process.env.FANLINK_LIVE_FPS) }));
    armControlTimer(room);
  }
  socket.on("message", (data, isBinary) => {
    if (isBinary) return;
    const text = typeof data === "string" ? data : data.toString("utf8");
    void onClientMessage(room, viewer, text).catch((error: unknown) => {
      console.info(liveLog("error", { accountId: room.accountId, detail: error instanceof Error ? error.message : "mensaje" }));
    });
  });
  socket.on("close", () => {
    room.viewers = room.viewers.filter((item) => item !== viewer);
    const freed = releaseControl(room.holder, viewer.userId, room.viewers.map((item) => item.userId));
    if (freed.holder !== room.holder) applyHolder(room, freed.holder);
    if (room.viewers.length === 0) scheduleStop(room);
  });
  } catch (error) {
    refuseLive(socket, ticket.accountId, liveFailureText(error));
  }
}

function refuseLive(socket: WebSocket, accountId: string, reason: string): void {
  console.info(liveLog("error", { accountId, detail: reason }));
  sendJson(socket, { type: "bye", reason });
  socket.close();
}

function liveFailureText(error: unknown): string {
  const message = error instanceof Error ? error.message : "No se pudo abrir OnlyFans";
  const line = message.split("\n")[0] ?? message;
  return line.replace(/\/Users\/\S+/g, "…").slice(0, 160);
}

async function ensureRoom(ticket: LiveTicket, onPhase?: (name: string) => void): Promise<Room> {
  const key = liveRoomKey(ticket.accountId, ticket.threadKey, ticket.section);
  const pending = opening.get(key);
  if (pending) {
    const room = await pending;
    const previous = room.ticket;
    room.ticket = ticket;
    await followDeskPage(room, previous, ticket);
    onPhase?.("carga");
    console.info(`[fanlink:navegador] vista=live reutilizo sala perfil=${ticket.accountId}`);
    return room;
  }
  const existing = rooms.get(key);
  if (existing) {
    const previous = existing.ticket;
    existing.ticket = ticket;
    await followDeskPage(existing, previous, ticket);
    onPhase?.("carga");
    console.info(`[fanlink:navegador] vista=live reutilizo sala perfil=${ticket.accountId}`);
    return existing;
  }
  const job = openFreshRoom(ticket, key, onPhase);
  opening.set(key, job);
  try {
    return await job;
  } finally {
    if (opening.get(key) === job) opening.delete(key);
  }
}

/** Misma sala, otra entrada del menú de Operativa: la página del navegador pasa a esa ruta. Una sola creadora por sala. */
async function followDeskPage(room: Room, previous: LiveTicket, next: LiveTicket): Promise<void> {
  if (previous.page === next.page || next.section !== "notifications") return;
  await room.cast?.goto?.(next.page).catch(() => undefined);
}

async function openFreshRoom(ticket: LiveTicket, key: string, onPhase?: (name: string) => void): Promise<Room> {
  const room: Room = {
    key,
    accountId: ticket.accountId,
    ticket,
    viewers: [],
    holder: null,
    heldSince: null,
    lastGestureAt: null,
    draftBody: "",
    holderUsedAt: Date.now(),
    cast: null,
    context: null,
    release: null,
    reviving: false,
    revives: 0,
    opening: false,
    closing: false,
    loginSeen: false,
    controlTimer: null,
    idle: null,
    notice: "",
  };
  rooms.set(key, room);
  noteLiveHold(ticket.accountId);
  try {
    await openBorrowed(room, ticket, onPhase);
  } catch (error) {
    console.info(liveLog("error", { accountId: ticket.accountId, detail: error instanceof Error ? error.message.split("\n")[0] : "no se pudo abrir" }));
    if (rooms.get(key) === room) await stopRoom(room);
    else {
      await room.cast?.stop().catch(() => undefined);
      await room.release?.().catch(() => undefined);
      room.cast = null;
      room.release = null;
    }
    throw error;
  }
  return room;
}

async function openCast(room: Room, ticket: LiveTicket, context: BrowserContext): Promise<void> {
  const open = liveOpener?.open ?? startLiveCast;
  const stats = new FrameStats();
  room.cast = await open({
    context,
    accountId: ticket.accountId,
    threadKey: ticket.threadKey,
    fanKey: ticket.fanKey,
    accountUserId: ticket.accountUserId,
    section: ticket.section,
    page: room.ticket.page,
    // La captura nítida (2x) solo si ningún socket tiene datos pendientes.
    canSendSharp: () => room.viewers.every((viewer) => viewer.socket.readyState !== viewer.socket.OPEN || viewer.socket.bufferedAmount === 0),
    onSharpSkipped: () => stats.sharpSkip(),
    onSharpCapture: () => stats.sharpCapture(),
    onInput: () => stats.input(),
    onFrame: (frame) => {
      for (const viewer of room.viewers) {
        if (!viewer.out) {
          viewer.out = new FrameSender(viewer.socket, { onSent: (bytes, kind) => stats.sentFrame(bytes, Date.now(), kind), onReplaced: () => stats.replacedFrame() });
        }
        viewer.out.push(frame.jpeg, frame.sharp ? "2x" : "1x");
      }
      const line = stats.report(ticket.accountId, liveQuality(process.env.FANLINK_LIVE_QUALITY));
      if (line) console.info(line);
    },
    onFile: () => {
      const controller = room.viewers.find((viewer) => viewer.role === "control" && liveTypingEnabled());
      if (controller) sendJson(controller.socket, { type: "file" });
    },
    onNotice: (reason) => {
      room.notice = reason;
      for (const viewer of room.viewers) {
        sendJson(viewer.socket, { type: "notice", reason });
      }
    },
    onClosed: (reason) => {
      void reviveOrStop(room, ticket, reason);
    },
    onLogin: () => {
      room.loginSeen = true;
    },
    onOwnMessage: (message) => {
      const holder = room.holder;
      const since = room.heldSince;
      if (!holder || !since) return;
      const observedAt = new Date().toISOString();
      if (!liveSendMatchesGesture({
        messageId: message.messageId,
        sentAt: message.sentAt,
        controlSince: since,
        existingAuthorId: null,
        gestureAt: room.lastGestureAt,
        now: observedAt,
        body: message.body,
        draftBody: room.draftBody,
      })) return;
      void import("../../../src/lib/db.ts").then(async ({ getSql }) => attributeLiveSend(await getSql(), {
        id: crypto.randomUUID(),
        creatorId: room.ticket.creatorId,
        threadKey: room.ticket.threadKey,
        fanKey: room.ticket.fanKey,
        authorId: holder,
        body: message.body,
        priceCents: message.priceCents,
        messageId: message.messageId,
        createdAt: new Date().toISOString(),
        sentAt: message.sentAt,
        controlSince: since,
        gestureAt: room.lastGestureAt,
        observedAt,
        draftBody: room.draftBody,
      })).catch(() => undefined);
    },
  });
}

async function openBorrowed(room: Room, ticket: LiveTicket, onPhase?: (name: string) => void): Promise<void> {
  onPhase?.("perfil");
  const borrowed = liveOpener
    ? await liveOpener.borrow(ticket.accountId)
    : await borrowAccount(ticket.accountId);
  if (rooms.get(room.key) !== room) {
    await borrowed.release().catch(() => undefined);
    throw new Error("La sala se cerró.");
  }
  room.release = borrowed.release;
  room.context = borrowed.context;
  room.opening = true;
  onPhase?.("carga");
  try {
    await openCast(room, ticket, borrowed.context);
    if (rooms.get(room.key) !== room) {
      await room.cast?.stop().catch(() => undefined);
      await room.release?.().catch(() => undefined);
      room.cast = null;
      room.release = null;
      throw new Error("La sala se cerró.");
    }
    if (room.loginSeen) {
      room.revives = 1;
      await room.cast?.stop().catch(() => undefined);
      await room.release?.().catch(() => undefined);
      room.cast = null;
      room.release = null;
      throw new Error(LIVE_LOGIN_NOTICE);
    }
  } catch (error) {
    await room.cast?.stop().catch(() => undefined);
    await room.release?.().catch(() => undefined);
    room.cast = null;
    room.release = null;
    const message = error instanceof Error ? error.message : "";
    if (rooms.get(room.key) === room && shouldReviveLive(room.revives) && isTargetClosedMessage(message)) {
      room.revives += 1;
      console.info(liveLog("error", { accountId: ticket.accountId, detail: "reabre" }));
      await openBorrowed(room, ticket);
      return;
    }
    throw error;
  } finally {
    room.opening = false;
  }
}

async function reviveOrStop(room: Room, ticket: LiveTicket, reason: string): Promise<void> {
  if (room.closing || room.opening || room.reviving || rooms.get(room.key) !== room) return;
  if (room.viewers.length === 0) return;
  room.reviving = true;
  room.revives = 1;
  console.info(`[fanlink:navegador] vista=live relanzo perfil=${room.accountId}`);
  let failure = reason;
  try {
    await room.cast?.stop().catch(() => undefined);
    room.cast = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const alive = room.context != null && room.release != null && liveContextOpen(room.context);
      if (!alive) {
        await room.release?.().catch(() => undefined);
        room.release = null;
        room.context = null;
      }
      try {
        if (alive && room.context) {
          await openCast(room, ticket, room.context);
          if (room.loginSeen) throw new Error(LIVE_LOGIN_NOTICE);
        } else {
          await openBorrowed(room, ticket);
        }
        room.revives = 0;
        console.info(`[fanlink:navegador] vista=live relanzo perfil=${room.accountId} ok=si`);
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0] ?? "" : "";
        failure = message.length > 0 ? message : LIVE_CLOSED_NOTICE;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  } finally {
    room.reviving = false;
  }
  room.closing = true;
  console.info(liveLog("error", { accountId: room.accountId, detail: failure }));
  if (rooms.get(room.key) === room) await stopRoom(room, failure.slice(0, 160));
}

async function onClientMessage(room: Room, viewer: Viewer, raw: string): Promise<void> {
  const event = parseLiveEvent(raw);
  if (!event || event.type === "auth") return;
  if (event.type === "mouse" && event.action === "move" && !takeLiveEventSlot(viewer.stamps, Date.now())) return;
  const typing = liveTypingEnabled();
  if (
    room.cast &&
    (event.type === "mouse" || event.type === "wheel" || event.type === "key" || event.type === "text" || event.type === "resize") &&
    liveDeskBrowse(room.ticket.section, viewer.role, event.type)
  ) {
    noteControl(room);
    await room.cast.send(event);
    return;
  }
  if (
    (event.type === "mouse" || event.type === "wheel" || event.type === "key" || event.type === "text") &&
    liveChallengeControl(room.notice.trim().length > 0, viewer.role, event.type)
  ) {
    if (!room.cast) return;
    noteControl(room);
    await room.cast.send(event);
    return;
  }
  if ((event.type === "mouse" || event.type === "wheel") && viewer.role === "control" && room.cast) {
    if (event.type === "wheel" || (event.type === "mouse" && event.action === "move")) {
      if (!liveControlAllowed(typing, viewer.role, event.type, "scroll")) return;
    }
    if (typing && event.type === "mouse" && event.action === "down") room.lastGestureAt = new Date().toISOString();
    noteControl(room);
    await room.cast.send(event);
    return;
  }
  if (!liveControlAllowed(typing, viewer.role, event.type)) return;
  if (typing && event.type === "key" && event.key === "Enter") room.lastGestureAt = new Date().toISOString();
  if (typing && event.type === "key") room.draftBody = draftAfterKey(room.draftBody, event.key, event.down);
  if (typing && event.type === "text") room.draftBody = draftAfterPaste(room.draftBody, event.text);
  if (event.type === "release") {
    const freed = releaseControl(room.holder, viewer.userId, room.viewers.map((item) => item.userId));
    applyHolder(room, freed.holder);
    return;
  }
  if (event.type === "claim") {
    if (room.holder && room.holder !== viewer.userId) return;
    applyHolder(room, viewer.userId);
    return;
  }
  if (event.type === "file") {
    const bytes = event.data ? Buffer.from(event.data, "base64") : null;
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > 500_000) {
      room.cast?.acceptFile(null);
      return;
    }
    room.cast?.acceptFile({ name: event.name || "archivo", mimeType: event.mime || "application/octet-stream", buffer: bytes });
    noteControl(room);
    return;
  }
  if (!room.cast) return;
  noteControl(room);
  await room.cast.send(event);
}

function applyHolder(room: Room, holder: string | null): void {
  room.holder = holder;
  room.heldSince = holder ? new Date().toISOString() : null;
  room.lastGestureAt = null;
  room.draftBody = "";
  room.holderUsedAt = Date.now();
  for (const viewer of room.viewers) {
    viewer.role = holder != null && viewer.userId === holder ? "control" : "view";
    sendJson(viewer.socket, statusOf(room, viewer.role));
  }
  if (holder) {
    console.info(liveLog("control", { accountId: room.accountId, userId: holder, fps: liveFps(process.env.FANLINK_LIVE_FPS) }));
    armControlTimer(room);
    return;
  }
  if (room.controlTimer) clearTimeout(room.controlTimer);
}

function noteControl(room: Room): void {
  room.holderUsedAt = Date.now();
  armControlTimer(room);
}

function armControlTimer(room: Room): void {
  if (room.controlTimer) clearTimeout(room.controlTimer);
  const idleMs = idleLimit();
  room.controlTimer = setTimeout(() => {
    if (!room.holder || Date.now() - room.holderUsedAt < idleMs - 50) return;
    const freed = releaseIdleController(room.holder, room.viewers.map((item) => item.userId));
    applyHolder(room, freed.holder);
  }, idleMs);
}

function scheduleStop(room: Room): void {
  if (rooms.get(room.key) !== room || room.viewers.length > 0) return;
  if (room.idle) clearTimeout(room.idle);
  room.idle = setTimeout(() => {
    room.idle = null;
    if (room.viewers.length > 0) return;
    void stopRoom(room);
  }, liveRoomGraceMs());
  room.idle.unref?.();
}

async function stopRoom(room: Room, reason?: string): Promise<void> {
  if (rooms.get(room.key) !== room) return;
  rooms.delete(room.key);
  releaseLiveHold(room.accountId);
  if (room.idle) clearTimeout(room.idle);
  if (room.controlTimer) clearTimeout(room.controlTimer);
  room.idle = null;
  room.controlTimer = null;
  const cast = room.cast;
  const release = room.release;
  room.cast = null;
  room.release = null;
  await cast?.stop().catch(() => undefined);
  await release?.().catch(() => undefined);
  for (const viewer of room.viewers) {
    if (reason) sendJson(viewer.socket, { type: "bye", reason });
    viewer.socket.close();
  }
  room.viewers = [];
}

function idleLimit(): number {
  const value = Number(process.env.FANLINK_LIVE_IDLE_MS);
  if (!Number.isInteger(value) || value < 15_000 || value > 30 * 60_000) return 90_000;
  return value;
}

function statusOf(room: Room, role: LiveRole): { type: "status"; role: LiveRole; send: boolean; fps: number; holder: boolean } {
  return { type: "status", role, send: liveTypingEnabled(), fps: liveFps(process.env.FANLINK_LIVE_FPS), holder: room.holder != null };
}

function sendJson(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
}
