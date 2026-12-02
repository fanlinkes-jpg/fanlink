/**
 * Producción (node .output/server/index.mjs): Nitro no expone su servidor
 * HTTP, así que se engancha en el primer listen(). Sin esto /api/live-view y
 * /api/login-view no tenían manejador de upgrade fuera de `vite dev` y la vista
 * en vivo no salía en el CRM. Corre antes de serve() porque useNitroApp()
 * carga los plugins primero. En desarrollo el plugin de Vite ya lo hace y el
 * WeakSet global evita el doble enganche.
 */
import { Server } from "node:http";
import { attachLiveView } from "../of-sessions/live/attach.ts";
import { errorLogText } from "../of-sessions/live/log-safe.ts";

export default function fanlinkLiveSocket(): void {
  const holder = globalThis as typeof globalThis & { __fanlinkListenPatched?: boolean };
  if (holder.__fanlinkListenPatched) return;
  holder.__fanlinkListenPatched = true;
  const listen = Server.prototype.listen;
  Server.prototype.listen = function patchedListen(this: Server, ...args: unknown[]) {
    try {
      attachLiveView(this);
      console.info("[fanlink:live] websocket=enganchado rutas=/api/live-view,/api/login-view");
    } catch (error) {
      console.error("[fanlink:live] websocket=error", errorLogText(error, 120, "enganche"));
    }
    return (listen as (...input: unknown[]) => Server).apply(this, args);
  } as typeof Server.prototype.listen;
}
