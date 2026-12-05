import { useEffect, useState, useSyncExternalStore } from "react";
import { listCreatorNoticeBadges } from "@/lib/of-notifications";
import { mergeNoticeBadges, type NoticeBadgeMark } from "./notice-badges.ts";

export type { NoticeBadgeMark } from "./notice-badges.ts";
export { mergeNoticeBadges } from "./notice-badges.ts";

let localEpoch = 0;
const localMarks = new Map<string, NoticeBadgeMark>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Actualiza al momento el badge de una creadora (botón y columna) y gana a un sondeo en vuelo. */
export function setCreatorNoticeBadge(creatorId: string, unread: number | null): void {
  if (!creatorId) return;
  localEpoch += 1;
  localMarks.set(creatorId, { unread: unread != null && unread > 0 ? unread : 0, epoch: localEpoch });
  emit();
}

function subscribeBadgeMarks(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

function badgeMarkVersion(): number {
  return localEpoch;
}

/** No leídas de notificaciones, solo de las creadoras que se piden. */
export function useCreatorNoticeBadges(creatorIds: readonly string[]): Record<string, number> {
  const key = creatorIds.filter((id) => id && id !== "all").join("\0");
  const [snapshot, setSnapshot] = useState<{ rows: Array<{ creatorId: string; unread: number | null }>; started: number }>({
    rows: [],
    started: 0,
  });
  useSyncExternalStore(subscribeBadgeMarks, badgeMarkVersion, () => 0);
  useEffect(() => {
    const ids = key ? key.split("\0") : [];
    if (ids.length === 0) {
      setSnapshot({ rows: [], started: localEpoch });
      return;
    }
    let stop = false;
    const pull = () => {
      const started = localEpoch;
      void listCreatorNoticeBadges({ data: { creatorIds: ids } }).then((result) => {
        if (stop) return;
        setSnapshot({ rows: result.badges, started });
      }).catch(() => {
        if (!stop) setSnapshot({ rows: [], started });
      });
    };
    pull();
    const timer = window.setInterval(pull, 20_000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [key]);
  return mergeNoticeBadges(snapshot.rows, localMarks, snapshot.started);
}
