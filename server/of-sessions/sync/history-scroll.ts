import type { Page } from "playwright";
import { applyUserDirectory, isUsersDirectoryUrl, parseChatList, parseChatMessages, parseUsersDirectory, type ChatMessage, type ChatThread } from "./chats.ts";

/**
 * Sube el hilo nativo. No pide la API: espera el JSON que la página
 * dispara al hacer scroll.
 */
export async function captureOlderMessages(
  page: Page,
  input: { threadKey: string; fanKey: string | null; accountUserId: string | null; waitMs?: number },
): Promise<ChatMessage[]> {
  const payloads: string[] = [];
  const onResponse = (response: { url(): string; status(): number; text(): Promise<string> }) => {
    if (response.status() < 200 || response.status() >= 300) return;
    if (!isMessagePath(response.url())) return;
    void response.text().then((text) => {
      if (text.length <= 1_500_000) payloads.push(text);
    }).catch(() => undefined);
  };
  page.on("response", onResponse);
  try {
    const box = page.locator("[data-fanlink-history], .b-chat__messages, .b-chat__messages-list").first();
    const found = await box.waitFor({ timeout: 1_500 }).then(() => true).catch(() => false);
    if (!found) return [];
    await box.evaluate((node) => {
      if (node instanceof HTMLElement) node.scrollTop = 0;
    }).catch(() => undefined);
    const deadline = Date.now() + (input.waitMs ?? 4_000);
    while (Date.now() <= deadline) {
      const parsed = payloads.flatMap((payload) => parsePayload(payload, input));
      if (parsed.length > 0) return parsed;
      await delay(120);
    }
    return [];
  } finally {
    page.off("response", onResponse);
  }
}

export async function captureChatListPage(page: Page, accountUserId: string | null, waitMs = 4_000): Promise<ChatThread[]> {
  const payloads: string[] = [];
  // CDF-51: la web de OnlyFans pide la lista con skip_users=all y los nombres en /users/list.
  // Se escucha también esa respuesta (no se pide nada nuevo) para no guardar hilos como «Fan».
  const directories: string[] = [];
  const onResponse = (response: { url(): string; status(): number; text(): Promise<string> }) => {
    if (response.status() < 200 || response.status() >= 300) return;
    const url = response.url();
    const users = isUsersDirectoryUrl(url);
    if (!users && !isListPath(url)) return;
    void response.text().then((text) => {
      if (text.length <= 1_500_000) (users ? directories : payloads).push(text);
    }).catch(() => undefined);
  };
  page.on("response", onResponse);
  try {
    await page.locator("[data-fanlink-chats]").first().evaluate((node) => {
      if (node instanceof HTMLElement) node.scrollTop = node.scrollHeight;
    });
    const deadline = Date.now() + waitMs;
    while (Date.now() <= deadline) {
      const threads = payloads.flatMap((payload) => {
        try {
          return parseChatList(JSON.parse(payload) as unknown, accountUserId);
        } catch {
          return [];
        }
      });
      if (threads.length > 0) return await withDirectoryNames(threads, directories, Math.min(1_500, Math.max(0, deadline - Date.now())));
      await delay(120);
    }
    return [];
  } finally {
    page.off("response", onResponse);
  }
}

/** Espera un poco a /users/list si faltan nombres y los aplica sin pisar los que ya vienen. */
export async function withDirectoryNames(threads: ChatThread[], directories: readonly string[], waitMs: number): Promise<ChatThread[]> {
  const unnamed = () => threads.some((thread) => thread.fanKey && !thread.fanName && !thread.fanHandle);
  const deadline = Date.now() + waitMs;
  while (unnamed() && directories.length === 0 && Date.now() < deadline) await delay(120);
  if (directories.length === 0) return threads;
  const users = directories.flatMap((raw) => {
    try {
      return parseUsersDirectory(JSON.parse(raw) as unknown);
    } catch {
      return [];
    }
  });
  return users.length > 0 ? applyUserDirectory(threads, users) : threads;
}

function parsePayload(
  payload: string,
  input: { threadKey: string; fanKey: string | null; accountUserId: string | null },
): ChatMessage[] {
  try {
    return parseChatMessages(JSON.parse(payload) as unknown, input.threadKey, input.fanKey, input.accountUserId);
  } catch {
    return [];
  }
}

function isMessagePath(raw: string): boolean {
  try {
    const path = new URL(raw).pathname.toLowerCase();
    return path.includes("/api2/") && path.includes("/messages") && path.includes("/chat");
  } catch {
    return false;
  }
}

function isListPath(raw: string): boolean {
  try {
    const path = new URL(raw).pathname.toLowerCase();
    return path.endsWith("/chats") || path.endsWith("/chats/");
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
