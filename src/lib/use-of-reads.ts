import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { cacheKeys } from "@/lib/cache-keys";
import { creatorReadsOptions } from "@/lib/cache-queries";
import { setSyncInterval, syncCreatorRead, type CreatorReadView } from "@/lib/of-sessions";
import { sessionErrorText } from "@/lib/use-creator-sessions";

const NO_CREATORS: CreatorReadView[] = [];

/**
 * Lecturas de OnlyFans por creadora. Compartidas en memoria entre pantallas (una petición aunque haya
 * varios componentes); no se guardan en disco porque traen la lista completa de fans y transacciones.
 */
export function useOfReads(scope: "dashboard" | "chat" = "dashboard") {
  const client = useQueryClient();
  const query = useQuery({ ...creatorReadsOptions(scope), refetchInterval: 15_000 });
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ text: string; at: number } | null>(null);
  const result = query.data;
  const creators = result?.creators ?? NO_CREATORS;
  const error = actionError && actionError.at > query.dataUpdatedAt
    ? actionError.text
    : query.error ? sessionErrorText(query.error) : null;
  const { refetch } = query;

  const refresh = useCallback(async () => {
    await refetch({ cancelRefetch: false });
  }, [refetch]);

  const saveInterval = useCallback(async (minutes: number, chatMinutes: number) => {
    const saved = await setSyncInterval({ data: { minutes, chatMinutes } });
    // La respuesta del servidor es la verdad; se aplica en las dos vistas (panel y chat).
    for (const each of ["dashboard", "chat"] as const) {
      client.setQueryData(cacheKeys.creatorReads(each), (old: typeof result) =>
        old ? { ...old, intervalMin: saved.intervalMin, chatIntervalMin: saved.chatIntervalMin } : old);
    }
  }, [client]);

  const sync = useCallback(
    async (creatorId: string) => {
      setPendingId(creatorId);
      setActionError(null);
      try {
        await syncCreatorRead({ data: { creatorId } });
        await refresh();
      } catch (err) {
        setActionError({ text: sessionErrorText(err), at: Date.now() });
      } finally {
        setPendingId(null);
      }
    },
    [refresh],
  );

  const byCreator = new Map(creators.map((creator) => [creator.creatorId, creator]));
  return {
    creators,
    byCreator,
    role: result?.role ?? null,
    pendingId,
    intervalMin: result?.intervalMin ?? 30,
    chatIntervalMin: result?.chatIntervalMin ?? 2,
    runningCreatorIds: result?.runningCreatorIds ?? [],
    error,
    refresh,
    sync,
    saveInterval,
  };
}
