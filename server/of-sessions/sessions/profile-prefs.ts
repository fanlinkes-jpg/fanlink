import { readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export type CleanExit = "ya-limpio" | "corregido" | "sin-preferencias" | "ilegible";

/**
 * Chrome pone `profile.exit_type=Crashed` al arrancar y `Normal` al cerrar bien.
 * Si el contenedor se paró con Chrome abierto (SIGKILL tras el periodo de gracia),
 * el siguiente arranque enseña «¿Restaurar páginas? Chrome no se cerró
 * correctamente». Se marca la salida como limpia antes de lanzar: no añade
 * flags ni cambia la huella. Las pestañas de la sesión no se tocan.
 */
export async function markProfileCleanExit(userDataDir: string): Promise<CleanExit> {
  const file = path.join(userDataDir, "Default", "Preferences");
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return "sin-preferencias";
  }
  let prefs: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "ilegible";
    prefs = parsed as Record<string, unknown>;
  } catch {
    return "ilegible";
  }
  const profile = (prefs.profile && typeof prefs.profile === "object" && !Array.isArray(prefs.profile)
    ? prefs.profile
    : {}) as Record<string, unknown>;
  if (profile.exit_type === "Normal" && profile.exited_cleanly !== false) return "ya-limpio";
  profile.exit_type = "Normal";
  profile.exited_cleanly = true;
  prefs.profile = profile;
  const mode = (await stat(file)).mode & 0o777;
  const tmp = `${file}.fanlink-${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(prefs), { mode });
  await rename(tmp, file);
  return "corregido";
}
