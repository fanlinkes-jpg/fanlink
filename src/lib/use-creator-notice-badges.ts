import { useQuery } from "@tanstack/react-query";
import { noticeBadgesOptions } from "@/lib/cache-queries";

type BadgeRows = { badges: Array<{ creatorId: string; unread: number | null }> };

const NONE: Record<string, number> = {};

function toBadges(result: BadgeRows): Record<string, number> {
  const next: Record<string, number> = {};
  for (const row of result.badges) {
    if (row.unread != null && row.unread > 0) next[row.creatorId] = row.unread;
  }
  return next;
}

/** No leídas de notificaciones, solo de las creadoras que se piden. Compartido entre componentes; solo memoria. */
export function useCreatorNoticeBadges(creatorIds: readonly string[]): Record<string, number> {
  const ids = creatorIds.filter((id) => id && id !== "all");
  const query = useQuery({
    ...noticeBadgesOptions(ids),
    enabled: ids.length > 0,
    refetchInterval: 20_000,
    select: toBadges,
  });
  if (ids.length === 0 || query.isError) return NONE;
  return query.data ?? NONE;
}
