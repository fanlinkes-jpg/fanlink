import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { chatsInboxOptions } from "@/lib/cache-queries";
import { chatUnreadTotal } from "@/lib/inbox-scope";
import type { CreatorChatList } from "@/lib/of-sessions";

/**
 * Chats sin leer de las creadoras que se piden, para el icono de Mensajes del menú. Usa la misma consulta
 * que la bandeja de Mensajes (una sola petición si las dos están montadas): no llama a OnlyFans.
 */
export function useChatUnreadTotal(creatorIds: readonly string[], enabled = true): number {
  const key = creatorIds.filter((id) => id && id !== "all").join("\0");
  const select = useCallback((list: CreatorChatList) => chatUnreadTotal({
    threads: list.threads.map((thread) => ({ creatorId: thread.creatorId, unread: thread.unread })),
    visibleIds: key ? key.split("\0") : [],
    ofChats: list.ofChatUnread ?? [],
  }), [key]);
  const query = useQuery({
    ...chatsInboxOptions(),
    enabled: enabled && key.length > 0,
    refetchInterval: 20_000,
    select,
  });
  if (!enabled || !key || query.isError) return 0;
  return query.data ?? 0;
}
