import { initialOf } from "@/lib/initial";
import { cn } from "@/lib/cn";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, LogOut, UserRoundPlus } from "lucide-react";
import { Navigate } from "@tanstack/react-router";
import { GROK_PROVIDERS, authEnabled, signIn, signOut } from "./client";
import { hasGateSessionMarker } from "./gate-session-marker";
import { resolveSignInGateState } from "./sign-in-gate";
import { useCurrentUser, useCurrentUserState } from "./use-current-user";
import { DeviceCacheToggle } from "@/components/device-cache-toggle";
import { clearClientCache } from "@/lib/cache-runtime";
import { getQueryClient } from "@/lib/query-client";

const subscribeToNothing = () => () => {};
const noGateSessionOnServer = () => false;

/**
 * Auth state components — plain wrappers around `useCurrentUserState()`.
 *
 * With auth on, visitors are signed out until they authenticate — in the sandbox
 * live preview too, which does real sign-in. The shared dev user appears only
 * when auth is disabled (`VITE_AUTH_ENABLED=false`, the shipped default).
 * While the session is still resolving, gates that care about signed-out state
 * render nothing so there's no signed-out flash on hard reload.
 */

/** Where `RedirectToSignIn` sends signed-out visitors. Create this route. */
export const SIGN_IN_PATH = "/login";

/** Render children only when a user is present (real session, or the disabled-auth dev user). */
export function SignedIn({ children }: { children: ReactNode }) {
  const { user } = useCurrentUserState();
  return user ? <>{children}</> : null;
}

/**
 * Render children only once we KNOW the visitor is signed out (`isPending` has
 * cleared and there is no user). Hidden while the session is still loading.
 */
export function SignedOut({ children }: { children: ReactNode }) {
  const { user, isPending } = useCurrentUserState();
  if (isPending || user) return null;
  return <>{children}</>;
}

/**
 * Client-side redirect to the sign-in route (TanStack `<Navigate>` — NOT a full
 * `window.location` reload). A hard navigation re-bootstraps the SPA and re-runs
 * session loading, which feels like a second "Loading…" on /login.
 *
 * Guard routes by waiting out `isPending` first (see `use-current-user`), then
 * render this.
 */
export function RedirectToSignIn({ to = SIGN_IN_PATH }: { to?: string }) {
  return <Navigate to={to} />;
}

export function SignInGate({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const { user, isPending } = useCurrentUserState();
  const state = resolveSignInGateState({ isPending, hasUser: user !== null });
  if (state === "pending") return null;
  if (state === "signed_in") return <>{children}</>;
  return <>{fallback ?? <SignInButtons />}</>;
}

export function SignInButtons() {
  return (
    <div className="flex w-full max-w-sm flex-col gap-2">
      {GROK_PROVIDERS.map((p) => (
        <button
          key={p.providerId}
          type="button"
          onClick={() => signIn(p.providerId, { callbackURL: "/" })}
          className="w-full cursor-pointer rounded-md border border-neutral-300 px-4 py-2 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Continue with {p.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Chip de identidad del CRM (no de OnlyFans) y menú para cambiar de cuenta o
 * cerrar sesión. Detrás del gate no se ofrece salir: la siguiente petición
 * volvería a entrar sola. better-auth no tiene multi-sesión en esta app, así
 * que «Añadir/cambiar cuenta» cierra la sesión actual y abre el login.
 */
export function UserButton() {
  const user = useCurrentUser();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"switch" | "out" | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState({ top: 0, right: 0 });
  const gateSession = useSyncExternalStore(
    subscribeToNothing,
    hasGateSessionMarker,
    noGateSessionOnServer,
  );
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (!user) return null;
  const label = user.displayName ?? user.primaryEmail ?? "Cuenta";
  const canLeave = !gateSession;
  const isDevFallback = user.isDevFallback;
  const email = user.primaryEmail;

  function toggleMenu() {
    if (!open && triggerRef.current) {
      const box = triggerRef.current.getBoundingClientRect();
      setMenuPos({ top: box.bottom + 8, right: window.innerWidth - box.right });
    }
    setOpen((current) => !current);
  }

  function leave(kind: "switch" | "out") {
    setBusy(kind);
    const go = async () => {
      if (authEnabled && canLeave) {
        await signOut("/login");
        return;
      }
      if (!isDevFallback) {
        // Antes de salir: fuera la caché local de esta persona (memoria, disco y otras pestañas).
        await clearClientCache(getQueryClient());
        const response = await fetch("/api/staff-login", { method: "DELETE" });
        if (!response.ok) throw new Error("No se ha podido cerrar la sesión.");
      }
      window.location.assign("/login");
    };
    void go().catch(() => setBusy(null));
  }

  const menu =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Cuenta del CRM"
            data-testid="account-menu"
            style={{ top: menuPos.top, right: menuPos.right }}
            className="fixed z-[80] w-64 rounded-xl border border-line bg-surface p-1.5 shadow-[0_20px_40px_-24px_rgba(15,23,42,0.35)]"
          >
            <div className="px-3 py-2">
              <p className="truncate font-display text-sm font-semibold text-fg">{label}</p>
              {email ? <p className="truncate text-xs text-muted">{email}</p> : null}
            </div>
            <div className="mx-2 my-1 border-t border-line" />
            <DeviceCacheToggle />
            <div className="mx-2 my-1 border-t border-line" />
            {canLeave ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="account-switch"
                  disabled={Boolean(busy)}
                  onClick={() => leave("switch")}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-fg hover:bg-raised disabled:opacity-60"
                >
                  <UserRoundPlus className="h-4 w-4 shrink-0 text-muted" />
                  {busy === "switch" ? "Abriendo…" : "Añadir/cambiar cuenta"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="account-signout"
                  disabled={Boolean(busy)}
                  onClick={() => leave("out")}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-fg hover:bg-raised disabled:opacity-60"
                >
                  <LogOut className="h-4 w-4 shrink-0 text-muted" />
                  {busy === "out" ? "Saliendo…" : "Cerrar sesión"}
                </button>
              </>
            ) : (
              <p className="px-3 py-2 text-xs text-muted">Esta sesión no se puede cerrar aquí.</p>
            )}
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Cuenta del CRM"
        data-testid="account-menu-trigger"
        onClick={toggleMenu}
        className={cn(
          "flex items-center gap-2 rounded-xl px-1.5 py-0.5 text-fg hover:bg-raised",
          open && "bg-raised",
        )}
      >
        {user.profileImageUrl ? (
          <img src={user.profileImageUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
        ) : (
          <span className="grid h-8 w-8 place-items-center rounded-full bg-icon-bg text-sm font-medium text-primary-d">
            {initialOf(label)}
          </span>
        )}
        <span className="max-w-[10rem] truncate text-sm font-medium">{label}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted" />
      </button>
      {menu}
    </div>
  );
}
