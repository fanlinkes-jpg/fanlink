import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import { LIVE_MAX_PAYLOAD, liveOriginAllowed, liveUpgradeAllowed } from "./desk.ts";
import { acceptLiveSocket } from "./room.ts";
import { acceptLoginSocket } from "./login-view.ts";

/** Un solo enganche por servidor, aunque el módulo se cargue dos veces (Vite y Nitro). */
function attachedServers(): WeakSet<Server> {
  const holder = globalThis as typeof globalThis & { __fanlinkLiveAttached?: WeakSet<Server> };
  holder.__fanlinkLiveAttached ??= new WeakSet();
  return holder.__fanlinkLiveAttached;
}

/** El login embebido solo comprueba el origen; el pase llega en el primer mensaje. */
export function loginUpgradeAllowed(requestUrl: string, origin: string | undefined, host: string | undefined): boolean {
  let url: URL;
  try {
    url = new URL(requestUrl, "http://127.0.0.1");
  } catch {
    return false;
  }
  if (url.pathname !== "/api/login-view") return false;
  if (url.searchParams.has("ticket")) return false;
  return liveOriginAllowed(origin, host);
}

/**
 * Engancha los WebSocket de la vista en vivo (/api/live-view) y del login
 * embebido (/api/login-view). En desarrollo lo llama el plugin de Vite; en
 * producción, server/plugins/live-socket.ts al arrancar el servidor de Nitro.
 */
export function attachLiveView(server: Server): void {
  const attached = attachedServers();
  if (attached.has(server)) return;
  attached.add(server);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: LIVE_MAX_PAYLOAD });
  server.on("upgrade", (request, socket, head) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      return;
    }
    const host = request.headers.host;
    if (url.pathname === "/api/live-view") {
      if (!liveUpgradeAllowed(request.url ?? "/", request.headers.origin, host)) {
        socket.destroy();
        return;
      }
      sockets.handleUpgrade(request, socket, head, (ws) => {
        void acceptLiveSocket(ws).catch(() => {
          ws.close();
        });
      });
      return;
    }
    if (url.pathname === "/api/login-view") {
      if (!loginUpgradeAllowed(request.url ?? "/", request.headers.origin, host)) {
        socket.destroy();
        return;
      }
      sockets.handleUpgrade(request, socket, head, (ws) => {
        void acceptLoginSocket(ws, async () => {
          const { getOfSessionManager } = await import("../../../src/lib/of-sessions-runtime.server.ts");
          const manager = await getOfSessionManager();
          return {
            loginPage: (accountId) => manager.loginPageFor(accountId),
            loginRunning: (accountId) => manager.loginRunning(accountId),
            loginStored: async (accountId) =>
              (await manager.listAccounts()).some((item) => item.id === accountId && item.status === "active"),
          };
        }).catch(() => {
          ws.close();
        });
      });
    }
  });
}
