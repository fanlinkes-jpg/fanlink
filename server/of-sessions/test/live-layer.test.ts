import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { attachLiveView } from "../live/attach.ts";
import { liveChatFromUrl } from "../live/desk.ts";
import { stopLiveRooms, useLiveOpener } from "../live/room.ts";
import type { startLiveCast } from "../live/session.ts";
import { issueLiveTicket } from "../live/tickets.ts";

test("el hilo abierto sale de la URL nativa de OnlyFans", () => {
  assert.equal(liveChatFromUrl("https://onlyfans.com/my/chats/chat/12345"), "12345");
  assert.equal(liveChatFromUrl("https://onlyfans.com/my/chats/chat/12345/"), "12345");
  assert.equal(liveChatFromUrl("https://onlyfans.com/my/chats"), null);
  assert.equal(liveChatFromUrl("https://onlyfans.com/my/statements"), null);
  assert.equal(liveChatFromUrl("https://evil.example/my/chats/chat/1"), null);
  assert.equal(liveChatFromUrl("https://onlyfans.com/my/chats/chat/%3Cscript%3E"), null);
  assert.equal(liveChatFromUrl(null), null);
});

test("la sala avisa a la capa cuando la página nativa cambia de chat, también a quien llega tarde", async () => {
  let notify: ((threadKey: string | null) => void) | undefined;
  useLiveOpener({
    async borrow() {
      return { context: {} as never, release: async () => undefined };
    },
    async open(input: Parameters<typeof startLiveCast>[0]) {
      notify = input.onChat;
      return { async send() {}, acceptFile() {}, async stop() {} };
    },
  });
  const server = createServer();
  attachLiveView(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  const origin = `http://127.0.0.1:${port}`;
  const sockets: WebSocket[] = [];
  try {
    const first = await connect(port, origin, "ana");
    sockets.push(first.socket);
    const seen = nextChat(first.socket);
    notify?.("777");
    assert.equal(await seen, "777");
    const late = await connect(port, origin, "luis");
    sockets.push(late.socket);
    assert.equal(await late.chat, "777");
  } finally {
    for (const socket of sockets) socket.close();
    await stopLiveRooms();
    useLiveOpener(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function connect(port: number, origin: string, userId: string): Promise<{ socket: WebSocket; chat: Promise<string | null> }> {
  const ticket = issueLiveTicket({ userId, accountId: "acc-capa", creatorId: "c", threadKey: "inbox", fanKey: null, accountUserId: "42" });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("la sala no contestó")), 2_000);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/live-view`, { headers: { origin } });
    const chat = nextChat(socket);
    socket.on("open", () => socket.send(JSON.stringify({ type: "auth", ticket })));
    socket.on("message", (data) => {
      const status = JSON.parse(data.toString()) as { role?: string };
      if (!status.role) return;
      clearTimeout(timer);
      resolve({ socket, chat });
    });
  });
}

function nextChat(socket: WebSocket): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no llegó el chat")), 2_000);
    const onMessage = (data: WebSocket.RawData) => {
      const status = JSON.parse(data.toString()) as { type?: string; threadKey?: string | null };
      if (status.type !== "chat") return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(status.threadKey ?? null);
    };
    socket.on("message", onMessage);
  });
}
