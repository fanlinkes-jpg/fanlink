import { createShortMemo } from "./short-memo.ts";

/** Lo que tarda en repetirse la lectura completa de la bandeja. 0 la apaga (FANLINK_CHAT_VIEW_MEMO_MS). */
export function chatViewMemoMs(env: NodeJS.ProcessEnv = process.env, testing = process.execArgv.includes("--test")): number {
  const raw = env.FANLINK_CHAT_VIEW_MEMO_MS?.trim();
  if (raw) {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) return Math.min(10_000, Math.floor(value));
  }
  return testing ? 0 : 1_500;
}

/** La bandeja de una creadora, ya montada. Una sola carga a la vez por clave; una escritura la invalida. */
export const chatViewMemo = createShortMemo<unknown>({ ttlMs: chatViewMemoMs() });

export function invalidateChatViews(): void {
  chatViewMemo.invalidate();
}

/**
 * Escrituras que cambian lo que ve la bandeja. Las del volcado de lectura (saveChatRead) avisan solas
 * y solo si cambió algo: llevan la marca CHAT_READ_MARK para no invalidar en cada lectura sin cambios.
 */
const CHAT_WRITE = /^\s*(insert\s+into|update|delete\s+from)\s+(of_chat_(thread|message|outbound|send_claim)|of_fan_note|of_fan_flag|of_fan_profile)\b/i;

export function isChatWrite(text: string): boolean {
  return CHAT_WRITE.test(text) && !text.includes("/*chat-read*/");
}

export const CHAT_READ_MARK = "/*chat-read*/";
