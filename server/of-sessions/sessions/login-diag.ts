import type { BrowserContext, Page, Request, Response } from "playwright";
import { accountLoginSubmitGuard } from "../live/login-submit-guard.ts";

/**
 * Diagnóstico del login embebido: qué responde OnlyFans a /api2/v2/users/login
 * y qué devuelven los proveedores de captcha. Nunca registra valores del cuerpo
 * enviado (email, contraseña, token del captcha), cookies, cabeceras ni query:
 * del envío solo los NOMBRES de los campos; de la respuesta, status y el
 * código/mensaje de error saneados.
 */

const LOGIN_PATH = /^\/api2\/v2\/users\/login\/?$/i;
const CAPTCHA_HOST = /(^|\.)(google\.com|recaptcha\.net|gstatic\.com|hcaptcha\.com|challenges\.cloudflare\.com)$/i;
const CAPTCHA_PATH = /recaptcha|hcaptcha|checkcaptcha|getcaptcha|checksiteconfig|turnstile|cdn-cgi\/challenge-platform/i;

export type LoginDiagKind = "login" | "captcha" | null;

export function loginDiagKind(rawUrl: string): LoginDiagKind {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if ((host === "onlyfans.com" || host.endsWith(".onlyfans.com")) && LOGIN_PATH.test(url.pathname)) return "login";
  if (CAPTCHA_HOST.test(host) && CAPTCHA_PATH.test(url.pathname)) return "captcha";
  if ((host === "onlyfans.com" || host.endsWith(".onlyfans.com")) && /captcha/i.test(url.pathname)) return "captcha";
  return null;
}

/** host + ruta sin query ni fragmento, con ids largos recortados. */
export function safeRoute(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const path = url.pathname.replace(/[A-Za-z0-9_-]{24,}/g, "…");
    return `${url.host}${path}`.slice(0, 120);
  } catch {
    return "url-mala";
  }
}

/** Quita emails, tokens largos, números largos y comillas; máximo 160 caracteres. */
export function scrubText(text: string): string {
  return text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .replace(/[A-Za-z0-9+/_=-]{24,}/g, "[token]")
    .replace(/\d{6,}/g, "[num]")
    .replace(/["\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** Nombres de los campos del cuerpo enviado, sin valores. JSON o form-urlencoded. */
export function bodyFieldNames(postData: string | null | undefined): string[] {
  if (!postData) return [];
  const trimmed = postData.trim();
  try {
    if (trimmed.startsWith("{")) {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.keys(parsed as Record<string, unknown>).map((key) => key.slice(0, 40)).sort();
      }
      return [];
    }
  } catch {
    return [];
  }
  if (/^[^=&\s]+=/.test(trimmed)) {
    return [...new URLSearchParams(trimmed).keys()].map((key) => key.slice(0, 40)).sort();
  }
  return [];
}

export type LoginRejectKind = "captcha" | "401" | "403" | "otro";

function loginErrorFields(bodyText: string): { code?: string | number; message?: string } {
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const error = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : null;
    const code = error?.code ?? record.code ?? record.errorCode;
    const message = error?.message ?? (typeof record.error === "string" ? record.error : undefined) ?? record.message;
    return {
      ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
      ...(typeof message === "string" && message ? { message } : {}),
    };
  } catch {
    return {};
  }
}

/** Distingue 400/102 (captcha), 401 y 403. No cambia el flujo: solo el log. */
export function loginRejectKind(status: number, bodyText: string): LoginRejectKind | null {
  if (status === 401) return "401";
  if (status === 403) return "403";
  if (status < 400) return null;
  const { code, message } = loginErrorFields(bodyText);
  if (status === 400 && (code === 102 || code === "102" || (typeof message === "string" && /captcha/i.test(message)))) {
    return "captcha";
  }
  return "otro";
}

/**
 * Resumen saneado de la respuesta de users/login: el código y el mensaje de
 * error si los hay (error.code, error.message, code, message), y los nombres de
 * las claves de primer nivel. Nada de valores de usuario ni de sesión.
 */
export function loginResponseSummary(status: number, bodyText: string): string {
  const parts = [`status=${status}`];
  const reject = loginRejectKind(status, bodyText);
  if (reject) parts.push(`rechazo=${reject}`);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    const error = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : null;
    const code = error?.code ?? record.code ?? record.errorCode;
    const message = error?.message ?? (typeof record.error === "string" ? record.error : undefined) ?? record.message;
    if (typeof code === "string" || typeof code === "number") parts.push(`error.code=${scrubText(String(code)).slice(0, 40)}`);
    if (typeof message === "string" && message) parts.push(`error.message="${scrubText(message)}"`);
    parts.push(`claves=${Object.keys(record).map((key) => key.slice(0, 30)).sort().join(",") || "-"}`);
  } else if (bodyText) {
    parts.push(`cuerpo=no-json longitud=${bodyText.length}`);
  } else {
    parts.push("cuerpo=vacio");
  }
  return parts.join(" ");
}

export function armLoginDiagnostics(
  context: BrowserContext,
  accountId: string,
  log: (line: string) => void = console.info,
  loginPage?: Page | (() => Page | null | undefined),
): void {
  const guard = accountLoginSubmitGuard(accountId);
  // Un login nuevo empieza sin bloqueo heredado de un intento anterior.
  guard.reset();
  const isLoginPost = (request: Request) => loginDiagKind(request.url()) === "login" && request.method() === "POST";
  const currentLoginPage = () => (typeof loginPage === "function" ? loginPage() : loginPage) ?? null;
  const onRequest = (request: Request) => {
    const kind = loginDiagKind(request.url());
    if (kind === "captcha") {
      guard.noteCaptchaRequest(request);
      return;
    }
    if (kind !== "login") return;
    const names = bodyFieldNames(request.postData());
    log(`[fanlink:login] cuenta=${accountId} envio=users/login metodo=${request.method()} campos=${names.join(",") || "-"}`);
    if (request.method() === "POST") guard.noteRequest(request);
  };
  const onResponse = (response: Response) => {
    const kind = loginDiagKind(response.url());
    if (!kind) return;
    const status = response.status();
    const request = response.request();
    if (kind === "captcha") {
      // Del captcha nunca se lee el cuerpo: puede llevar el token.
      guard.noteCaptchaSettled(request);
      log(`[fanlink:login] cuenta=${accountId} captcha=${safeRoute(response.url())} status=${status}`);
      return;
    }
    // Solo la respuesta del POST suelta el bloqueo; un GET u OPTIONS a la misma ruta no.
    if (request.method() === "POST") guard.noteResponse(request, status);
    void response
      .text()
      .then((text) => log(`[fanlink:login] cuenta=${accountId} respuesta=users/login ${loginResponseSummary(status, text)}`))
      .catch(() => log(`[fanlink:login] cuenta=${accountId} respuesta=users/login status=${status} cuerpo=ilegible`));
  };
  // Fallo de red, proxy caído o petición terminada sin respuesta: el bloqueo no se queda puesto.
  const onSettled = (request: Request) => {
    const kind = loginDiagKind(request.url());
    if (kind === "captcha") guard.noteCaptchaSettled(request);
    if (isLoginPost(request)) guard.noteSettled(request);
  };
  const onContextClose = () => guard.reset();
  const onPageClose = (closed: Page) => {
    const current = currentLoginPage();
    const remaining = (context.pages?.() ?? []).filter((open) => open !== closed && !open.isClosed?.());
    // Solo la pestaña de login (o que no quede ninguna) suelta el bloqueo. Cerrar otra no.
    if ((current && closed === current) || remaining.length === 0) guard.reset();
  };
  try {
    context.on("request", onRequest);
    context.on("response", onResponse);
    context.on("requestfailed", onSettled);
    context.on("requestfinished", onSettled);
    context.on("close", onContextClose);
    // Cerrar la pestaña de login con un POST en vuelo no deja el bloqueo puesto.
    for (const open of context.pages?.() ?? []) open.on("close", () => onPageClose(open));
    context.on("page", (opened) => opened.on("close", () => onPageClose(opened)));
  } catch {
    // Contexto de prueba.
  }
}

/**
 * Mide navigator.webdriver en la pestaña de login y anota el puerto del pool.
 * No hay bucle de reintentos tras «Captcha wrong»: si users/login responde
 * 400/102, no reenviamos el POST. El dueño puede pulsar el captcha visible en
 * la misma vista.
 */
export async function logLoginEnvironment(
  page: Page,
  accountId: string,
  port: string | null,
  log: (line: string) => void = console.info,
): Promise<void> {
  const measured = await page.evaluate(() => navigator.webdriver).catch(() => null);
  const webdriver = measured === true ? "si" : measured === false ? "no" : "desconocido";
  log(`[fanlink:login] cuenta=${accountId} webdriver=${webdriver} proxy.puerto=${port ?? "ninguno"}`);
}
