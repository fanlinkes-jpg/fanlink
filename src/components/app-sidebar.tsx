import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  MessagesSquare,
  PanelLeft,
  Settings,
  Shield,
  Sparkles,
  UserRound,
  Users,
} from "lucide-react";
import { FanlinkLogo } from "@/components/brand/FanlinkLogo";
import { DashboardMoneyIcon } from "@/components/icons/dashboard-money-icon";
import { cn } from "@/lib/cn";
import {
  FUNCTION_TABS,
  pathMatchesNavLink,
  visibleFunctionTabs,
  type FunctionTabId,
  type NavLink,
  type NavRole,
} from "@/lib/nav-config";
import { parseScreen, screenLabel, screensFor } from "@/lib/dashboard-config";
import type { TeamAccess } from "@/lib/access-policy";

const SIDEBAR_KEY = "fanlink.sidebar-expanded";

const BLOCK_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  dashboard: DashboardMoneyIcon,
  operativa: LayoutGrid,
  chat: MessagesSquare,
  "funciones-inteligentes": Sparkles,
  administrar: Users,
  creadoras: UserRound,
  empleados: Users,
  proxys: Shield,
  configuracion: Settings,
};

const MAIN_IDS = ["dashboard", "operativa", "chat", "funciones-inteligentes"] as const;
const REST_IDS = ["proxys"] as const;

const CREATOR_RAIL_KEY = "fanlink.creator-rail-expanded";

function readPanelExpanded(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : raw === "1";
  } catch {
    return fallback;
  }
}

export function readSidebarExpanded(): boolean {
  return readPanelExpanded(SIDEBAR_KEY, false);
}

/** Plegado/desplegado recordado en localStorage (solo "1"/"0", nunca datos sensibles). */
function usePanelExpanded(key: string, fallback: () => boolean): [boolean, () => void] {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setExpanded(readPanelExpanded(key, fallback()));
  }, [key]);
  const toggle = () => {
    setExpanded((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  return [expanded, toggle];
}

export function useSidebarExpanded(): [boolean, () => void] {
  return usePanelExpanded(SIDEBAR_KEY, () => false);
}

/** Columna de creadoras: mismo patrón que el menú. Sin preferencia guardada, desplegada en escritorio y plegada en móvil. */
export function useCreatorRailExpanded(): [boolean, () => void] {
  return usePanelExpanded(CREATOR_RAIL_KEY, () => window.matchMedia?.("(min-width: 768px)").matches ?? true);
}

/** Apartado del submenú: solo el activo va en azul con su marca en la línea vertical; el hover es un gris tenue y distinto. */
function subItemClass(on: boolean): string {
  return cn(
    "relative my-px rounded-lg px-3 py-1.5 text-left text-[14px] leading-5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
    on
      ? "bg-primary/10 font-semibold text-primary-d before:absolute before:-left-[9px] before:bottom-1.5 before:top-1.5 before:w-[2px] before:rounded-full before:bg-primary"
      : "font-normal text-muted hover:bg-raised/60 hover:text-fg",
  );
}

function miniItemClass(on: boolean): string {
  return cn(
    "grid h-7 w-10 place-items-center rounded-lg text-[11px] font-semibold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
    on ? "bg-primary/10 text-primary-d" : "text-muted hover:bg-raised/60 hover:text-fg",
  );
}

function OnlyFansMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <rect width="24" height="24" rx="6" fill="#00aff0" />
      <text x="12" y="16.5" textAnchor="middle" fill="#fff" fontSize="9" fontWeight="700" fontFamily="system-ui,sans-serif">
        OF
      </text>
    </svg>
  );
}

function UnreadBadge({ text, inline }: { text: string; inline?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#ff5a7a] px-1 text-[10px] font-bold leading-none text-white",
        inline ? "shrink-0" : "absolute -right-0.5 -top-0.5 ring-2 ring-surface",
      )}
    >
      {text}
    </span>
  );
}

function NavItem({
  expanded,
  active,
  icon: Icon,
  label,
  badge,
  trailing,
  onClick,
  href,
  children,
}: {
  expanded: boolean;
  active: boolean;
  icon: ComponentType<{ className?: string }>;
  label: string;
  badge?: string | null;
  trailing?: ReactNode;
  onClick?: () => void;
  href?: { to: string; search?: Record<string, string>; hash?: string };
  children?: ReactNode;
}) {
  const className = cn(
    "group relative flex w-full items-center rounded-xl text-left transition-colors",
    expanded ? "gap-3 px-3 py-[9px] text-[15px] leading-tight" : "h-10 w-10 justify-center",
    active ? "bg-raised font-medium text-fg" : "font-normal text-muted hover:bg-raised/70 hover:text-fg",
  );
  const inner = (
    <>
      <span className={cn("relative grid shrink-0 place-items-center", expanded ? "h-5 w-5" : "h-5 w-5")}>
        <Icon className="h-5 w-5" />
        {!expanded && badge ? <UnreadBadge text={badge} /> : null}
      </span>
      {expanded ? (
        <>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {badge ? <UnreadBadge text={badge} inline /> : null}
          {trailing}
        </>
      ) : null}
    </>
  );
  if (href) {
    return (
      <div>
        <Link
          to={href.to as never}
          search={(href.search ?? {}) as never}
          hash={href.hash}
          onClick={onClick}
          aria-label={badge ? `${label}, ${badge} sin leer` : label}
          aria-current={active ? "page" : undefined}
          className={className}
        >
          {inner}
        </Link>
        {children}
      </div>
    );
  }
  return (
    <div>
      <button type="button" onClick={onClick} aria-current={active ? "page" : undefined} className={className}>
        {inner}
      </button>
      {children}
    </div>
  );
}

export function AppSidebar({
  expanded,
  onToggle,
  path,
  blocks,
  chatBubble,
  teamAccess,
  navRole,
  onShowTip,
  onHideTip,
}: {
  expanded: boolean;
  onToggle: () => void;
  path: string;
  blocks: NavLink[];
  chatBubble: string | null;
  teamAccess: { role: "owner" | "member"; perms: string[] } | null;
  navRole: NavRole | null;
  onShowTip: (label: string, node: HTMLElement) => void;
  onHideTip: () => void;
}) {
  const navigate = useNavigate();
  const hash = useRouterState({ select: (s) => s.location.hash.replace(/^#/, "") });
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const currentScreen = parseScreen(hash || "resumen");
  const currentFnTab = (typeof search.tab === "string" ? search.tab : "masivos") as FunctionTabId;
  const adminTab = search.tab === "empleados" || search.tab === "chatters" || search.tab === "equipos" ? "empleados" : "creadoras";
  const dashScreens = screensFor(teamAccess);
  const fnTabs = visibleFunctionTabs(navRole, teamAccess as TeamAccess | null);
  const [openMenus, setOpenMenus] = useState<Record<string, boolean>>({});
  const dashMenu = expanded && (openMenus.dashboard ?? path === "/");
  const fnMenu = expanded && (openMenus.funciones ?? path.startsWith("/funciones"));

  function tipHandlers(label: string) {
    if (expanded) return {};
    return {
      onPointerEnter: (event: { currentTarget: HTMLElement }) => onShowTip(label, event.currentTarget),
      onPointerLeave: onHideTip,
      onFocus: (event: { currentTarget: HTMLElement }) => onShowTip(label, event.currentTarget),
      onBlur: onHideTip,
    };
  }

  function toggleMenu(id: string, fallback: boolean) {
    setOpenMenus((current) => ({ ...current, [id]: !(current[id] ?? fallback) }));
  }

  const byId = new Map(blocks.map((item) => [item.id, item]));
  const main = MAIN_IDS.map((id) => byId.get(id)).filter((item): item is NavLink => Boolean(item));
  const rest = REST_IDS.map((id) => byId.get(id)).filter((item): item is NavLink => Boolean(item));
  const configuracion = byId.get("configuracion");
  const hasAdmin = blocks.some((item) => item.id === "administrar");

  return (
    <aside
      data-testid="app-sidebar"
      data-expanded={expanded ? "1" : "0"}
      className={cn(
        "relative z-50 hidden shrink-0 flex-col border-r border-line bg-surface md:flex",
        expanded ? "w-[260px]" : "w-14 items-center",
      )}
    >
      <div className={cn("flex shrink-0 items-center", expanded ? "gap-2 px-3 pt-4 pb-2" : "flex-col px-0 pt-3")}>
        {expanded ? (
          <FanlinkLogo wordmark className="min-w-0 flex-1 text-[17px] text-fg" markClassName="h-8 w-8" />
        ) : (
          <FanlinkLogo className="mb-1" markClassName="h-8 w-8" />
        )}
      </div>

      {expanded ? (
        <div className="px-3 pb-3 pt-1">
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-full bg-raised px-3 py-2 text-left text-[13px] font-medium text-fg"
            aria-label="Plataforma OnlyFans"
          >
            <OnlyFansMark className="h-5 w-5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">OnlyFans</span>
            <ChevronDown className="h-4 w-4 text-muted" />
          </button>
        </div>
      ) : null}

      <nav className={cn("flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto", expanded ? "px-2" : "items-center px-2")}>
        {main.map((block) => {
          const Icon = BLOCK_ICONS[block.id] ?? LayoutGrid;
          const active = pathMatchesNavLink(path, block);
          const badge = block.id === "chat" ? chatBubble : null;
          const hasDashKids = block.id === "dashboard" && dashScreens.length > 0;
          const hasFnKids = block.id === "funciones-inteligentes" && fnTabs.length > 0;
          const kidsOpen = block.id === "dashboard" ? dashMenu : block.id === "funciones-inteligentes" ? fnMenu : false;
          const href = { to: block.to, search: block.search };
          return (
            <div key={block.id} {...tipHandlers(block.label)}>
              <NavItem
                expanded={expanded}
                active={active}
                icon={Icon}
                label={block.label}
                badge={badge}
                href={href}
                trailing={
                  expanded && (hasDashKids || hasFnKids) ? (
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={kidsOpen ? "Cerrar submenú" : "Abrir submenú"}
                      className="grid h-6 w-6 place-items-center rounded-md text-muted hover:bg-white hover:text-fg"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (block.id === "dashboard") toggleMenu("dashboard", path === "/");
                        if (block.id === "funciones-inteligentes") toggleMenu("funciones", path.startsWith("/funciones"));
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          event.stopPropagation();
                          if (block.id === "dashboard") toggleMenu("dashboard", path === "/");
                          if (block.id === "funciones-inteligentes") toggleMenu("funciones", path.startsWith("/funciones"));
                        }
                      }}
                    >
                      {kidsOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </span>
                  ) : null
                }
              >
                {!expanded && hasDashKids && path === "/" ? (
                  <div className="mt-0.5 flex flex-col items-center gap-0.5" data-testid="sidebar-dash-mini">
                    {dashScreens.map((id) => {
                      const on = currentScreen === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-label={screenLabel(id)}
                          aria-current={on ? "page" : undefined}
                          {...tipHandlers(screenLabel(id))}
                          onClick={() => void navigate({ to: "/", hash: id })}
                          className={cn(
                            miniItemClass(on),
                          )}
                        >
                          {screenLabel(id).slice(0, 2)}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {expanded && hasDashKids && kidsOpen ? (
                  <div className="mb-1 ml-5 flex flex-col gap-px border-l border-line pl-2">
                    {dashScreens.map((id) => {
                      const on = path === "/" && currentScreen === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-current={on ? "page" : undefined}
                          onClick={() => void navigate({ to: "/", hash: id })}
                          className={cn(
                            subItemClass(on),
                          )}
                        >
                          {screenLabel(id)}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {expanded && hasFnKids && kidsOpen ? (
                  <div className="mb-1 ml-5 flex flex-col gap-px border-l border-line pl-2">
                    {FUNCTION_TABS.filter((item) => fnTabs.includes(item.id)).map((item) => {
                      const on = path.startsWith("/funciones") && currentFnTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => void navigate({ to: "/funciones", search: { tab: item.id } })}
                          className={cn(
                            subItemClass(on),
                          )}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </NavItem>
            </div>
          );
        })}

        {hasAdmin || rest.length > 0 ? <div className={cn("my-2 border-t border-line", expanded ? "mx-2" : "w-8")} /> : null}

        {hasAdmin ? (
          <>
            <div {...tipHandlers("Creadoras")}>
              <NavItem
                expanded={expanded}
                active={path.startsWith("/administrar") && adminTab === "creadoras"}
                icon={UserRound}
                label="Creadoras"
                href={{ to: "/administrar", search: { tab: "creadoras" } }}
              />
            </div>
            <div {...tipHandlers("Empleados")}>
              <NavItem
                expanded={expanded}
                active={path.startsWith("/administrar") && adminTab === "empleados"}
                icon={Users}
                label="Empleados"
                href={{ to: "/administrar", search: { tab: "empleados" } }}
              />
            </div>
          </>
        ) : null}

        {rest.map((block) => {
          const Icon = BLOCK_ICONS[block.id] ?? LayoutGrid;
          return (
            <div key={block.id} {...tipHandlers(block.label)}>
              <NavItem
                expanded={expanded}
                active={pathMatchesNavLink(path, block)}
                icon={Icon}
                label={block.label}
                href={{ to: block.to, search: block.search }}
              />
            </div>
          );
        })}
      </nav>

      <div
        className={cn(
          "mt-auto flex shrink-0 flex-col gap-0.5 border-t border-line",
          expanded ? "px-2 pb-3 pt-2" : "items-center px-2 pb-3 pt-2",
        )}
      >
        {configuracion ? (
          <div {...tipHandlers(configuracion.label)}>
            <NavItem
              expanded={expanded}
              active={pathMatchesNavLink(path, configuracion)}
              icon={Settings}
              label={configuracion.label}
              href={{ to: configuracion.to, search: configuracion.search }}
            />
          </div>
        ) : null}
        <button
          type="button"
          aria-label={expanded ? "Cerrar menú" : "Ampliar menú"}
          title={expanded ? "Cerrar menú" : "Ampliar menú"}
          data-testid="sidebar-toggle"
          onClick={onToggle}
          className="grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-raised hover:text-fg"
        >
          <PanelLeft className={cn("h-5 w-5", expanded ? undefined : "rotate-180")} />
        </button>
      </div>
    </aside>
  );
}
