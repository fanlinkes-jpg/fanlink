import { CreatorMark } from "@/components/creator-mark";
import { PanelLeft } from "lucide-react";
import { cn } from "@/lib/cn";
import { creatorBadgeLabel } from "@/lib/creator-badge-label";
import type { CreatorChipBadge } from "@/lib/inbox-scope";

/** Columna de creadoras, al estilo de Operativa. El nombre se corta; los badges no. */
export function CreatorColumn({
  creators,
  creatorId,
  avatars,
  badges,
  onSelect,
  expanded = true,
  onToggle,
  onShowTip,
  onHideTip,
}: {
  creators: Array<{ id: string; name: string; hue: number }>;
  creatorId: string;
  avatars: Record<string, string | null>;
  badges: Record<string, CreatorChipBadge>;
  onSelect: (id: string) => void;
  expanded?: boolean;
  onToggle?: () => void;
  onShowTip?: (label: string, node: HTMLElement) => void;
  onHideTip?: () => void;
}) {
  const rows = creators.filter((creator) => creator.id && creator.id !== "all");
  function tipHandlers(label: string) {
    if (expanded || !onShowTip || !onHideTip) return {};
    return {
      onPointerEnter: (event: { currentTarget: HTMLElement }) => onShowTip(label, event.currentTarget),
      onPointerLeave: onHideTip,
      onFocus: (event: { currentTarget: HTMLElement }) => onShowTip(label, event.currentTarget),
      onBlur: onHideTip,
    };
  }
  return (
    <aside
      data-app-chrome
      data-creator-rail="shared"
      data-expanded={expanded ? "1" : "0"}
      className={cn(
        "flex h-full min-h-0 shrink-0 flex-col self-stretch pb-16 md:pb-0 border-r border-[#e6e8ee] bg-[#f7f8fa]",
        expanded ? "w-64" : "w-14 items-center",
      )}
      aria-label="Creadoras"
    >
      {expanded ? (
        <p className="px-3 py-3 text-xs font-semibold uppercase tracking-wide text-[#6d7585]">Creadoras</p>
      ) : (
        <span className="sr-only">Creadoras</span>
      )}
      <ul className={cn("min-h-0 flex-1 overflow-y-auto", expanded ? undefined : "flex w-full flex-col items-center gap-1 pt-3")}>
        {rows.map((creator) => {
          const badge = badges[creator.id];
          const messages = badge?.messages ?? 0;
          const notices = badge?.notices ?? 0;
          const active = creatorId === creator.id;
          if (!expanded) {
            const total = messages + notices;
            const badgeLabel = creatorBadgeLabel(messages, notices);
            return (
              <li key={creator.id} {...tipHandlers(creator.name)}>
                <button
                  type="button"
                  data-creator-row={creator.id}
                  aria-current={active ? "true" : undefined}
                  aria-label={total > 0 ? `${creator.name}, ${badgeLabel}` : creator.name}
                  onClick={() => onSelect(creator.id)}
                  className={cn(
                    "relative grid h-10 w-10 place-items-center rounded-xl transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                    active ? "bg-[#e7f3ff] ring-2 ring-primary/50" : "hover:bg-white",
                  )}
                >
                  <CreatorMark name={creator.name} hue={creator.hue} avatarUrl={avatars[creator.id]} size="md" />
                  {total > 0 ? (
                    <span
                      data-badge={messages > 0 ? "messages" : "notices"}
                      aria-label={badgeLabel}
                      className={cn(
                        "absolute -right-[6px] -top-[4px] grid h-4 min-w-4 place-items-center rounded-full px-[3px] text-[10px] font-bold leading-none text-white ring-2 ring-[#f7f8fa]",
                        messages > 0 ? "bg-danger" : "bg-[#1f9d55]",
                      )}
                    >
                      {total > 99 ? "99+" : total}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          }
          return (
            <li key={creator.id}>
              <button
                type="button"
                data-creator-row={creator.id}
                aria-current={active ? "true" : undefined}
                onClick={() => onSelect(creator.id)}
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${active ? "bg-[#e7f3ff] text-[#1d2433]" : "text-[#1d2433] hover:bg-white"}`}
              >
                <CreatorMark name={creator.name} hue={creator.hue} avatarUrl={avatars[creator.id]} size="md" />
                <span className="min-w-0 flex-1 truncate">{creator.name}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {messages > 0 ? (
                    <span data-badge="messages" className="min-w-7 shrink-0 rounded-full bg-danger px-1.5 text-center text-[10px] font-semibold tabular-nums leading-4 text-white" aria-label={`${messages} chats sin leer`}>{messages}</span>
                  ) : null}
                  {notices > 0 ? (
                    <span data-badge="notices" className="min-w-7 shrink-0 rounded-full bg-[#1f9d55] px-1.5 text-center text-[10px] font-semibold tabular-nums leading-4 text-white" aria-label={`${notices} notificaciones`}>{notices}</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {onToggle ? (
        <div className={cn("mt-auto flex shrink-0 flex-col border-t border-line pb-3 pt-2", expanded ? "px-2" : "w-full items-center px-2")}>
          <button
            type="button"
            aria-label={expanded ? "Plegar creadoras" : "Ampliar creadoras"}
            title={expanded ? "Plegar creadoras" : "Ampliar creadoras"}
            data-testid="creator-rail-toggle"
            onClick={onToggle}
            className="grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-raised hover:text-fg"
          >
            <PanelLeft className={cn("h-5 w-5", expanded ? undefined : "rotate-180")} />
          </button>
        </div>
      ) : null}
    </aside>
  );
}
