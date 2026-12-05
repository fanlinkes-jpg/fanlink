import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { cacheKeys } from "@/lib/cache-keys";
import { listChatFanCards } from "@/lib/of-sessions";
import { sessionErrorText } from "@/lib/use-creator-sessions";
import { fanThreadsForCards, type ChatFanCard } from "@/lib/chat-fan-cards";

const NO_FANS: ChatFanCard[] = [];

function threadsOf(signature: string) {
  return signature.split("\u001e").flatMap((item) => {
    const [creatorId, fanKey] = item.split("\u001f");
    if (!creatorId || !fanKey) return [];
    return [{ creatorId, fanKey }];
  });
}

/**
 * Pide solo los hilos visibles, en un lote. Cada ficha recibida se guarda en su clave por creadora y fan:
 * al volver se pintan las fichas guardadas mientras llega el lote nuevo (que siempre se pide).
 */
export function useChatFanCards(threads: ReadonlyArray<{ creatorId: string; fanKey: string | null }>) {
  const client = useQueryClient();
  const requested = fanThreadsForCards(threads);
  const signature = requested.map((thread) => `${thread.creatorId}\u001f${thread.fanKey}`).join("\u001e");

  const query = useQuery({
    queryKey: cacheKeys.fanCardsBatch(signature),
    enabled: signature.length > 0,
    staleTime: 0,
    gcTime: 60_000,
    refetchInterval: 15_000,
    // Mientras llega el lote de una lista nueva se queda el anterior; así no parpadea al desplazar.
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const result = await listChatFanCards({ data: { threads: threadsOf(signature) } });
      const updatedAt = Date.now();
      for (const fan of result.fans) client.setQueryData(cacheKeys.fanCard(fan.creatorId, fan.fanKey), fan, { updatedAt });
      return result.fans;
    },
  });

  const network = signature ? query.data : NO_FANS;
  const fans = network ?? (signature ? cachedFans(client, signature) : NO_FANS);
  const { refetch } = query;
  const refresh = useCallback(async () => {
    if (signature) await refetch({ cancelRefetch: false });
  }, [refetch, signature]);

  return { fans, error: query.error ? sessionErrorText(query.error) : null, refresh };
}

function cachedFans(client: ReturnType<typeof useQueryClient>, signature: string): ChatFanCard[] {
  const out: ChatFanCard[] = [];
  for (const thread of threadsOf(signature)) {
    const card = client.getQueryData<ChatFanCard>(cacheKeys.fanCard(thread.creatorId, thread.fanKey));
    if (card) out.push(card);
  }
  return out.length > 0 ? out : NO_FANS;
}
