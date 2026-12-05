import { queryOptions, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { cacheKeys } from "@/lib/cache-keys";
import { listCreatorNoticeBadges } from "@/lib/of-notifications";
import { listCreatorChats, listCreatorReads, listCreatorSessions, readThreadHistory } from "@/lib/of-sessions";

/**
 * Hilo abierto en Mensajes. La bandeja lo manda al servidor para traer sus mensajes recientes completos.
 * La respuesta es un superconjunto de la bandeja sin hilo, así que el contador del menú usa la misma consulta.
 */
export const chatOpenThread: { current: { creatorId: string; threadKey: string } | null } = { current: null };

/** Bandeja de chats: se pinta lo que haya y se revalida siempre (staleTime 0). */
export function chatsInboxOptions() {
  return queryOptions({
    queryKey: cacheKeys.chatsInbox(),
    queryFn: () => listCreatorChats({ data: { open: chatOpenThread.current } }),
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
}

export type ThreadPage = Awaited<ReturnType<typeof readThreadHistory>>;

/** Historial de un hilo: siempre al servidor; la respuesta queda en caché para pintar al volver. */
export function fetchThreadHistory(client: QueryClient, creatorId: string, threadKey: string): Promise<ThreadPage> {
  return client.fetchQuery({
    queryKey: cacheKeys.chatThread(creatorId, threadKey),
    queryFn: () => readThreadHistory({ data: { creatorId, threadKey } }),
    staleTime: 0,
  });
}

export function creatorSessionsOptions() {
  return queryOptions({
    queryKey: cacheKeys.creatorSessions(),
    queryFn: () => listCreatorSessions(),
    staleTime: 10_000,
    retry: false,
  });
}

export function creatorReadsOptions(scope: "dashboard" | "chat") {
  return queryOptions({
    queryKey: cacheKeys.creatorReads(scope),
    queryFn: () => listCreatorReads({ data: { scope } }),
    staleTime: 10_000,
    retry: false,
  });
}

export function noticeBadgesOptions(creatorIds: readonly string[]) {
  return queryOptions({
    queryKey: cacheKeys.noticeBadges(creatorIds),
    queryFn: () => listCreatorNoticeBadges({ data: { creatorIds: [...creatorIds] } }),
    staleTime: 10_000,
    retry: false,
  });
}

/** Lo que vino de disco y aún no se ha revalidado. La UI no lo trata como dato fresco. */
export function isRestored(data: unknown): boolean {
  return Boolean(data && typeof data === "object" && (data as { cacheRestored?: unknown }).cacheRestored === true);
}

const trailing = new Set<string>();

function waitIdle(client: QueryClient, queryKey: QueryKey): Promise<void> {
  return new Promise((resolve) => {
    const idle = () => client.getQueryState(queryKey)?.fetchStatus !== "fetching";
    if (idle()) {
      resolve();
      return;
    }
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (!idle()) return;
      unsubscribe();
      resolve();
    });
  });
}

/**
 * Pide de nuevo sin cancelar la petición en vuelo. Si ya hay una, se encola una sola más al terminar:
 * así un aviso del SSE durante una petición lenta nunca se pierde y tampoco se acumulan peticiones.
 */
export async function refetchLatest(client: QueryClient, queryKey: QueryKey): Promise<void> {
  const id = JSON.stringify(queryKey);
  if (client.getQueryState(queryKey)?.fetchStatus === "fetching") {
    if (trailing.has(id)) return;
    trailing.add(id);
    try {
      await waitIdle(client, queryKey);
    } finally {
      trailing.delete(id);
    }
  }
  await client.refetchQueries({ queryKey, exact: true }, { cancelRefetch: false });
}
