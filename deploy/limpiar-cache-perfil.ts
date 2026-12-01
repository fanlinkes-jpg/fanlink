// MANUAL. Libera espacio de un perfil de Chrome borrando solo Default/Cache,
// Default/Code Cache y Default/GPUCache. No toca cookies, Local Storage,
// IndexedDB, Preferences ni Local State (ni la sesión ni la huella).
// Con la cuenta parada (creadora en pausa o la app parada): si el perfil tiene
// un Chrome vivo o un .fanlink-owner fresco, no hace nada y sale con 2.
//   docker compose exec -u pwuser app node --experimental-strip-types deploy/limpiar-cache-perfil.ts <id-de-cuenta>
// Nadie lo lanza solo: ni cron ni el arranque.
import path from "node:path";
import { cleanProfileCache } from "../server/of-sessions/sessions/profile-cache.ts";

const accountId = process.argv[2] ?? "";
if (!/^[A-Za-z0-9._-]{1,80}$/.test(accountId) || accountId.startsWith(".")) {
  console.error("[cache] uso: deploy/limpiar-cache-perfil.ts <id-de-cuenta>");
  process.exit(1);
}
const dataDir = path.resolve(process.env.FANLINK_DATA_DIR ?? path.join(process.cwd(), "data"));
const profile = path.join(dataDir, "profiles", accountId);
const result = await cleanProfileCache(profile);
if (result.status === "sin-perfil") {
  console.error(`[cache] perfil=${accountId} no existe en ${path.join(dataDir, "profiles")}`);
  process.exit(1);
}
if (result.status === "en-uso") {
  console.error(`[cache] perfil=${accountId} en-uso motivo=${result.reason}: pausa la creadora o para la app y vuelve a lanzarlo`);
  process.exit(2);
}
console.log(`[cache] perfil=${accountId} limpiado=${result.removed.join(",") || "nada"} liberado=${Math.round(result.freedBytes / 1024 / 1024)}MB`);
