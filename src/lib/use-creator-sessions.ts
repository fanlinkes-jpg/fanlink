import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { canManageOfSessions } from "@/lib/access-policy";
import { creatorSessionsOptions } from "@/lib/cache-queries";
import { useCrm } from "@/lib/crm";
import { reconcileCreatorHandle } from "@/lib/creator-handle";
import {
  checkCreatorSession,
  connectCreatorSession,
  type ConnectCreatorInput,
  type CreatorSessionView,
} from "@/lib/of-sessions";
import { sessionsPollMs } from "@/lib/session-poll";
import { friendlyError } from "@/lib/user-error";

const NO_SESSIONS: CreatorSessionView[] = [];

export function useCreatorSessions() {
  // Una sola consulta compartida por todas las pantallas: al cambiar de pestaña no se vuelve a pedir
  // si es reciente, y con la pestaña oculta no se sondea (refetchIntervalInBackground: false).
  const query = useQuery({
    ...creatorSessionsOptions(),
    refetchInterval: (current) =>
      sessionsPollMs(current.state.data ?? NO_SESSIONS, typeof document === "undefined" || document.visibilityState === "visible") ?? false,
  });
  const sessions = query.data ?? NO_SESSIONS;
  const ready = query.data !== undefined || query.isFetched;
  // Un fallo de «Comprobar» se ve hasta que llega una lectura nueva del servidor, como antes.
  const [checkError, setCheckError] = useState<{ text: string; at: number } | null>(null);
  const error = checkError && checkError.at > query.dataUpdatedAt
    ? checkError.text
    : query.error ? sessionErrorText(query.error) : null;
  const { refetch } = query;

  const refresh = useCallback(async () => {
    await refetch({ cancelRefetch: false });
  }, [refetch]);

  const check = useCallback(
    async (creatorId: string) => {
      try {
        const view = await checkCreatorSession({ data: { creatorId } });
        await refresh();
        return view;
      } catch (err) {
        setCheckError({ text: sessionErrorText(err), at: Date.now() });
        return null;
      }
    },
    [refresh],
  );

  const connect = useCallback(
    async (input: ConnectCreatorInput) => {
      const view = await connectCreatorSession({ data: input });
      await refresh();
      return view;
    },
    [refresh],
  );

  const byCreator = new Map(
    sessions.map((session) => [session.creatorId, session]),
  );

  // El @ de la ficha es el username de OnlyFans de la sesión (identityHandle). Si la ficha tiene el de relleno
  // («@nueva») o ninguno, se sustituye por el real. Solo quien gestiona sesiones; un @ escrito a mano no se pisa.
  const creators = useCrm((state) => state.creators);
  const teamAccess = useCrm((state) => state.teamAccess);
  const updateCreator = useCrm((state) => state.updateCreator);
  // Solo con datos recién traídos del servidor: lo restaurado de disco no reescribe fichas.
  const fresh = query.isFetchedAfterMount && !query.isPlaceholderData;
  useEffect(() => {
    if (!fresh || !canManageOfSessions(teamAccess)) return;
    for (const creator of creators) {
      const next = reconcileCreatorHandle(creator.handle, sessions.find((item) => item.creatorId === creator.id)?.identityHandle);
      if (next !== creator.handle) updateCreator(creator.id, { handle: next });
    }
  }, [creators, sessions, teamAccess, updateCreator, fresh]);
  return { sessions, byCreator, ready, error, refresh, connect, check };
}

export function sessionErrorText(error: unknown): string {
  const message = readMessage(error);
  if (message === "Unauthorized" || message.includes("Unauthorized")) {
    return "Inicia sesión en Fanlink para ver las sesiones de OnlyFans. Esa entrada es del equipo, no la contraseña de la cuenta.";
  }
  return friendlyError(message, "No se ha podido leer el estado de la sesión");
}

function readMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "";
}
