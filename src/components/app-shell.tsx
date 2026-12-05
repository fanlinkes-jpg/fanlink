import { ClientOnly, Link, useMatches, useRouterState } from "@tanstack/react-router";
import { unreadBubbleText, readInboxCreator, resolveInboxCreator, showsCreatorRail, writeInboxCreator } from "@/lib/inbox-scope";
import { CreatorRail } from "@/components/creator-rail";
import { bindUiUser, setSfwEnabled, useSfw } from "@/lib/ui-prefs";
import { TranslateControl } from "@/features/translate-ui";
import { useEffect, useState, type ComponentType, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Home,
  LayoutGrid,
  Menu,
  MessagesSquare,
  Settings,
  Shield,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { DashboardMoneyIcon } from "@/components/icons/dashboard-money-icon";
import { AppSidebar, useSidebarExpanded } from "@/components/app-sidebar";
import { Toaster } from "sonner";
import { LiveAlerts } from "@/features/live-alerts";
import { FanlinkLogo } from "@/components/brand/FanlinkLogo";
import { cn } from "@/lib/cn";
import { useCrm } from "@/lib/crm";
import {
  canAccessPath,
  navRoleFromAccess,
  visibleNavBlocks,
  type NavLink,
} from "@/lib/nav-config";
import { useChatUnreadTotal } from "@/lib/use-chat-unread-total";
import { SessionSync } from "@/components/session-sync";
import { UserButton } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { installChatSendTransport } from "@/lib/chat-send-bind";
import { chatSendSession } from "@/lib/chat-send-session";

const BLOCK_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  dashboard: DashboardMoneyIcon,
  operativa: LayoutGrid,
  chat: MessagesSquare,
  "funciones-inteligentes": Sparkles,
  administrar: Users,
  proxys: Shield,
  configuracion: Settings,
};

function NavRouteLink({
  item,
  className,
  onClick,
  children,
  ...rest
}: {
  item: NavLink;
  className?: string;
  onClick?: () => void;
  onPointerEnter?: (event: PointerEvent<HTMLAnchorElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLAnchorElement>) => void;
  onFocus?: (event: FocusEvent<HTMLAnchorElement>) => void;
  onBlur?: (event: FocusEvent<HTMLAnchorElement>) => void;
  "aria-label"?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={item.to as never}
      params={(item.params ?? {}) as never}
      search={(item.search ?? {}) as never}
      onClick={onClick}
      className={className}
      {...rest}
    >
      {children}
    </Link>
  );
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** La pantalla ocupa todo el alto sin scroll propio del shell (chat, notificaciones). */
    shellBleed?: boolean;
  }
}

export function Splash() {
  return (
    <div className="grid h-dvh place-items-center bg-bg text-fg">
      <div className="text-center">
        <FanlinkLogo wordmark className="text-lg" markClassName="h-10 w-10" />
        <p className="mt-2 text-sm text-muted">Cargando operación…</p>
      </div>
    </div>
  );
}

function ShellInner({ children }: { children: ReactNode }) {
  const [mobile, setMobile] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const bleed = useMatches({ select: (matches) => matches.some((match) => match.staticData?.shellBleed === true) });
  // El shell ya no se desmonta al navegar: el menú del móvil se cierra al cambiar de sección (también con «atrás»).
  useEffect(() => {
    setMobile(false);
  }, [path]);
  const creators = useCrm((s) => s.creators);
  const creatorId = useCrm((s) => s.creatorId);
  const setCreator = useCrm((s) => s.setCreator);
  const workspaceReady = useCrm((s) => s.workspaceReady);
  const workspaceNotice = useCrm((s) => s.workspaceNotice);
  const teamAccess = useCrm((s) => s.teamAccess);
  const { user, isPending } = useCurrentUserState();
  useEffect(() => {
    installChatSendTransport();
  }, []);
  useEffect(() => {
    chatSendSession.bindUser(user?.id ?? null, { pending: isPending });
    bindUiUser(user?.id ?? null);
  }, [user?.id, isPending]);

  const creatorRail = showsCreatorRail(path);
  const rememberedCreator = typeof window === "undefined" ? null : readInboxCreator(window.localStorage);
  const resolvedCreator = resolveInboxCreator({ requested: creatorId, creators, remembered: rememberedCreator });
  useEffect(() => {
    if (!creatorRail || !resolvedCreator) return;
    writeInboxCreator(window.localStorage, resolvedCreator);
    if (resolvedCreator !== creatorId) setCreator(resolvedCreator);
  }, [creatorRail, resolvedCreator, creatorId, setCreator]);
  const navRole = navRoleFromAccess(teamAccess);
  const blocks = visibleNavBlocks(navRole, teamAccess);
  const currentOk = canAccessPath(path, navRole, teamAccess);

  return (
    <>
      <SessionSync />
      {!workspaceReady || !teamAccess ? (
        <Splash />
      ) : (
        <ShellFrame
          bleed={bleed}
          mobile={mobile}
          setMobile={setMobile}
          path={path}
          creatorRail={creatorRail}
          workspaceNotice={workspaceNotice}
          teamAccess={teamAccess}
          blocks={blocks}
          currentOk={currentOk}
        >
          {children}
        </ShellFrame>
      )}
    </>
  );
}

function HeaderTools({ devMode, displayName }: { devMode: boolean; displayName: string }) {
  const sfw = useSfw();
  const localHint = "Modo local de un solo operador. Solo vale en localhost y no aísla a un equipo.";
  return (
    <div className="flex shrink-0 items-center gap-2">
      <LiveAlerts />
      <TranslateControl />
      <button
        type="button"
        role="switch"
        aria-checked={sfw}
        aria-label="SFW"
        onClick={() => setSfwEnabled(!sfw)}
        className={cn("h-8 rounded-lg px-2 font-display text-xs font-semibold", sfw ? "bg-success text-white" : "bg-raised text-muted hover:text-fg")}
      >
        SFW
      </button>
      <div title={devMode ? localHint : displayName}>
        <UserButton />
      </div>
    </div>
  );
}

type SidebarTip = { label: string; left: number; top: number };

/**
 * Tooltip de la barra lateral. Va en un portal sobre `body`, con position fixed y z-index alto: ni el overflow de un
 * contenedor ni el z-index del contenido lo recortan o tapan, y no depende de `:hover` de CSS (que Tailwind 4 solo
 * activa con `(hover: hover)`). Aparece con un fundido de 150 ms.
 */
function SidebarTooltip({ tip }: { tip: SidebarTip | null }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!tip) {
      setShown(false);
      return;
    }
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [tip?.label, tip?.top]);
  if (!tip || typeof document === "undefined") return null;
  return createPortal(
    <div
      role="tooltip"
      data-sidebar-tooltip
      style={{ position: "fixed", left: tip.left, top: tip.top, transform: "translateY(-50%)" }}
      className={cn(
        "pointer-events-none z-[1000] whitespace-nowrap rounded-md bg-[#1d2433] px-2.5 py-1.5 text-xs font-medium text-white shadow-lg transition-opacity duration-150",
        shown ? "opacity-100" : "opacity-0",
      )}
    >
      {tip.label}
    </div>,
    document.body,
  );
}

/** Burbuja roja con los chats sin leer. Sin número no se pinta. */
function UnreadBubble({ text, inline }: { text: string; inline?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#ff5a7a] px-1 text-[10px] font-bold leading-none text-white ring-2 ring-surface",
        inline ? "shrink-0" : "absolute -right-0.5 -top-0.5",
      )}
    >
      {text}
    </span>
  );
}

function ShellFrame({
  children,
  bleed,
  mobile,
  setMobile,
  path,
  creatorRail,
  workspaceNotice,
  teamAccess,
  blocks,
  currentOk,
}: {
  children: ReactNode;
  bleed?: boolean;
  mobile: boolean;
  setMobile: (value: boolean) => void;
  path: string;
  creatorRail: boolean;
  workspaceNotice: string | null;
  teamAccess: { displayName: string; devMode: boolean; role: "owner" | "member"; perms: string[] };
  blocks: NavLink[];
  currentOk: boolean;
}) {
  const creators = useCrm((s) => s.creators);
  const hasChat = blocks.some((block) => block.id === "chat");
  const chatUnread = useChatUnreadTotal(creators.map((creator) => creator.id), hasChat);
  const chatBubble = unreadBubbleText(chatUnread);
  const [tip, setTip] = useState<SidebarTip | null>(null);
  const showTip = (label: string, node: HTMLElement) => {
    const box = node.getBoundingClientRect();
    setTip({ label, left: box.right + 8, top: box.top + box.height / 2 });
  };
  const hideTip = () => setTip(null);
  const [expanded, toggleSidebar] = useSidebarExpanded();

  return (
    <div className="flex h-dvh max-h-dvh min-h-0 overflow-hidden bg-bg text-fg">
      <AppSidebar
        expanded={expanded}
        onToggle={toggleSidebar}
        path={path}
        blocks={blocks}
        chatBubble={chatBubble}
        teamAccess={teamAccess}
        navRole={navRoleFromAccess(teamAccess)}
        onShowTip={showTip}
        onHideTip={hideTip}
      />

      <SidebarTooltip tip={tip} />

      {mobile && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button className="absolute inset-0 bg-black/30" aria-label="Cerrar menú" onClick={() => setMobile(false)} />
          <div className="absolute inset-y-0 left-0 w-[22rem] overflow-auto bg-bg p-3 shadow-xl">
            <div className="mb-2 flex items-center justify-between">
              <FanlinkLogo wordmark className="text-sm text-fg" markClassName="h-7 w-7" />
              <button onClick={() => setMobile(false)} aria-label="Cerrar"><X className="h-4 w-4" /></button>
            </div>
            {blocks.map((block) => {
              const Icon = BLOCK_ICONS[block.id] ?? LayoutGrid;
              return (
                <NavRouteLink
                  key={block.id}
                  item={block}
                  onClick={() => setMobile(false)}
                  className="mb-1 flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2"
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-icon-bg text-primary">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-sm font-semibold leading-tight text-fg">{block.label}</span>
                    <span className="block text-xs text-muted">{block.hint}</span>
                  </span>
                  {block.id === "chat" && chatBubble ? <UnreadBubble text={chatBubble} inline /> : null}
                </NavRouteLink>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex min-h-[72px] shrink-0 items-center gap-3 border-b border-line bg-[rgba(255,255,255,0.9)] px-4 py-2 text-fg backdrop-blur-[14px]">
          <button className="rounded-md p-2 md:hidden" onClick={() => setMobile(true)} aria-label="Abrir menú">
            <Menu className="h-4 w-4" />
          </button>
          <span className="min-w-0 flex-1" />
          <HeaderTools devMode={teamAccess.devMode} displayName={teamAccess.displayName} />
        </header>
        <main
          data-scroll-restoration-id="app-main"
          className={cn("flex min-h-0 flex-1", creatorRail ? "overflow-hidden" : bleed ? "flex-col overflow-hidden" : "flex-col overflow-auto pb-16 md:pb-0")}>
          {creatorRail ? <CreatorRail /> : null}
          <div
            data-scroll-restoration-id="app-content"
            className={cn("flex min-h-0 min-w-0 flex-1 flex-col", creatorRail && !bleed ? "overflow-auto pb-16 md:pb-0" : undefined)}
          >
            {workspaceNotice && <p className="shrink-0 bg-amber-50 px-4 py-2 text-xs text-amber-800">{workspaceNotice}</p>}
            <div className={bleed ? "relative min-h-0 flex-1 overflow-hidden" : creatorRail ? "min-h-0" : "shrink-0"}>
              {currentOk ? children : (
                <div className="grid h-full place-items-center p-6 text-center">
                  <p className="text-sm text-muted">{teamAccess.displayName} no tiene acceso a esta sección.</p>
                </div>
              )}
            </div>
          </div>
        </main>
        <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface md:hidden">
          <Link to="/" className="flex flex-1 flex-col items-center py-2 text-xs text-muted"><Home className="h-4 w-4" />Dashboard</Link>
          <Link to="/mensajes" className="flex flex-1 flex-col items-center py-2 text-xs text-muted"><MessagesSquare className="h-4 w-4" />Chat</Link>
          {blocks.some((block) => block.id === "funciones-inteligentes") ? (
            <Link to="/funciones" search={{ tab: "masivos" }} className="flex flex-1 flex-col items-center py-2 text-xs text-muted"><Sparkles className="h-4 w-4" />Funciones</Link>
          ) : null}
          <button className="flex flex-1 flex-col items-center py-2 text-xs text-muted" onClick={() => setMobile(true)}><Menu className="h-4 w-4" />Más</button>
        </nav>
      </div>
      <Toaster theme="light" />
    </div>
  );
}

/**
 * Se monta una sola vez en el layout `/_app` (src/routes/_app.tsx) y sobrevive a la navegación. Que una pantalla
 * ocupe todo el alto se declara en su ruta con `staticData: { shellBleed: true }`.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <ClientOnly fallback={<Splash />}>
      <ShellInner>{children}</ShellInner>
    </ClientOnly>
  );
}
