/**
 * Enlace al escritorio del servidor (noVNC) para Conectar/Reconectar.
 * FANLINK_REMOTE_DESKTOP_URL, p. ej. http://localhost:6080/vnc.html?autoconnect=1&resize=scale
 * con un túnel SSH o Tailscale. Solo http(s). En el Mac no se define y no sale nada.
 */
export function remoteDesktopUrl(env: Record<string, string | undefined>): string | null {
  const raw = env.FANLINK_REMOTE_DESKTOP_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}
