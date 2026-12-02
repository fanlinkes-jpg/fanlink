import type { BrowserContext, Page } from "playwright";
import { errorLogText } from "../live/log-safe.ts";
import { isChatReadWrite } from "../live/desk.ts";
import { openWorkPage } from "../sessions/work-page.ts";
import { closeIfIdle } from "../live/pages.ts";
import { chatPageUrl, classifyChatPath, isUsersDirectoryUrl, parseChatList, parseChatMessages, parsePreviewMessages, parseUsersDirectory, type ChatMessage, type ChatThread, type ChatUser } from "./chats.ts";
import { parseLivePayload } from "./live-frames.ts";
import { FALLBACK_RELOAD_MS, nextFallbackThread, WATCH_IDLE_MS, type WatchedThread } from "./watch-plan.ts";

/** La lista se vuelve a pedir. Si no, un chat nuevo no entra en la bandeja. */
export const LIST_RELOAD_MS = 15_000;

/**
 * Cada cuánto se mira si toca pedir la primera página de los hilos abiertos.
 * La lista no se pagina en este tick: la primera página va cada 15 s y la
 * completa cada 2 min, en api-list-pace.ts.
 */
export const OPEN_CYCLE_MS = 2_000;

export type WatchTarget = {
  accountId: string;
  creatorId: string;
  threads: WatchedThread[];
  watchers: number;
  chatsUrl: string;
  siteId: string;
};

export type WatchSession = {
  goto(url: string): Promise<number>;
  listen(handlers: {
    onMessages: (messages: ChatMessage[]) => void;
    onThreads?: (threads: ChatThread[]) => void;
    onUsers?: (users: ChatUser[]) => void;
    onBlock: (reason: string) => void;
  }): void;
  close(): Promise<void>;
};

/**
 * Una pestaña por cuenta. No envía frames ni llama a la API.
 * El WebSocket de esa página trae todos los chats. Sin socket, recarga
 * los hilos vigilados de uno en uno.
 */
export async function runInboxWatch(input: {
  stopped: () => boolean;
  target: () => WatchTarget | null;
  open: (accountId: string) => Promise<WatchSession>;
  save: (creatorId: string, messages: ChatMessage[]) => Promise<void>;
  saveThreads?: (creatorId: string, threads: ChatThread[]) => Promise<void>;
  saveUsers?: (creatorId: string, users: ChatUser[]) => Promise<void>;
  /** Devuelve los milisegundos de la pausa de la cuenta. La pestaña espera eso, no un fijo de 15 s. */
  onBlock: (accountId: string, reason: string) => number;
  /**
   * Primero los hilos abiertos (`openThreadKeys`, aunque no estén entre los 5
   * primeros) y después la lista. `waitMs` es la pausa de un 429.
   */
  pullList?: (accountId: string, openThreadKeys: string[]) => Promise<boolean | { ok: boolean; waitMs?: number }>;
  onNavigate?: (threadKey: string | null) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  fallbackMs?: number;
  idleMs?: number;
}): Promise<void> {
  const fallbackMs = input.fallbackMs ?? FALLBACK_RELOAD_MS;
  const idleMs = input.idleMs ?? WATCH_IDLE_MS;
  let session: WatchSession | null = null;
  let pageThread: string | null = null;
  let accountId: string | null = null;
  let creatorId: string | null = null;
  let openedAt: number | null = null;
  let lastUsefulAt: number | null = null;
  let lastGlobalReloadAt: number | null = null;
  let lastListReloadAt: number | null = null;
  let lastWatcherAt = input.now();
  let blockedUntil: number | null = null;
  const reloadedAt = new Map<string, number>();

  const shut = async () => {
    if (!session) return;
    await session.close();
    session = null;
    pageThread = null;
    openedAt = null;
    reloadedAt.clear();
    input.onNavigate?.(null);
  };

  while (!input.stopped()) {
    const target = input.target();
    const now = input.now();
    if (target && target.watchers > 0) lastWatcherAt = now;
    if (blockedUntil != null && now < blockedUntil) {
      if (session) await shut();
      await input.sleep(200);
      continue;
    }
    if (!target || target.watchers <= 0) {
      if (now - lastWatcherAt >= idleMs) {
        await shut();
        break;
      }
      await input.sleep(200);
      continue;
    }
    if (!session || accountId !== target.accountId) {
      if (input.pullList) {
        const pulled = await pullSigned(input, target);
        if (pulled.waitMs > 0) {
          blockedUntil = input.now() + pulled.waitMs;
          await input.sleep(200);
          continue;
        }
        if (pulled.ok) lastUsefulAt = input.now();
        await input.sleep(pulled.ok ? OPEN_CYCLE_MS : LIST_RELOAD_MS);
        continue;
      }
      await shut();
      try {
        session = await input.open(target.accountId);
      } catch (error) {
        console.info(`[fanlink:chat] escucha no abre: ${errorLogText(error)}`);
        await input.sleep(2_000);
        continue;
      }
      accountId = target.accountId;
      creatorId = target.creatorId;
      openedAt = input.now();
      const current = () => creatorId;
      session.listen({
        onMessages: (messages) => {
          lastUsefulAt = input.now();
          const id = current();
          const kept = messages.filter((message) => message.threadKey);
          if (id && kept.length) void input.save(id, kept);
        },
        onThreads: (threads) => {
          lastUsefulAt = input.now();
          const id = current();
          if (id && threads.length) void input.saveThreads?.(id, threads);
        },
        onUsers: (users) => {
          const id = current();
          if (id && users.length) void input.saveUsers?.(id, users);
        },
        onBlock: (reason) => {
          if (!accountId) return;
          blockedUntil = input.now() + input.onBlock(accountId, reason);
        },
      });
      input.onNavigate?.(null);
      const status = await session.goto(target.chatsUrl);
      lastListReloadAt = input.now();
      if (status === 403 || status === 429) {
        blockedUntil = input.now() + input.onBlock(target.accountId, String(status));
        await shut();
        await input.sleep(200);
        continue;
      }
    }
    const quiet = lastUsefulAt == null || now - lastUsefulAt >= fallbackMs;
    const next = quiet
      ? nextFallbackThread(target.threads, reloadedAt, openedAt, lastGlobalReloadAt, now, fallbackMs)
      : null;
    const listAge = lastListReloadAt == null ? 0 : now - lastListReloadAt;
    const listDue = session != null && lastListReloadAt != null && listAge >= LIST_RELOAD_MS;
    if (listDue && input.pullList) {
      const pulled = await pullSigned(input, target);
      if (pulled.waitMs > 0) {
        blockedUntil = input.now() + pulled.waitMs;
        await input.sleep(200);
        continue;
      }
      if (pulled.ok) {
        lastListReloadAt = input.now();
        lastUsefulAt = input.now();
        await input.sleep(200);
        continue;
      }
    }
    if (listDue && session) {
      input.onNavigate?.(null);
      const status = await session.goto(target.chatsUrl);
      lastListReloadAt = input.now();
      pageThread = null;
      if (status === 403 || status === 429) {
        blockedUntil = input.now() + input.onBlock(target.accountId, String(status));
        await shut();
      }
      await input.sleep(200);
      continue;
    }
    if (next && session) {
      input.onNavigate?.(next);
      const status = await session.goto(chatPageUrl(target.chatsUrl, next, target.siteId));
      const at = input.now();
      lastGlobalReloadAt = at;
      reloadedAt.set(next, at);
      pageThread = next;
      if (status === 403 || status === 429) {
        blockedUntil = input.now() + input.onBlock(target.accountId, String(status));
        await shut();
      }
    }
    await input.sleep(200);
  }
  await shut();
}

async function pullSigned(input: {
  pullList?: (accountId: string, openThreadKeys: string[]) => Promise<boolean | { ok: boolean; waitMs?: number }>;
}, target: WatchTarget): Promise<{ ok: boolean; waitMs: number }> {
  if (!input.pullList) return { ok: false, waitMs: 0 };
  const keys = target.threads.map((thread) => thread.threadKey).filter((key) => key.length > 0);
  try {
    const value = await input.pullList(target.accountId, keys);
    if (typeof value === "boolean") return { ok: value, waitMs: 0 };
    return { ok: value.ok, waitMs: Math.max(0, value.waitMs ?? 0) };
  } catch {
    return { ok: false, waitMs: 0 };
  }
}

const chatReadArmed = new WeakMap<Page, Promise<void>>();

/** Una sola vez por página. Los goto siguientes no vuelven a registrar la ruta. */
export function blockChatRead(page: Page): Promise<void> {
  const armed = chatReadArmed.get(page);
  if (armed) return armed;
  const job = page.route("**/*", (route) => {
    if (isChatReadWrite(route.request().method(), route.request().url())) return route.abort();
    return route.continue();
  }).then(() => undefined);
  chatReadArmed.set(page, job);
  return job;
}

export function watchPage(page: Page, threadKey: () => string, accountUserId: () => string | null = () => null): WatchSession {
  return {
    async goto(url: string) {
      await blockChatRead(page);
      const same = page.url().split("?")[0] === url.split("?")[0];
      const pending = page.waitForResponse(
        (response) => classifyChatPath(response.url()) !== "other" && response.status() < 400,
        { timeout: 8_000 },
      ).catch(() => null);
      const response = same
        ? await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null)
        : await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
      await pending;
      return response?.status() ?? 0;
    },
    listen({ onMessages, onThreads, onUsers, onBlock }) {
      void blockChatRead(page);
      page.on("websocket", (socket) => {
        socket.on("framereceived", (frame) => {
          const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
          const key = threadKey();
          const parsed = parseLivePayload(text, key, key, accountUserId());
          if (parsed.messages.length) onMessages(parsed.messages);
        });
      });
      page.on("response", (response) => {
        const status = response.status();
        if (status === 403 || status === 429) onBlock(String(status));
        const kind = classifyChatPath(response.url());
        if (isUsersDirectoryUrl(response.url())) {
          void response.text().then((raw) => {
            if (raw.length > 1_500_000) return;
            const users = parseUsersDirectory(JSON.parse(raw) as unknown);
            if (users.length) onUsers?.(users);
          }).catch(() => undefined);
          return;
        }
        if (kind === "other") return;
        void response.text().then((raw) => {
          if (raw.length > 1_500_000) return;
          const body = JSON.parse(raw) as unknown;
          const key = threadKey();
          if (kind === "list") {
            const threads = parseChatList(body);
            if (threads.length) onThreads?.(threads);
          }
          const messages = kind === "list" ? parsePreviewMessages(body) : parseChatMessages(body, key, key);
          if (messages.length) onMessages(messages);
        }).catch(() => undefined);
      });
    },
    close: () => closeIfIdle(page),
  };
}

export async function openWatchContext(context: BrowserContext, threadKey: () => string, accountUserId: () => string | null = () => null): Promise<WatchSession> {
  const page = await openWorkPage(context);
  return watchPage(page, threadKey, accountUserId);
}
