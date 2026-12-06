import { domainMatches, isCookieUnexpired, type StorageCookie, type StorageStateFile } from "./storage-state.ts";

/**
 * Una sola fuente de sesión. Mientras el Chrome de la cuenta (vista nativa,
 * siempre-abierto o lectura) está abierto, OnlyFans puede rotar cookies como
 * `sess` con Set-Cookie en la pestaña. Las lecturas api2 salen de Node con el
 * JSON cifrado: si no se copian, siguen con la cookie vieja y reciben 401.
 * Aquí se toman las del navegador cuando son de la misma cuenta y con sesión.
 */
export type CookieSync =
  | { kind: "igual" }
  | { kind: "cambiadas"; state: StorageStateFile; names: string[] }
  | { kind: "pestana-sin-sesion" }
  | { kind: "otra-cuenta" };

const HOST = "onlyfans.com";

export function syncBrowserCookies(stored: StorageStateFile, live: readonly StorageCookie[], nowMs: number): CookieSync {
  const ours = (list: readonly StorageCookie[]) => list.filter((cookie) => domainMatches(cookie.domain, HOST) && isCookieUnexpired(cookie.expires, nowMs));
  const liveOf = ours(live);
  const storedOf = ours(stored.cookies);
  const storedId = storedOf.find((cookie) => cookie.name === "auth_id")?.value ?? "";
  const liveId = liveOf.find((cookie) => cookie.name === "auth_id")?.value ?? "";
  const liveSess = liveOf.find((cookie) => cookie.name === "sess")?.value ?? "";
  // La pestaña sin auth_id/sess (pantalla de login, invitado) nunca pisa la sesión guardada.
  if (!liveId || !liveSess) return { kind: "pestana-sin-sesion" };
  if (storedId && liveId !== storedId) return { kind: "otra-cuenta" };
  const key = (cookie: StorageCookie) => `${cookie.name}\n${cookie.domain.replace(/^\./, "").toLowerCase()}\n${cookie.path}`;
  const byKey = new Map(stored.cookies.map((cookie) => [key(cookie), cookie] as const));
  const changed = new Set<string>();
  for (const cookie of liveOf) {
    const before = byKey.get(key(cookie));
    if (before && before.value === cookie.value) continue;
    changed.add(cookie.name);
    byKey.set(key(cookie), { ...cookie });
  }
  if (changed.size === 0) return { kind: "igual" };
  return {
    kind: "cambiadas",
    state: { cookies: [...byKey.values()], origins: stored.origins },
    names: [...changed].sort(),
  };
}
