import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
// Estos tests miran las líneas de ruta exactas: la duración de cada llamada va aparte (abajo).
process.env.FANLINK_NET_TIMING = "false";
import { createAccountNet, timingPath, diskProxyLookup, failureMotivo, isProxyFailure, PROXY_FAILED_LABEL } from "../net/account-net.ts";
import { writeAccountProxy } from "../proxy.ts";
import { createSessionRuntime } from "../runtime.ts";
import { startFixture } from "./fixture-site.ts";
import { recordingFactory, removeDir, tempDataDir, testConfig, testDisplay } from "./helpers.ts";

const SECRET_USER = "usuario-secreto";
const SECRET_PASS = "clave-secreta-proxy";

async function listen(server: http.Server | net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as net.AddressInfo).port;
}

/** Destino: responde con la IP que ve y si la petición llegó por el túnel. */
async function startTarget() {
  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ path: req.url, ua: req.headers["user-agent"] ?? null }));
  });
  const port = await listen(server);
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** Proxy HTTP CONNECT mínimo con Basic auth. Cuenta los túneles abiertos. */
async function startProxy(expectAuth: string | null) {
  const tunnels: string[] = [];
  const server = http.createServer((_req, res) => {
    res.statusCode = 405;
    res.end();
  });
  server.on("connect", (req, socket, head) => {
    const auth = req.headers["proxy-authorization"] ?? null;
    if (expectAuth && auth !== expectAuth) {
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
      return;
    }
    tunnels.push(req.url ?? "");
    const [host, port] = (req.url ?? "").split(":");
    const upstream = net.connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  const port = await listen(server);
  return {
    port,
    tunnels,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

test("con proxy: la petición sale por el proxy de la cuenta y el log dice salida=proxy sin secretos", { timeout: 20_000 }, async () => {
  const target = await startTarget();
  const proxy = await startProxy(basic(SECRET_USER, SECRET_PASS));
  const lines: string[] = [];
  let directCalls = 0;
  const net1 = createAccountNet({
    lookup: async () => ({ kind: "proxy", proxy: { server: `http://127.0.0.1:${proxy.port}`, username: SECRET_USER, password: SECRET_PASS } }),
    direct: async () => {
      directCalls += 1;
      return new Response("directo");
    },
    log: (line) => lines.push(line),
  });
  try {
    const fetchA = net1.fetchFor("acc_1", "api2-lectura");
    const response = await fetchA(`http://127.0.0.1:${target.port}/api2/v2/users/me`, { headers: { "user-agent": "UA-Mac" } });
    assert.equal(response.status, 200);
    const body = await response.json() as { path: string; ua: string };
    assert.equal(body.path, "/api2/v2/users/me");
    assert.equal(body.ua, "UA-Mac");
    assert.equal(proxy.tunnels.length, 1, "la petición tiene que pasar por el proxy");
    assert.equal(directCalls, 0, "nunca sale por la IP del servidor");
    assert.deepEqual(lines, ["[fanlink:red] cuenta=acc_1 tipo=api2-lectura salida=proxy"]);
    // Segunda petición del mismo tipo: misma conexión de proxy, sin repetir la línea.
    await (await fetchA(`http://127.0.0.1:${target.port}/otra`)).text();
    assert.equal(lines.length, 1);
    await (await net1.fetchFor("acc_1", "cdn")(`http://127.0.0.1:${target.port}/thumb.jpg`)).text();
    assert.equal(lines[1], "[fanlink:red] cuenta=acc_1 tipo=cdn salida=proxy");
    for (const line of lines) {
      assert.equal(line.includes(SECRET_USER) || line.includes(SECRET_PASS) || line.includes(String(proxy.port)), false);
    }
  } finally {
    await net1.close();
    await proxy.close();
    await target.close();
  }
});

test("proxy caído: error claro, proxy=fallo en el log y NO cae a la IP directa", { timeout: 20_000 }, async () => {
  const deadPort = await freePort();
  const lines: string[] = [];
  let directCalls = 0;
  const net1 = createAccountNet({
    lookup: async () => ({ kind: "proxy", proxy: { server: `http://127.0.0.1:${deadPort}`, username: SECRET_USER, password: SECRET_PASS } }),
    direct: async () => {
      directCalls += 1;
      return new Response("directo");
    },
    log: (line) => lines.push(line),
  });
  try {
    await assert.rejects(
      net1.fetchFor("acc_2", "api2-envio")("http://127.0.0.1:1/api2/v2/chats/1/messages", { method: "POST" }),
      (error: unknown) => isProxyFailure(error) && (error as Error).message === PROXY_FAILED_LABEL,
    );
    assert.equal(directCalls, 0);
    const fail = lines.find((line) => line.includes("proxy=fallo"));
    assert.ok(fail, "falta la línea proxy=fallo");
    assert.match(fail, /^\[fanlink:red\] proxy=fallo cuenta=acc_2 tipo=api2-envio motivo=[A-Za-z0-9_-]+ salida=ninguna$/);
    assert.equal(lines.join("\n").includes(SECRET_PASS), false);
  } finally {
    await net1.close();
  }
});

test("proxy que rechaza la clave (407): proxy=fallo motivo=http-407 y sin salida directa", { timeout: 20_000 }, async () => {
  const target = await startTarget();
  const proxy = await startProxy(basic(SECRET_USER, "otra"));
  const lines: string[] = [];
  let directCalls = 0;
  const net1 = createAccountNet({
    lookup: async () => ({ kind: "proxy", proxy: { server: `http://127.0.0.1:${proxy.port}`, username: SECRET_USER, password: SECRET_PASS } }),
    direct: async () => {
      directCalls += 1;
      return new Response("directo");
    },
    log: (line) => lines.push(line),
  });
  try {
    await assert.rejects(net1.fetchFor("acc_3", "boveda")(`http://127.0.0.1:${target.port}/api2/v2/vault/media`), isProxyFailure);
    assert.equal(directCalls, 0);
    assert.ok(lines.some((line) => line.includes("proxy=fallo cuenta=acc_3 tipo=boveda motivo=http-407")), lines.join("\n"));
  } finally {
    await net1.close();
    await proxy.close();
    await target.close();
  }
});

test("en el servidor, sin proxy: no sale directa y lanza ProxyFailedError", async () => {
  const lines: string[] = [];
  let directCalls = 0;
  const net1 = createAccountNet({
    requireProxy: true,
    lookup: async () => ({ kind: "none" }),
    direct: async () => {
      directCalls += 1;
      return new Response("ok");
    },
    log: (line) => lines.push(line),
  });
  await assert.rejects(net1.fetchFor("acc_4", "avisos")("https://onlyfans.com/api2/v2/users/notifications"), isProxyFailure);
  assert.equal(directCalls, 0);
  assert.ok(lines.some((line) => line.includes("proxy=fallo cuenta=acc_4 tipo=avisos motivo=proxy-falta salida=ninguna")), lines.join("\n"));
});

test("en el Mac, sin proxy configurado: sale directa y lo dice el log", async () => {
  const lines: string[] = [];
  let directCalls = 0;
  const net1 = createAccountNet({
    requireProxy: false,
    lookup: async () => ({ kind: "none" }),
    direct: async () => {
      directCalls += 1;
      return new Response("ok");
    },
    log: (line) => lines.push(line),
  });
  const response = await net1.fetchFor("acc_4", "avisos")("https://onlyfans.com/api2/v2/users/notifications");
  assert.equal(await response.text(), "ok");
  assert.equal(directCalls, 1);
  assert.deepEqual(lines, ["[fanlink:red] cuenta=acc_4 tipo=avisos salida=directa"]);
});

test("fichero de proxy ilegible: se trata como proxy caído, nunca como directo", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fanlink-net-"));
  try {
    await mkdir(path.join(dir, "proxies"), { recursive: true });
    await writeFile(path.join(dir, "proxies", "acc_5.bin"), Buffer.from("basura"));
    const lookup = diskProxyLookup(dir, randomBytes(32));
    assert.deepEqual(await lookup("acc_5"), { kind: "broken" });
    assert.deepEqual(await lookup("acc_sin"), { kind: "none" });
    // Sin clave de sesión pero con fichero: tampoco directo.
    assert.deepEqual(await diskProxyLookup(dir, null)("acc_5"), { kind: "broken" });
    const lines: string[] = [];
    let directCalls = 0;
    const net1 = createAccountNet({ lookup, direct: async () => { directCalls += 1; return new Response(""); }, log: (line) => lines.push(line) });
    await assert.rejects(net1.fetchFor("acc_5", "cdn")("https://cdn2.onlyfans.com/x.jpg"), isProxyFailure);
    assert.equal(directCalls, 0);
    assert.ok(lines.some((line) => line.includes("proxy=fallo cuenta=acc_5 tipo=cdn motivo=proxy-ilegible")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("lee el proxy cifrado igual que el navegador y detecta el cambio de fichero", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fanlink-net-"));
  const key = randomBytes(32);
  try {
    const file = path.join(dir, "proxies", "acc_6.bin");
    await writeAccountProxy(file, { server: "http://10.0.0.1:8080", username: SECRET_USER, password: SECRET_PASS }, key);
    const lookup = diskProxyLookup(dir, key);
    const first = await lookup("acc_6");
    assert.equal(first.kind, "proxy");
    assert.equal(first.kind === "proxy" && first.proxy.server, "http://10.0.0.1:8080");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writeAccountProxy(file, { server: "socks5://10.0.0.2:1080", username: null, password: null }, key);
    const second = await lookup("acc_6");
    assert.equal(second.kind === "proxy" && second.proxy.server, "socks5://10.0.0.2:1080");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("una petición cancelada por el cliente no cuenta como fallo del proxy", async () => {
  const lines: string[] = [];
  const net1 = createAccountNet({
    lookup: async () => ({ kind: "proxy", proxy: { server: "http://127.0.0.1:9", username: null, password: null } }),
    proxied: () => ({
      fetch: (async () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }) as typeof fetch,
      close: async () => undefined,
    }),
    log: (line) => lines.push(line),
  });
  await assert.rejects(net1.fetchFor("acc_7", "cdn")("https://cdn2.onlyfans.com/v.mp4"), (error: Error) => error.name === "AbortError");
  assert.equal(lines.some((line) => line.includes("proxy=fallo")), false);
});

test("el motivo del fallo es un código corto, nunca el texto con la URL del proxy", () => {
  const leaky = new Error(`connect ECONNREFUSED http://${SECRET_USER}:${SECRET_PASS}@1.2.3.4:8080`);
  (leaky as { code?: string }).code = "ECONNREFUSED";
  assert.equal(failureMotivo(new TypeError("fetch failed", { cause: leaky })), "ECONNREFUSED");
  assert.equal(failureMotivo(new Error(`algo raro ${SECRET_PASS}`)), "red");
  assert.equal(failureMotivo(new Error("Proxy response (407) !== 200 when HTTP Tunneling")), "http-407");
});

test("SessionManager: netFetch lee el proxy de la cuenta del mismo fichero que Chrome y nunca sale directo si falla", { timeout: 30_000 }, async () => {
  const dataDir = await tempDataDir();
  const fixture = await startFixture();
  const target = await startTarget();
  const proxy = await startProxy(basic(SECRET_USER, SECRET_PASS));
  const created = await createSessionRuntime({
    config: testConfig(dataDir),
    site: fixture.site,
    browserFactory: recordingFactory([]),
    displayEnv: testDisplay,
  });
  const original = console.info;
  const lines: string[] = [];
  console.info = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    const key = testConfig(dataDir).sessionKey!;
    const file = path.join(dataDir, "proxies", "acc_sm.bin");
    await writeAccountProxy(file, { server: `http://127.0.0.1:${proxy.port}`, username: SECRET_USER, password: SECRET_PASS }, key);
    const response = await created.sessions.netFetch("acc_sm", "api2-lectura")(`http://127.0.0.1:${target.port}/api2/v2/users/me`);
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(proxy.tunnels.length, 1);
    assert.equal(await created.sessions.hasAccountProxy("acc_sm"), true);

    // El proxy se cae: error y proxy=fallo; nada sale por la IP del servidor.
    await proxy.close();
    await assert.rejects(created.sessions.netFetch("acc_sm", "cdn")(`http://127.0.0.1:${target.port}/thumb.jpg`), isProxyFailure);

    // Fichero roto: cuenta como proxy (no directa) y tampoco sale.
    await writeFile(file, Buffer.from("roto"));
    assert.equal(await created.sessions.hasAccountProxy("acc_sm"), true);
    await assert.rejects(created.sessions.netFetch("acc_sm", "boveda")(`http://127.0.0.1:${target.port}/x`), isProxyFailure);

    const joined = lines.join("\n");
    assert.match(joined, /\[fanlink:red\] cuenta=acc_sm tipo=api2-lectura salida=proxy/);
    assert.match(joined, /\[fanlink:red\] proxy=fallo cuenta=acc_sm tipo=cdn motivo=\S+ salida=ninguna/);
    assert.match(joined, /\[fanlink:red\] proxy=fallo cuenta=acc_sm tipo=boveda motivo=proxy-ilegible salida=ninguna/);
    assert.equal(joined.includes(SECRET_PASS) || joined.includes(SECRET_USER), false);
  } finally {
    console.info = original;
    await created.close();
    await proxy.close().catch(() => undefined);
    await target.close();
    await fixture.close();
    await removeDir(dataDir);
  }
});

test("duración de cada llamada api2: ruta sin query ni ids, método, estado y ms, sin secretos", async () => {
  const lines: string[] = [];
  let clock = 1_000;
  const net1 = createAccountNet({
    lookup: async () => ({ kind: "none" }),
    direct: async () => {
      clock += 360;
      return new Response("{}", { status: 200 });
    },
    log: (line) => lines.push(line),
    now: () => clock,
    requireProxy: false,
    timing: true,
  });
  await net1.fetchFor("acc_1", "api2-lectura")("https://onlyfans.com/api2/v2/chats/28022478/messages?limit=10&sign=SECRETO");
  const call = lines.find((line) => line.includes("llamada"));
  assert.equal(call, "[fanlink:red] llamada cuenta=acc_1 tipo=api2-lectura GET /api2/v2/chats/:id/messages status=200 ms=360 salida=directa");
  assert.equal(lines.join("\n").includes("SECRETO"), false);
  await net1.fetchFor("acc_1", "cdn")("https://cdn.onlyfans.com/a.jpg");
  assert.equal(lines.filter((line) => line.includes("llamada")).length, 1, "el cdn no se registra");
  assert.equal(timingPath("no es url"), "?");
});
