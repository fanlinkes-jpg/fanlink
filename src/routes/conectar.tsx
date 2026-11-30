import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { useCrm } from "@/lib/crm";
import { canManageOfSessions } from "@/lib/access-policy";
import { ConnectCreatorFlow } from "@/features/connect-creator-flow";
import {
  SESSION_STATUS_LABEL,
  sessionActionLabel,
  type SessionStatus,
} from "@/lib/of-sessions";
import { useCreatorSessions } from "@/lib/use-creator-sessions";

export const Route = createFileRoute("/conectar")({
  validateSearch: (search: Record<string, unknown>): { creadora?: string } => {
    const value = search.creadora;
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
      return {};
    return { creadora: value };
  },
  component: () => (
    <AppShell>
      <ConnectPage />
    </AppShell>
  ),
});

function ConnectPage() {
  const { creadora } = Route.useSearch();
  const creators = useCrm((s) => s.creators);
  const sessions = useCreatorSessions();
  const creator = creators.find((item) => item.id === creadora);
  const [viewing, setViewing] = useState(false);

  const teamAccess = useCrm((s) => s.teamAccess);
  const live = creator ? sessions.byCreator.get(creator.id) : undefined;
  const status: SessionStatus = live?.status ?? "pending_login";
  const showView = viewing;

  if (!canManageOfSessions(teamAccess)) {
    return (
      <div className="grid min-h-full place-items-center bg-bg p-6 text-fg">
        <p className="max-w-md text-sm text-muted">Solo la dueña o un admin pueden conectar OnlyFans.</p>
      </div>
    );
  }

  return (
    <div className="grid min-h-full place-items-center bg-bg p-6 text-fg">
      <div className={`w-full max-w-md rounded-lg border border-line bg-surface p-6 shadow-[0_20px_40px_-28px_rgba(15,23,42,0.25)]`}>
        <p className="font-display text-2xl font-semibold">Conectar OnlyFans</p>
        <p className="mt-2 text-sm text-muted">
          Inicia sesión en OnlyFans aquí mismo, con el captcha y el doble factor
          si te los pide. Fanlink no guarda tu contraseña.
        </p>
        <p className="mt-2 text-sm text-muted">
          Entrar en Fanlink es la sesión del equipo. No tiene nada que ver con
          la cuenta de OnlyFans.
        </p>

        {!creadora && <CreatorPicker creators={creators} />}

        {creadora && !creator && (
          <p className="mt-5 text-sm text-[#8a5a12]">
            No está esa creadora en la consola.
          </p>
        )}

        {creator && creator.platform !== "OnlyFans" && (
          <p className="mt-5 text-sm text-[#8a5a12]">
            {creator.name} está en {creator.platform}. Aquí solo se conecta
            OnlyFans.
          </p>
        )}

        {creator && creator.platform === "OnlyFans" && (
          <div className="mt-5 space-y-3">
            <p className="text-sm">
              <span className="font-medium">{creator.name}</span>
              <span className="text-muted"> · {creator.handle}</span>
            </p>
            <p>
              {live || (sessions.ready && !sessions.error) ? (
                <span
                  className={`rounded-full px-2 py-1 text-xs ${tone(status)}`}
                >
                  {SESSION_STATUS_LABEL[status]}
                </span>
              ) : sessions.ready ? (
                <span className="text-xs text-[#8a5a12]">
                  Sin datos de sesión
                </span>
              ) : (
                <span className="text-xs text-muted">
                  Cargando el estado…
                </span>
              )}
            </p>
            {showView && (
              <ConnectCreatorFlow
                mode="reconnect"
                creator={creator}
                onClose={() => {
                  setViewing(false);
                  void sessions.refresh?.();
                }}
              />
            )}
            <button
              type="button"
              onClick={() => setViewing(true)}
              disabled={showView}
              className="w-full rounded-xl bg-[#3b6cff] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-60"
            >
              {sessionActionLabel(status) === "Reconectar" ? "Reconectar" : "Conectar OnlyFans"}
            </button>
            {live?.lastError && !live.loginInProgress && (
              <p className="text-sm text-[#8a5a12]">{live.lastError}</p>
            )}
          </div>
        )}

        {sessions.error && (
          <p className="mt-3 text-sm text-[#8a5a12]">
            {sessions.error}
          </p>
        )}

        <Link
          to="/administrar"
          search={{ tab: "creadoras" }}
          className="mt-4 inline-block text-sm text-[#3b6cff]"
        >
          Volver a creadoras
        </Link>
      </div>
    </div>
  );
}

function CreatorPicker({
  creators,
}: {
  creators: Array<{
    id: string;
    name: string;
    platform: string;
    handle: string;
  }>;
}) {
  const onlyFans = creators.filter(
    (creator) => creator.platform === "OnlyFans",
  );
  if (onlyFans.length === 0) {
    return (
      <p className="mt-5 text-sm text-muted">
        Añade una creadora de OnlyFans en Administrar creadoras y vuelve para
        conectarla.
      </p>
    );
  }
  return (
    <ul className="mt-5 space-y-2">
      {onlyFans.map((creator) => (
        <li key={creator.id}>
          <Link
            to="/conectar"
            search={{ creadora: creator.id }}
            className="flex items-center justify-between rounded-xl border border-line px-3 py-2 text-sm hover:bg-bg"
          >
            <span>{creator.name}</span>
            <span className="text-muted">{creator.handle}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function tone(status: SessionStatus): string {
  switch (status) {
    case "active":
      return "bg-emerald-50 text-emerald-700";
    case "pending_login":
      return "bg-amber-50 text-amber-700";
    case "expired":
      return "bg-red-50 text-red-700";
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}
