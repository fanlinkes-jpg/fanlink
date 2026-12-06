import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fetch as undiciFetch, ProxyAgent, Socks5ProxyAgent, type Dispatcher } from "undici";
import { readAccountProxy, type AccountProxy } from "../proxy.ts";
import { supervisorEnabled } from "../sessions/browser-supervisor.ts";

/**
 * Salida de red por cuenta. Todo lo que habla con OnlyFans (api2, CDN, bóveda, avisos)
 * sale por el mismo proxy que usa el Chrome de esa cuenta. Si la cuenta tiene proxy y
 * el proxy falla, no se cae a la IP del servidor: se devuelve error y se registra
 * `proxy=fallo`. Nunca se escriben usuario, contraseña ni host del proxy en el log.
 */
export type NetKind = "api2-lectura" | "api2-envio" | "boveda" | "cdn" | "avisos" | "supervisor";

export type ProxyLookup =
  | { kind: "none" }
  | { kind: "proxy"; proxy: AccountProxy }
  /** Hay fichero de proxy pero no se puede leer: se trata como proxy caído. */
  | { kind: "broken" };

export const PROXY_FAILED_LABEL = "El proxy de la cuenta no responde. No se usa la IP del servidor.";

export class ProxyFailedError extends Error {
  readonly code = "PROXY_FALLO";
  readonly motivo: string;
  constructor(motivo: string) {
    super(PROXY_FAILED_LABEL);
    this.name = "ProxyFailedError";
    this.motivo = motivo;
  }
}

export function isProxyFailure(error: unknown): error is ProxyFailedError {
  return error instanceof ProxyFailedError || (error instanceof Error && (error as { code?: unknown }).code === "PROXY_FALLO");
}

export type ProxiedClient = { fetch: typeof fetch; close: () => Promise<void> };

/** Opciones de un cliente con proxy. `keepAliveMs`: cuánto se guarda una conexión libre (undici: 4 s por defecto). */
export type ProxiedClientOptions = { keepAliveMs?: number };

/** Lecturas (GET api2): conexión libre guardada 15 s por defecto. FANLINK_PROXY_KEEPALIVE_MS=0 deja el valor de undici. */
export const READ_KEEPALIVE_MS_DEFAULT = 15_000;
export function readKeepAliveMs(env: Record<string, string | undefined> = process.env): number {
  const raw = (env.FANLINK_PROXY_KEEPALIVE_MS ?? "").trim();
  if (raw === "") return READ_KEEPALIVE_MS_DEFAULT;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.max(value, 1_000), 60_000);
}

/** Una conexión reutilizada que el otro lado ya había cerrado. Solo estos códigos se reintentan, y solo en lecturas. */
const STALE_SOCKET_MOTIVOS: ReadonlySet<string> = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED"]);

/**
 * ¿Se puede repetir esta petición tras un corte de conexión? Solo un GET de lectura api2 (no cambia nada en OnlyFans).
 * Los envíos y cualquier otro método no se reintentan nunca.
 */
export function canRetryRead(kind: NetKind, method: string, input: unknown, motivo: string): boolean {
  if (kind !== "api2-lectura" || method.toUpperCase() !== "GET") return false;
  if (!(typeof input === "string" || input instanceof URL)) return false;
  return STALE_SOCKET_MOTIVOS.has(motivo);
}

export type AccountNetDeps = {
  lookup: (accountId: string) => Promise<ProxyLookup>;
  direct?: typeof fetch;
  proxied?: (proxy: AccountProxy, options?: ProxiedClientOptions) => ProxiedClient;
  log?: (line: string) => void;
  now?: () => number;
  /**
   * En el servidor (supervisor encendido) no hay salida directa: sin .bin se
   * lanza ProxyFailedError. En el Mac el proxy sigue siendo opcional.
   */
  requireProxy?: boolean;
  /** Registra la duración de cada llamada api2. Por defecto sí (FANLINK_NET_TIMING=false lo apaga). */
  timing?: boolean;
  /** Tiempo que se guarda una conexión libre de lectura. Por defecto FANLINK_PROXY_KEEPALIVE_MS o 15 s. */
  keepAliveMs?: number;
};

/** Cada cuánto se repite la línea `salida=` de una misma cuenta y tipo. */
export const ROUTE_LOG_EVERY_MS = 10 * 60_000;
const FAIL_LOG_EVERY_MS = 60_000;

/** Ruta sin query ni ids (la query puede llevar parámetros firmados). */
export function timingPath(input: string | URL | Request): string {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new URL(raw).pathname.replace(/\/\d{3,}/g, "/:id").slice(0, 80);
  } catch {
    return "?";
  }
}

const TIMED_KINDS: ReadonlySet<NetKind> = new Set(["api2-lectura", "api2-envio", "avisos"]);

export function createAccountNet(deps: AccountNetDeps) {
  const direct = deps.direct ?? ((input, init) => globalThis.fetch(input, init));
  const proxied = deps.proxied ?? undiciProxyClient;
  const log = deps.log ?? ((line: string) => console.info(line));
  const now = deps.now ?? Date.now;
  const requireProxy = deps.requireProxy ?? supervisorEnabled();
  const clients = new Map<string, { key: string; client: ProxiedClient }>();
  const lastLog = new Map<string, number>();

  const noteOnce = (key: string, everyMs: number, line: string) => {
    const at = now();
    const prev = lastLog.get(key);
    if (prev != null && at - prev < everyMs) return;
    lastLog.set(key, at);
    log(line);
  };
  const noteRoute = (who: string, kind: NetKind, salida: "proxy" | "directa") => {
    noteOnce(`r:${who}:${kind}:${salida}`, ROUTE_LOG_EVERY_MS, `[fanlink:red] cuenta=${who} tipo=${kind} salida=${salida}`);
  };
  const timingOn = deps.timing ?? process.env.FANLINK_NET_TIMING?.trim().toLowerCase() !== "false";
  /** Duración de cada llamada api2 (con el proxy dentro). Solo ruta sin query, método, estado y ms. */
  const timed = async (who: string, kind: NetKind, via: "proxy" | "directa", input: string | URL | Request, init: RequestInit | undefined, run: () => Promise<Response>): Promise<Response> => {
    if (!timingOn || !TIMED_KINDS.has(kind)) return run();
    const started = now();
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    try {
      const response = await run();
      log(`[fanlink:red] llamada cuenta=${who} tipo=${kind} ${method} ${timingPath(input)} status=${response.status} ms=${now() - started} salida=${via}`);
      return response;
    } catch (error) {
      log(`[fanlink:red] llamada cuenta=${who} tipo=${kind} ${method} ${timingPath(input)} status=error ms=${now() - started} salida=${via}`);
      throw error;
    }
  };
  const noteFail = (who: string, kind: NetKind, motivo: string) => {
    noteOnce(`f:${who}:${kind}:${motivo}`, FAIL_LOG_EVERY_MS, `[fanlink:red] proxy=fallo cuenta=${who} tipo=${kind} motivo=${motivo} salida=ninguna`);
  };

  const keepAliveMs = deps.keepAliveMs ?? readKeepAliveMs();
  /**
   * Un cliente por cuenta para las lecturas, con la conexión libre guardada más tiempo, y otro para el resto (envíos,
   * bóveda, CDN) con el valor de undici: una conexión vieja no debe fallar un envío, que nunca se reintenta.
   */
  const clientFor = (accountId: string, proxy: AccountProxy, kind: NetKind): ProxiedClient => {
    const lane = kind === "api2-lectura" && keepAliveMs > 0 ? "lectura" : "otros";
    const slot = `${accountId}\u0000${lane}`;
    const key = proxyKey(proxy);
    const known = clients.get(slot);
    if (known && known.key === key) return known.client;
    if (known) void known.client.close().catch(() => undefined);
    const client = lane === "lectura" ? proxied(proxy, { keepAliveMs }) : proxied(proxy);
    clients.set(slot, { key, client });
    return client;
  };

  return {
    /** fetch de una cuenta: por su proxy si lo tiene; directo solo si no tiene proxy. */
    fetchFor(accountId: string, kind: NetKind): typeof fetch {
      const who = safeId(accountId);
      return (async (input: string | URL | Request, init?: RequestInit) => {
        let found: ProxyLookup;
        try {
          found = await deps.lookup(accountId);
        } catch {
          found = { kind: "broken" };
        }
        if (found.kind === "none") {
          if (requireProxy) {
            noteFail(who, kind, "proxy-falta");
            throw new ProxyFailedError("proxy-falta");
          }
          noteRoute(who, kind, "directa");
          return timed(who, kind, "directa", input, init, () => direct(input, init));
        }
        if (found.kind === "broken") {
          noteFail(who, kind, "proxy-ilegible");
          throw new ProxyFailedError("proxy-ilegible");
        }
        const client = clientFor(accountId, found.proxy, kind);
        noteRoute(who, kind, "proxy");
        const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
        let retried = false;
        for (;;) {
          try {
            return await timed(who, kind, "proxy", input, init, () => client.fetch(input, init));
          } catch (error) {
            if (init?.signal?.aborted || isAbort(error)) throw error;
            const motivo = failureMotivo(error);
            // Una sola repetición, solo de una lectura GET y solo si la conexión estaba cortada. Envíos: nunca.
            if (!retried && canRetryRead(kind, method, input, motivo)) {
              retried = true;
              log(`[fanlink:red] reintento=lectura cuenta=${who} tipo=${kind} motivo=${motivo}`);
              continue;
            }
            noteFail(who, kind, motivo);
            throw new ProxyFailedError(motivo);
          }
        }
      }) as typeof fetch;
    },
    /** Peticiones sin cuenta (no hay sesión que proteger): salen directas y queda registrado. */
    directFor(label: string, kind: NetKind): typeof fetch {
      const who = safeId(label);
      return ((input: string | URL | Request, init?: RequestInit) => {
        noteRoute(who, kind, "directa");
        return direct(input, init);
      }) as typeof fetch;
    },
    /** Registra la salida de algo que no pasa por aquí (el supervisor va dentro de Chrome). */
    noteRoute(accountId: string, kind: NetKind, salida: "proxy" | "directa"): void {
      noteRoute(safeId(accountId), kind, salida);
    },
    async close(): Promise<void> {
      const all = [...clients.values()];
      clients.clear();
      await Promise.all(all.map((item) => item.client.close().catch(() => undefined)));
    },
  };
}

export type AccountNet = ReturnType<typeof createAccountNet>;

/** Lee el proxy igual que el navegador: `<dataDir>/proxies/<id>.bin` cifrado con la clave de sesión. */
export function diskProxyLookup(dataDir: string, key: Buffer | null | undefined): (accountId: string) => Promise<ProxyLookup> {
  const cache = new Map<string, { stamp: string; result: ProxyLookup }>();
  return async (accountId) => {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(accountId)) return { kind: "broken" };
    const file = path.join(dataDir, "proxies", `${accountId}.bin`);
    let stamp: string;
    try {
      const info = await stat(file);
      stamp = `${info.mtimeMs}:${info.size}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        cache.delete(accountId);
        return { kind: "none" };
      }
      return { kind: "broken" };
    }
    const known = cache.get(accountId);
    if (known && known.stamp === stamp) return known.result;
    const proxy = key ? await readAccountProxy(file, key) : null;
    const result: ProxyLookup = proxy ? { kind: "proxy", proxy } : { kind: "broken" };
    cache.set(accountId, { stamp, result });
    return result;
  };
}

/** Cliente undici con el proxy de la cuenta. Las credenciales van en la cabecera, no en la URL. */
export function undiciProxyClient(proxy: AccountProxy, options: ProxiedClientOptions = {}): ProxiedClient {
  const url = new URL(proxy.server);
  let agent: Dispatcher;
  if (url.protocol === "socks5:") {
    agent = new Socks5ProxyAgent(proxy.server, {
      ...(proxy.username ? { username: proxy.username } : {}),
      ...(proxy.password ? { password: proxy.password } : {}),
    });
  } else {
    const token = proxy.username
      ? `Basic ${Buffer.from(`${proxy.username}:${proxy.password ?? ""}`).toString("base64")}`
      : undefined;
    agent = new ProxyAgent({
      uri: proxy.server,
      ...(token ? { token } : {}),
      proxyTunnel: true,
      ...(options.keepAliveMs ? { keepAliveTimeout: options.keepAliveMs, keepAliveMaxTimeout: Math.max(options.keepAliveMs, 60_000) } : {}),
    });
  }
  return {
    fetch: ((input: string | URL | Request, init?: RequestInit) =>
      undiciFetch(input as never, { ...(init as object), dispatcher: agent } as never)) as unknown as typeof fetch,
    close: () => agent.close(),
  };
}

function proxyKey(proxy: AccountProxy): string {
  return createHash("sha256").update(`${proxy.server}\n${proxy.username ?? ""}\n${proxy.password ?? ""}`).digest("hex");
}

function safeId(value: string): string {
  return /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : "desconocida";
}

function isAbort(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "AbortError" || name === "TimeoutError";
}

/** Solo un código corto: nunca el mensaje, que podría llevar la URL del proxy. */
export function failureMotivo(error: unknown): string {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    const message = (current as { message?: unknown }).message;
    if (typeof message === "string") {
      const status = /Proxy response \((\d{3})\)/.exec(message);
      if (status) return `http-${status[1]}`;
    }
    if (typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) && code !== "UND_ERR" ) {
      if (!/^UND_ERR_(ABORTED|SOCKET)$/.test(code) || !(current as { cause?: unknown }).cause) return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return "red";
}

type NetSessions = {
  netFetch?: (accountId: string, kind: NetKind) => typeof fetch;
  netFetchForCreator?: (creatorId: string, kind: NetKind) => Promise<typeof fetch>;
};

/** fetch de la cuenta desde un SessionManager. Los dobles de prueba sin `netFetch` usan el fetch global. */
export function netFetchOf(sessions: unknown, accountId: string, kind: NetKind): typeof fetch {
  const own = sessions as NetSessions | null;
  return typeof own?.netFetch === "function" ? own.netFetch(accountId, kind) : globalThis.fetch;
}

export async function netFetchForCreatorOf(sessions: unknown, creatorId: string, kind: NetKind): Promise<typeof fetch> {
  const own = sessions as NetSessions | null;
  return typeof own?.netFetchForCreator === "function" ? own.netFetchForCreator(creatorId, kind) : globalThis.fetch;
}
