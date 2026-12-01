/**
 * Cada cuánto se pide listCreatorSessions. Antes, cada 2 s siempre. Ahora:
 * 2 s solo mientras algo cambia (login en curso o pendiente), 15 s en calma y
 * nada con la pestaña oculta (al volver se pide al momento).
 */
export const SESSIONS_POLL_BUSY_MS = 2_000;
export const SESSIONS_POLL_IDLE_MS = 15_000;

export function sessionsPollMs(
  sessions: ReadonlyArray<{ loginInProgress: boolean; status: string }>,
  visible: boolean,
): number | null {
  if (!visible) return null;
  const busy = sessions.some((session) => session.loginInProgress || session.status === "pending_login");
  return busy ? SESSIONS_POLL_BUSY_MS : SESSIONS_POLL_IDLE_MS;
}
