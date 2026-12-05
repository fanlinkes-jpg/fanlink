import { useQuery } from "@tanstack/react-query";
import { CreatorColumn } from "@/components/creator-tabs";
import { useCrm } from "@/lib/crm";
import { creatorChipBadges, readInboxCreator, resolveInboxCreator, writeInboxCreator } from "@/lib/inbox-scope";
import { chatsInboxOptions } from "@/lib/cache-queries";
import { useCreatorNoticeBadges } from "@/lib/use-creator-notice-badges";
import { useCreatorSessions } from "@/lib/use-creator-sessions";

/** La columna de creadoras, la misma en Operativa, Mensajes y Funciones. */
export function CreatorRail() {
  const creators = useCrm((s) => s.creators);
  const creatorId = useCrm((s) => s.creatorId);
  const setCreator = useCrm((s) => s.setCreator);
  const { sessions } = useCreatorSessions();
  const avatars = Object.fromEntries(sessions.map((session) => [session.creatorId, session.avatarUrl]));
  const ids = creators.map((creator) => creator.id);
  const creatorKey = ids.filter((id) => id && id !== "all").join("\0");
  const noticeBadges = useCreatorNoticeBadges(ids);
  // Misma consulta que la bandeja y el icono de Mensajes: una petición aunque estén los tres montados.
  const inbox = useQuery({ ...chatsInboxOptions(), enabled: creatorKey.length > 0, refetchInterval: 20_000 });
  const list = inbox.isError ? undefined : inbox.data;
  const threads = list?.threads.map((thread) => ({ creatorId: thread.creatorId, unread: thread.unread })) ?? [];
  const ofChats = list?.ofChatUnread ?? [];
  const remembered = typeof window === "undefined" ? null : readInboxCreator(window.localStorage);
  const selected = resolveInboxCreator({ requested: creatorId, creators, remembered }) ?? "";
  const badges = creatorChipBadges({
    threads,
    notices: Object.entries(noticeBadges).map(([id, unread]) => ({ creatorId: id, unread })),
    visibleIds: ids,
    ofChats,
  });
  return (
    <CreatorColumn
      creators={creators}
      creatorId={selected}
      avatars={avatars}
      badges={badges}
      onSelect={(id) => {
        writeInboxCreator(window.localStorage, id);
        setCreator(id);
      }}
    />
  );
}
