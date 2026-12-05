import { useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type NotificationListItem } from "@/lib/of-notifications";
import { NOTIFICATION_TABS, TAB_LABEL, isOwnerOnlyKind, notesForCreator, noticesForOfTab, type NotificationCounts, type NotificationTab } from "@/lib/notifications";

export type NoteRow = NotificationListItem & { creatorId: string };

export function panelNotes(rows: NoteRow[] | null, creatorId: string | null, tab: NotificationTab): NoteRow[] {
  return noticesForOfTab(notesForCreator(rows ?? [], creatorId).filter((item) => !isOwnerOnlyKind(item.kind)), tab);
}

export function noteBadge(counts: NotificationCounts | null, tab: NotificationTab): string {
  const value = counts?.[tab];
  return value == null || value <= 0 ? "" : ` ${value}`;
}

export function NoteTabRow({
  filter,
  counts,
  onSelect,
}: {
  filter: NotificationTab;
  counts: NotificationCounts | null;
  onSelect: (id: NotificationTab) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = () => {
    const node = scroller.current;
    if (!node) return;
    setEdges({
      left: node.scrollLeft > 4,
      right: node.scrollLeft + node.clientWidth < node.scrollWidth - 4,
    });
  };
  useLayoutEffect(() => {
    measure();
  }, [counts]);
  const nudge = (direction: -1 | 1) => {
    scroller.current?.scrollBy({ left: direction * 180, behavior: "smooth" });
  };
  return (
    <div className="relative">
      {edges.left ? (
        <>
          <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-white to-transparent" />
          <button type="button" aria-label="Pestañas anteriores" className="absolute top-0 left-0 z-20 grid h-8 w-8 place-items-center text-[#3c4456]" onClick={() => nudge(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </button>
        </>
      ) : null}
      <div ref={scroller} onScroll={measure} className="flex gap-2 overflow-x-auto px-10 pb-3 [scrollbar-width:none]">
        {NOTIFICATION_TABS.map((id) => {
          const on = filter === id;
          return (
            <button key={id} type="button" onClick={() => onSelect(id)} className={`shrink-0 rounded-full px-3 py-1.5 text-sm whitespace-nowrap ${on ? "bg-[#e7f3ff] text-[#1890d4]" : "bg-[#f2f3f5] text-[#3c4456]"}`}>
              {TAB_LABEL[id]}{noteBadge(counts, id)}
            </button>
          );
        })}
      </div>
      {edges.right ? (
        <>
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-white to-transparent" />
          <button type="button" aria-label="Pestañas siguientes" className="absolute top-0 right-0 z-20 grid h-8 w-8 place-items-center text-[#3c4456]" onClick={() => nudge(1)}>
            <ChevronRight className="h-4 w-4" />
          </button>
        </>
      ) : null}
    </div>
  );
}
