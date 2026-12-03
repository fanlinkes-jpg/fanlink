import { sendFlagEnabled } from "../send/gate.ts";
import { BROWSER_FINGERPRINT, DISPLAY_SIZE } from "../sessions/browser-factory.ts";
import { logMark, logSafeText } from "./log-safe.ts";
import { deskPagePathMatches, liveSectionPrefixes, liveSectionPathAllowed, type DeskPage, type LiveSection } from "./sections.ts";

export type LiveRole = "control" | "view";

export function liveFps(raw: string | undefined): number {
  if (raw == null || raw.trim() === "") return 16;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 30) return 16;
  return value;
}

/** Más fotogramas mientras hay puntero o teclado (hasta 30). En reposo, el ritmo configurado, sin recortarlo. */
export function liveCastFps(base: number, hot: boolean): number {
  const floor = Math.min(30, Math.max(1, Math.round(base)));
  if (hot) return 30;
  return floor;
}

/**
 * Calidad JPEG del screencast: una sola, la de FANLINK_LIVE_QUALITY. No cambia
 * con el movimiento: cambiarla obligaba a parar y reiniciar el screencast, y
 * cada reinicio era un destello en la vista.
 */
export function liveCastQuality(base: number): number {
  return Math.min(92, Math.max(20, Math.round(base)));
}

/** Calidad de la captura nítida (2x) de la vista en vivo (la escala sigue en 2, sin tocar devicePixelRatio). */
export const LIVE_SHARP_QUALITY = 82;

/**
 * Captura nítida 2x al quedar la vista quieta. Encendida por defecto.
 * `FANLINK_LIVE_SHARP=false` (también `0`, `off` o `no`) la apaga.
 */
export function liveSharpEnabled(raw = process.env.FANLINK_LIVE_SHARP): boolean {
  if (raw == null || raw.trim() === "") return true;
  const value = raw.trim().toLowerCase();
  return value !== "false" && value !== "0" && value !== "off" && value !== "no";
}

/** La pantalla de la huella. El visor puede ser otro tamaño; `screen` no. */
export const LIVE_SCREEN = { width: DISPLAY_SIZE.width, height: DISPLAY_SIZE.height } as const;

/** El viewport de la huella (el del contexto). Es el que se mantiene en login, captcha y sin sesión. */
export const LIVE_FIXED_VIEWPORT = { width: BROWSER_FINGERPRINT.viewport.width, height: BROWSER_FINGERPRINT.viewport.height } as const;

export type LiveViewportMode = "fixed" | "panel";

/**
 * Fijo mientras haya reto de Cloudflare o el formulario de login (o no haya
 * sesión): es el 1440x900 con el que pasa el captcha. Con la sesión iniciada la
 * vista sigue el tamaño del panel. Si vuelve el login, otra vez fijo.
 */
export function liveViewportMode(state: { challenge: boolean; login: boolean }): LiveViewportMode {
  return state.challenge || state.login ? "fixed" : "panel";
}

export function livePageMetrics(width?: number, height?: number, mode: LiveViewportMode = "panel"): {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: false;
  screenWidth: number;
  screenHeight: number;
} {
  // `screen` es siempre el de la huella (DISPLAY_SIZE), también al seguir el panel.
  const fixed = mode === "fixed" || width == null || height == null || !Number.isFinite(width) || !Number.isFinite(height);
  return {
    width: fixed ? LIVE_FIXED_VIEWPORT.width : Math.min(2560, Math.max(320, Math.round(width))),
    height: fixed ? LIVE_FIXED_VIEWPORT.height : Math.min(1600, Math.max(240, Math.round(height))),
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: LIVE_SCREEN.width,
    screenHeight: LIVE_SCREEN.height,
  };
}

/**
 * Una página quieta no manda fotogramas: eso no es un fallo. Antes, cada 8 s de
 * silencio se reiniciaba el screencast (reinicio cada ~10 s en el log). Solo se
 * reinicia si nunca llegó imagen; con imágenes ya vistas, se espera.
 */
export function liveCastStall(silentMs: number, restarts: number, sawFrame = false): "espera" | "reinicio" | "relanzo" {
  if (sawFrame) return "espera";
  if (silentMs < 8_000) return "espera";
  if (restarts < 1) return "reinicio";
  return "relanzo";
}

/** Calidad por defecto, fija y alta: el texto de 13 px se lee bien con el viewport del panel. */
export const LIVE_QUALITY_DEFAULT = 80;

export function liveQuality(raw: string | undefined): number {
  if (raw == null || raw.trim() === "") return LIVE_QUALITY_DEFAULT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 20 || value > 92) return LIVE_QUALITY_DEFAULT;
  return value;
}

/**
 * La vista nativa no abre envíos. Solo el flag y una sesión guardada.
 * La dueña se comprueba aparte. No usa FANLINK_SEND_ALLOW_ACCOUNTS.
 */
export function liveViewGate(flag: string | undefined, hasSession: boolean): { allowed: boolean; reason: string } {
  if (flag !== "true") return { allowed: false, reason: "Vista en directo desactivada" };
  if (!hasSession) return { allowed: false, reason: "Esta cuenta no tiene sesión guardada." };
  return { allowed: true, reason: "" };
}

/** Sin esto la página se queda en el logo. Solo lectura. */
const LIVE_BOOT_PREFIXES = ["/api2/v2/init", "/api2/v2/users/me", "/api2/v2/users/list"] as const;
const LIVE_DENIED_SEGMENTS = [
  "statements", "statistics", "banking", "payouts", "payout", "settings",
  "payments", "billing", "wallet", "cards", "bank", "earnings", "invoices",
] as const;

const LIVE_MEDIA_HOST = /^(cdn\d*|static\d*|public|media|thumbs|assets|files|upload|stream|img)\.onlyfans\.com$/;
const LIVE_API_HOST = /^(api\d*|ws\d*|socket)\.onlyfans\.com$/;
const LIVE_WRITES = new Set(["POST", "PUT", "DELETE", "PATCH"]);

/**
 * El reto de Cloudflare termina con un GET del script y un POST del resultado,
 * en `challenges.cloudflare.com` o en `/cdn-cgi/` del propio OnlyFans.
 * No abre banca, estados ni la API de la cuenta.
 */
export function isLiveChallengeExchange(host: string, path: string, method: string): boolean {
  const verb = method.toUpperCase();
  if (verb !== "GET" && verb !== "HEAD" && verb !== "POST" && verb !== "OPTIONS") return false;
  const segments = path.split("/").filter(Boolean);
  if (segments.some((part) => (LIVE_DENIED_SEGMENTS as readonly string[]).includes(part))) return false;
  if (host === "challenges.cloudflare.com" || host.endsWith(".challenges.cloudflare.com")) return true;
  if (!path.includes("/cdn-cgi/")) return false;
  return host === "onlyfans.com" || host === "www.onlyfans.com";
}

/** Solo el chat y sus mensajes. En solo lectura no salen POST, PUT ni DELETE de mensajes, likes o PPV. */
export function liveRequestAllowed(raw: string, method = "GET", typing = false, section: LiveSection = "chat"): boolean {
  if (raw.startsWith("data:") || raw.startsWith("blob:") || raw.startsWith("about:")) return true;
  let url: URL;
  try {
    url = new URL(raw, "https://onlyfans.com");
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:" && url.protocol !== "wss:" && url.protocol !== "ws:") return false;
  const host = url.hostname.toLowerCase();
  let path = url.pathname.toLowerCase();
  try {
    path = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (path.includes("..") || path.includes("\\")) return false;
  if (isLiveChallengeExchange(host, path, method)) return true;
  if (liveChallengeHost(host)) return method.toUpperCase() === "GET" || method.toUpperCase() === "HEAD";
  if (host !== "onlyfans.com" && !host.endsWith(".onlyfans.com")) return false;
  if (isChatReadWrite(method, path)) return false;
  if (liveBootPath(path)) return method.toUpperCase() === "GET" || method.toUpperCase() === "HEAD";
  if (!liveHostPathAllowed(host, path)) return false;
  if (section !== "chat" && !liveSectionTrafficAllowed(host, path, section)) return false;
  return !liveWriteBlocked(method, path, typing);
}

function liveSectionTrafficAllowed(host: string, path: string, section: LiveSection): boolean {
  if (LIVE_MEDIA_HOST.test(host)) return true;
  if (path.startsWith("/ws") || path.startsWith("/socket")) return true;
  return liveSectionPathAllowed(section, path);
}

/** POST que marca el hilo como leído. Tampoco sale con el modo de escritura. */
export function isChatReadWrite(method: string, raw: string): boolean {
  if (!LIVE_WRITES.has(method.toUpperCase())) return false;
  const path = requestPath(raw);
  if (!path) return false;
  return /\/chats\/[^/]+\/messages\/read\/?$/.test(path) || /\/chats\/(?:[^/]+\/)?mark-as-read\/?$/.test(path);
}

function requestPath(raw: string): string | null {
  const bare = raw.startsWith("/") ? raw : "";
  if (bare) {
    const cut = bare.split("?")[0]?.split("#")[0] ?? bare;
    try {
      return decodeURIComponent(cut).toLowerCase();
    } catch {
      return null;
    }
  }
  try {
    return decodeURIComponent(new URL(raw).pathname).toLowerCase();
  } catch {
    return null;
  }
}

function liveChallengeHost(host: string): boolean {
  return host === "challenges.cloudflare.com" || host.endsWith(".challenges.cloudflare.com") || host === "cloudflare.com" || host.endsWith(".cloudflare.com");
}

function liveBootPath(path: string): boolean {
  return LIVE_BOOT_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function liveHostPathAllowed(host: string, path: string): boolean {
  const segments = path.split("/").filter(Boolean);
  if (segments.some((part) => (LIVE_DENIED_SEGMENTS as readonly string[]).includes(part))) return false;
  if (host === "onlyfans.com" || host === "www.onlyfans.com") return true;
  if (LIVE_MEDIA_HOST.test(host) || LIVE_API_HOST.test(host)) return true;
  return false;
}

function liveWriteBlocked(method: string, path: string, typing: boolean): boolean {
  if (!LIVE_WRITES.has(method.toUpperCase())) return false;
  if (!typing) return true;
  if (path.startsWith("/ws") || path.startsWith("/socket")) return false;
  return false;
}

/** En solo lectura no sale un frame por /ws ni /socket. La conexión sigue para poder recibir. */
export function liveOutgoingSocketBlocked(raw: string, typing: boolean): boolean {
  if (typing) return false;
  let url: URL;
  try {
    url = new URL(raw, "https://onlyfans.com");
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "onlyfans.com" && !host.endsWith(".onlyfans.com")) return false;
  let path = url.pathname.toLowerCase();
  try {
    path = decodeURIComponent(path);
  } catch {
    return false;
  }
  return path.startsWith("/ws") || path.startsWith("/socket");
}

/** Envuelve WebSocket.send en la página. page.route no ve los frames. */
export function liveSocketGuardSource(typing: boolean): string {
  return `(() => {
    const Native = window.WebSocket;
    if (!Native || Native.prototype.__fanlinkSendGuard) return;
    const typing = ${typing ? "true" : "false"};
    const blocked = (raw) => {
      if (typing) return false;
      try {
        const url = new URL(String(raw), location.origin);
        const host = url.hostname.toLowerCase();
        if (host !== "onlyfans.com" && !host.endsWith(".onlyfans.com")) return false;
        const path = decodeURIComponent(url.pathname).toLowerCase();
        return path.startsWith("/ws") || path.startsWith("/socket");
      } catch { return false; }
    };
    const send = Native.prototype.send;
    Native.prototype.send = function (data) {
      if (blocked(this.url)) return;
      return send.call(this, data);
    };
    Native.prototype.__fanlinkSendGuard = true;
  })();`;
}

/** El tecleo del cliente llega tecla a tecla. El borrador tiene que seguir ese texto, también al borrar. */
export function draftAfterKey(body: string, key: string, down: boolean): string {
  if (!down) return body;
  const chars = Array.from(body);
  if (key === "Backspace" || key === "Delete") {
    chars.pop();
    return chars.join("");
  }
  const typed = Array.from(key);
  if (typed.length !== 1) return body;
  chars.push(typed[0] ?? "");
  return chars.join("").slice(0, 4000);
}

export function draftAfterPaste(body: string, text: string): string {
  return Array.from(body + text).slice(0, 4000).join("");
}

/** El mismo filtro, dentro de la página, para pushState, window.open y vistas que no cambian la ruta. */
export function liveHistoryGuardSource(chatUrl = "", section: LiveSection = "chat"): string {
  const allow = JSON.stringify({
    prefixes: liveSectionPrefixes(section),
    denied: LIVE_DENIED_SEGMENTS,
    media: LIVE_MEDIA_HOST.source,
    api: LIVE_API_HOST.source,
    pageOnly: false,
  });
  return `(() => {
    const allow = ${allow};
    const here = location.hostname.toLowerCase();
    if (here === "challenges.cloudflare.com" || here.endsWith(".challenges.cloudflare.com")) return true;
    const ok = (raw) => {
      try {
        const url = new URL(String(raw), location.origin);
        const host = url.hostname.toLowerCase();
        if (host !== "onlyfans.com" && !host.endsWith(".onlyfans.com")) return false;
        const path = decodeURIComponent(url.pathname).toLowerCase();
        const parts = path.split("/").filter(Boolean);
        const staticFile = /\\.(js|css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|mp4|m4s|m3u8|ts|aac|mp3|webm)$/.test(path);
        if (host !== "onlyfans.com" && host !== "www.onlyfans.com") {
          if (new RegExp(allow.media).test(host)) return staticFile || path.startsWith("/files/") || path.startsWith("/media/");
          if (new RegExp(allow.api).test(host)) {
            return allow.prefixes.some((prefix) => path === prefix || path.startsWith(prefix + "/")) || path.startsWith("/ws") || path.startsWith("/socket");
          }
          return false;
        }
        const open = window.__fanlinkOpenPrefix || "";
        const underOpen = open !== "" && (path === open || path.startsWith(open + "/"));
        if (!underOpen && parts.some((part) => allow.denied.includes(part))) return false;
        if (path.includes("/cdn-cgi/")) return true;
        if (allow.pageOnly) {
          return allow.prefixes.some((prefix) => path === prefix || path.startsWith(prefix + "/"));
        }
        return true;
      } catch { return false; }
    };
    const push = history.pushState.bind(history);
    const replace = history.replaceState.bind(history);
    history.pushState = (state, title, url) => {
      if (url != null && !ok(url)) return;
      return push(state, title, url);
    };
    history.replaceState = (state, title, url) => {
      if (url != null && !ok(url)) return;
      return replace(state, title, url);
    };
    const open = window.open.bind(window);
    window.open = (url, target, features) => {
      if (url != null && !ok(url)) return null;
      return open(url, target, features);
    };
    const chatUrl = ${JSON.stringify(chatUrl)};
    const banned = /^(statements|statistics|banking|payouts|settings|earnings|payments)$/i;
    const watch = () => {
      const heading = document.querySelector("h1");
      const text = (heading && heading.textContent ? heading.textContent : "").trim();
      const open = window.__fanlinkOpenPrefix || "";
      const here = location.pathname.toLowerCase();
      if (open !== "" && (here === open || here.startsWith(open + "/"))) return;
      if (chatUrl && banned.test(text)) location.replace(chatUrl);
    };
    const arm = () => {
      const root = document.documentElement;
      if (!root || root.dataset.fanlinkLiveWatch === "1") return;
      root.dataset.fanlinkLiveWatch = "1";
      new MutationObserver(watch).observe(root, { childList: true, subtree: true, characterData: true });
      watch();
    };
    arm();
    document.addEventListener("DOMContentLoaded", arm);
    const workers = navigator.serviceWorker;
    if (workers) {
      workers.getRegistrations?.().then((list) => list.forEach((item) => item.unregister()));
      workers.register = () => Promise.reject(new Error("blocked"));
    }
    document.addEventListener("click", (event) => {
      const node = event.target;
      const link = node && node.closest ? node.closest("a[target=_blank]") : null;
      if (link) event.preventDefault();
    }, true);
  })();`;
}

/**
 * Solo presentación, sin tocar el UA, la huella ni hacer peticiones: en Operativa el menú de secciones es el nuestro,
 * así que se oculta la barra lateral de navegación de OnlyFans (`header.l-header`), los pies globales y el margen que
 * esa barra reserva, para que el contenido de la sección ocupe todo el ancho del panel. Las cabeceras propias de cada
 * pantalla (`.g-page__header`) se quedan. Los selectores salen del CSS público de OnlyFans.
 */
export const LIVE_DESK_PRESENTATION_CSS = [
  "header.l-header, .l-header, .l-footer, .l-footer-static { display: none !important; }",
  ".container.m-main-container { max-width: none !important; width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; padding-left: 0 !important; padding-right: 0 !important; }",
  ".m-main-container #content { max-width: 100% !important; width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; }",
  ".container.m-main-container #content > .b-chats > .b-chats__conversations, .container.m-main-container #content > .b-settings, .container.m-main-container #content > .container, .container.m-main-container #content > .g-sides-gaps, .container.m-main-container #content > .l-container { max-width: none !important; width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; }",
].join("\n");

/**
 * Pone la hoja una sola vez, también en cada carga nueva de la página. Vale como script de inicio y como evaluate.
 * Con `on` en falso la quita y la deja apagada: la página del navegador se reutiliza entre salas, y los scripts de inicio
 * de una sala anterior siguen ahí; el último que se añade manda.
 */
export function liveDeskPresentationSource(on = true): string {
  return `(() => {
    window.__fanlinkDeskLook = ${on ? "true" : "false"};
    const css = ${JSON.stringify(LIVE_DESK_PRESENTATION_CSS)};
    const put = () => {
      const have = document.getElementById("fanlink-desk-presentation");
      if (!window.__fanlinkDeskLook) {
        if (have) have.remove();
        return;
      }
      if (have) return;
      const root = document.head || document.documentElement;
      if (!root) return;
      const style = document.createElement("style");
      style.id = "fanlink-desk-presentation";
      style.textContent = css;
      root.appendChild(style);
    };
    put();
    document.addEventListener("DOMContentLoaded", put);
  })();`;
}

/** Un clic en solo lectura solo vale si abre otro hilo del chat. */
export function liveThreadClick(href: string | null): boolean {
  if (!href) return false;
  try {
    const url = new URL(href, "https://onlyfans.com");
    return liveRequestAllowed(url.toString()) && url.pathname.toLowerCase().startsWith("/my/chats");
  } catch {
    return false;
  }
}

export function mapPointer(
  offsetX: number,
  offsetY: number,
  canvas: { width: number; height: number },
  viewport: { width: number; height: number },
): { x: number; y: number } {
  const width = Math.max(1, canvas.width);
  const height = Math.max(1, canvas.height);
  const x = Math.round((offsetX * viewport.width) / width);
  const y = Math.round((offsetY * viewport.height) / height);
  return {
    x: Math.min(Math.max(0, x), Math.max(0, viewport.width - 1)),
    y: Math.min(Math.max(0, y), Math.max(0, viewport.height - 1)),
  };
}

const KEY_CODE: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

export type DeskCommand =
  | { method: "Input.dispatchMouseEvent"; params: Record<string, unknown> }
  | { method: "Input.dispatchKeyEvent"; params: Record<string, unknown> }
  | { method: "Input.insertText"; params: { text: string } }
  | { method: "resize"; params: ReturnType<typeof livePageMetrics> };

export type DeskInput =
  | { type: "mouse"; action: "down" | "up" | "move"; x: number; y: number; canvasWidth: number; canvasHeight: number; button?: "left" | "right" | "middle" }
  | { type: "wheel"; x: number; y: number; canvasWidth: number; canvasHeight: number; deltaX: number; deltaY: number }
  | { type: "key"; key: string; code: string; down: boolean; modifiers?: number }
  | { type: "text"; text: string }
  | { type: "resize"; width: number; height: number };

/** Traduce el canvas al viewport. Sin envío real no hay teclado ni texto. */
export function deskCommand(input: DeskInput, viewport: { width: number; height: number }, typing = true): DeskCommand | null {
  if (!typing && (input.type === "key" || input.type === "text")) return null;
  if (input.type === "resize") {
    // Tamaño del panel con los límites de siempre. Si toca fijo, la sesión lo decide.
    return { method: "resize", params: livePageMetrics(input.width, input.height, "panel") };
  }
  if (input.type === "text") {
    if (!input.text) return null;
    return { method: "Input.insertText", params: { text: input.text.slice(0, 4000) } };
  }
  if (input.type === "wheel") {
    const point = mapPointer(input.x, input.y, { width: input.canvasWidth, height: input.canvasHeight }, viewport);
    return {
      method: "Input.dispatchMouseEvent",
      params: { type: "mouseWheel", x: point.x, y: point.y, deltaX: input.deltaX, deltaY: input.deltaY },
    };
  }
  if (input.type === "mouse") {
    const point = mapPointer(input.x, input.y, { width: input.canvasWidth, height: input.canvasHeight }, viewport);
    const type = input.action === "down" ? "mousePressed" : input.action === "up" ? "mouseReleased" : "mouseMoved";
    return {
      method: "Input.dispatchMouseEvent",
      params: {
        type,
        x: point.x,
        y: point.y,
        button: input.button ?? "left",
        buttons: input.action === "up" || (input.action === "move" && !input.button) ? 0 : 1,
        clickCount: input.action === "move" ? 0 : 1,
      },
    };
  }
  const code = KEY_CODE[input.key];
  const modifiers = input.modifiers ?? 0;
  // Atajo Ctrl+letra (seleccionar todo, deshacer): tecla con código y modificador, sin texto.
  if (input.key.length === 1 && (modifiers & 2) !== 0 && /^[a-z]$/i.test(input.key)) {
    const vk = input.key.toUpperCase().charCodeAt(0);
    return {
      method: "Input.dispatchKeyEvent",
      params: {
        type: input.down ? "rawKeyDown" : "keyUp",
        key: input.key,
        code: input.code || `Key${input.key.toUpperCase()}`,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        modifiers,
      },
    };
  }
  if (code || input.key.length !== 1) {
    return {
      method: "Input.dispatchKeyEvent",
      params: {
        type: input.down ? "keyDown" : "keyUp",
        key: input.key,
        code: input.code || input.key,
        windowsVirtualKeyCode: code ?? 0,
        nativeVirtualKeyCode: code ?? 0,
        ...(modifiers ? { modifiers } : {}),
      },
    };
  }
  if (!input.down) {
    return { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: input.key, code: input.code || `Key${input.key.toUpperCase()}` } };
  }
  return { method: "Input.insertText", params: { text: input.key } };
}

export function claimControl(holder: string | null, userId: string): { role: LiveRole; holder: string } {
  if (holder == null || holder === userId) return { role: "control", holder: userId };
  return { role: "view", holder };
}

export function releaseControl(holder: string | null, userId: string, waiting: readonly string[]): { holder: string | null; next: string | null } {
  if (holder !== userId) return { holder, next: null };
  const next = waiting.find((id) => id !== userId) ?? null;
  return { holder: next, next };
}

/** El log no incluye lo tecleado, ni el identificador de quien controla (solo una marca corta), ni URLs ni tokens del texto libre. */
export function liveLog(kind: "inicio" | "fin" | "control" | "error", fields: { accountId: string; userId?: string | null; fps?: number; detail?: string }): string {
  const who = fields.userId ? ` control=${logMark(fields.userId)}` : "";
  const fps = fields.fps != null ? ` fps=${fields.fps}` : "";
  const detail = fields.detail ? ` ${logSafeText(fields.detail).slice(0, 120)}` : "";
  return `[fanlink:live] ${kind} cuenta=${fields.accountId}${who}${fps}${detail}`;
}

/** Teclear y subir archivos solo si el envío real está encendido. */
export function liveTypingEnabled(flag: string | undefined = process.env.FANLINK_ENABLE_SEND): boolean {
  return sendFlagEnabled(flag);
}

export const LIVE_MAX_VIEWERS = 4;
export const LIVE_MAX_PAYLOAD = 1024 * 1024;
export const LIVE_EVENTS_PER_SECOND = 40;

export function liveRoomKey(accountId: string, threadKey: string, section: LiveSection = "chat"): string {
  if (section === "chat") return `${accountId}\n${threadKey}`;
  return `${accountId}\n${section}\n${threadKey}`;
}

export function liveViewerAccepted(count: number, max = LIVE_MAX_VIEWERS): boolean {
  return count < max;
}

/** El origen del socket tiene que ser esta misma app. El ticket no viaja en la URL. */
export function liveOriginAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false;
  try {
    const url = new URL(origin);
    const expected = host.split(",")[0]?.trim() ?? "";
    return sameLiveHost(url.host, expected);
  } catch {
    return false;
  }
}

function sameLiveHost(left: string, right: string): boolean {
  if (left === right) return true;
  const local = (value: string) => value.replace(/^localhost(?=:|$)/, "127.0.0.1").replace(/^\[::1\](?=:|$)/, "127.0.0.1");
  return local(left) === local(right);
}

export function liveUpgradeAllowed(requestUrl: string, origin: string | undefined, host: string | undefined): boolean {
  let url: URL;
  try {
    url = new URL(requestUrl, "http://127.0.0.1");
  } catch {
    return false;
  }
  if (url.pathname !== "/api/live-view") return false;
  if (url.searchParams.has("ticket")) return false;
  return liveOriginAllowed(origin, host);
}

export type LiveClientEvent =
  | DeskInput
  | { type: "file"; name: string; mime: string; data: string }
  | { type: "release" }
  | { type: "claim" }
  | { type: "auth"; ticket: string };

/** El evento del cliente tiene que encajar en el esquema. Si no, se ignora. */
export function parseLiveEvent(raw: string): LiveClientEvent | null {
  if (raw.length === 0 || raw.length > LIVE_MAX_PAYLOAD) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  switch (event.type) {
    case "auth":
      if (typeof event.ticket !== "string" || event.ticket.length < 10 || event.ticket.length > 80) return null;
      return { type: "auth", ticket: event.ticket };
    case "release":
      return { type: "release" };
    case "claim":
      return { type: "claim" };
    case "text":
      if (typeof event.text !== "string" || event.text.length === 0 || event.text.length > 4000) return null;
      return { type: "text", text: event.text };
    case "resize":
      if (!isFiniteNumber(event.width) || !isFiniteNumber(event.height)) return null;
      return { type: "resize", width: event.width, height: event.height };
    case "key":
      if (typeof event.key !== "string" || typeof event.code !== "string" || typeof event.down !== "boolean") return null;
      if (event.key.length > 20 || event.code.length > 30) return null;
      if (event.modifiers !== undefined && (!Number.isInteger(event.modifiers) || (event.modifiers as number) < 0 || (event.modifiers as number) > 15)) return null;
      return { type: "key", key: event.key, code: event.code, down: event.down, ...(event.modifiers ? { modifiers: event.modifiers as number } : {}) };
    case "wheel":
      if (!isFiniteNumber(event.x) || !isFiniteNumber(event.y) || !isFiniteNumber(event.canvasWidth) || !isFiniteNumber(event.canvasHeight)) return null;
      if (!isFiniteNumber(event.deltaX) || !isFiniteNumber(event.deltaY)) return null;
      return {
        type: "wheel",
        x: event.x,
        y: event.y,
        canvasWidth: event.canvasWidth,
        canvasHeight: event.canvasHeight,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
      };
    case "mouse": {
      if (event.action !== "down" && event.action !== "up" && event.action !== "move") return null;
      if (!isFiniteNumber(event.x) || !isFiniteNumber(event.y) || !isFiniteNumber(event.canvasWidth) || !isFiniteNumber(event.canvasHeight)) return null;
      const button = event.button === "left" || event.button === "right" || event.button === "middle" ? event.button : undefined;
      if (event.button != null && !button) return null;
      return {
        type: "mouse",
        action: event.action,
        x: event.x,
        y: event.y,
        canvasWidth: event.canvasWidth,
        canvasHeight: event.canvasHeight,
        button,
      };
    }
    case "file":
      if (typeof event.name !== "string" || typeof event.mime !== "string" || typeof event.data !== "string") return null;
      if (event.data.length > 700_000) return null;
      return { type: "file", name: event.name.slice(0, 120), mime: event.mime.slice(0, 80), data: event.data };
    default:
      return null;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function takeLiveEventSlot(stamps: number[], now: number, limit = LIVE_EVENTS_PER_SECOND): boolean {
  const fresh = stamps.filter((stamp) => now - stamp < 1_000);
  stamps.length = 0;
  stamps.push(...fresh);
  if (stamps.length >= limit) return false;
  stamps.push(now);
  return true;
}

/** La pantalla Operativa se maneja con el ratón y el teclado. No abre el envío real ni archivos. */
export function liveDeskBrowse(section: LiveSection, role: LiveRole, kind: LiveClientEvent["type"]): boolean {
  if (role !== "control" || section !== "notifications") return false;
  return kind === "mouse" || kind === "wheel" || kind === "key" || kind === "text" || kind === "resize";
}

export const LIVE_BLOCKED_NOTICE =
  "Esa parte de OnlyFans está bloqueada: banca, estados, pagos o ajustes.";

/** Cualquier página de OnlyFans que no sea banca, estados, pagos ni ajustes. */
export function liveOpenPageAllowed(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw, "https://onlyfans.com");
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "onlyfans.com" && host !== "www.onlyfans.com") return false;
  let path = url.pathname.toLowerCase();
  try {
    path = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (path.includes("..") || path.includes("\\")) return false;
  const segments = path.split("/").filter(Boolean);
  return !segments.some((part) => (LIVE_DENIED_SEGMENTS as readonly string[]).includes(part));
}

/** El marco principal de Operativa puede recorrer OnlyFans, menos las zonas cerradas. */
export function liveFrameAllowed(raw: string, section: LiveSection, page: DeskPage | null = null): boolean {
  if (liveRequestAllowed(raw, "GET", false, section)) return true;
  if (section !== "notifications") return false;
  return liveOpenPageAllowed(raw) || liveDeskPageOpen(raw, page);
}

/**
 * Estados, estadísticas, banca y ajustes solo se abren si la dueña los eligió en el menú de Operativa,
 * y solo con la ruta de esa entrada. Cualquier otra zona cerrada sigue cerrada.
 */
export function liveDeskPageOpen(raw: string, page: DeskPage | null): boolean {
  if (!page?.restricted) return false;
  let url: URL;
  try {
    url = new URL(raw, "https://onlyfans.com");
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "onlyfans.com" && host !== "www.onlyfans.com") return false;
  return deskPagePathMatches(page, url.pathname);
}

/** El reto se resuelve en el visor. No habilita el envío ni los archivos. */
export function liveChallengeControl(solving: boolean, role: LiveRole, kind: LiveClientEvent["type"]): boolean {
  if (!solving || role !== "control") return false;
  return kind === "mouse" || kind === "wheel" || kind === "key" || kind === "text";
}

/** Sin el flag de envío solo quedan el scroll y el clic que abre otro hilo. */
export function liveControlAllowed(
  typing: boolean,
  role: LiveRole,
  kind: LiveClientEvent["type"],
  pointer: "scroll" | "thread" | "click" = "click",
): boolean {
  if (kind === "auth") return false;
  if (kind === "release") return role === "control";
  if (kind === "claim") return role === "view";
  if (role !== "control") return false;
  if (!typing && kind === "wheel") return true;
  if (!typing && kind === "mouse" && pointer === "scroll") return true;
  if (!typing && kind === "mouse" && pointer === "thread") return true;
  if (!typing && (kind === "mouse" || kind === "key" || kind === "text" || kind === "file")) return false;
  if (!typing && kind === "resize") return true;
  return true;
}

/** El timeout suelta el control y deja a quien solo mira. */
export function releaseIdleController(holder: string | null, waiting: readonly string[]): { holder: string | null; next: string | null; closeViewers: false } {
  if (!holder) return { holder: null, next: null, closeViewers: false };
  const freed = releaseControl(holder, holder, waiting);
  return { holder: freed.holder, next: freed.next, closeViewers: false };
}
