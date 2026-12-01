import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { writeAccountProxy } from "../proxy.ts";
import {
  PROXY_BIN_UNREADABLE,
  PROXY_IN_USE,
  PROXY_NONE_FREE,
  PROXY_POOL_INVALID,
  PROXY_POOL_MISSING,
  PROXY_POOL_UNREADABLE,
  assignFreeProxy,
  firstFreeProxy,
  loadProxyPool,
  occupiedProxyServers,
  parseProxyPool,
  parseProxyHost,
  poolFromPorts,
  proxyServerKey,
  resolveProxyPoolFromEnv,
  saveAccountProxyExclusive,
  writeProxyPoolFile,
} from "../proxy-pool.ts";
import { removeDir, tempDataDir, TEST_SESSION_KEY } from "./helpers.ts";

const SECRET = "clave-inventario-no-log";

function entry(port: number, user = "usuario") {
  return { server: `http://127.0.0.1:${port}`, username: user, password: SECRET };
}

test("parseProxyPool acepta la lista y quita servidores repetidos", () => {
  const pool = parseProxyPool([entry(9001), entry(9001, "otro"), entry(9002)]);
  assert.deepEqual(
    pool.map((item) => item.server),
    ["http://127.0.0.1:9001", "http://127.0.0.1:9002"],
  );
});

test("parseProxyPool rechaza un inventario inválido sin devolver secretos", () => {
  assert.throws(() => parseProxyPool({ server: "http://127.0.0.1:9" }), { message: PROXY_POOL_INVALID });
  try {
    parseProxyPool([{ server: "ftp://127.0.0.1:9", username: SECRET, password: SECRET }]);
    assert.fail("tenía que fallar");
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    assert.equal(text, PROXY_POOL_INVALID);
    assert.equal(text.includes(SECRET), false);
  }
});

test("proxyServerKey iguala mayúsculas, localhost y otro esquema, y no resuelve DNS", () => {
  const a = proxyServerKey("http://127.0.0.1:9001");
  assert.equal(a, proxyServerKey("HTTP://127.0.0.1:9001"));
  assert.equal(a, proxyServerKey("http://localhost:9001"));
  assert.equal(a, proxyServerKey("socks5://127.0.0.1:9001"));
  assert.equal(a, proxyServerKey("http://[::1]:9001"));
  assert.equal(a, "127.0.0.1:9001");
  assert.equal(proxyServerKey("http://gate.proveedor.test:10001"), "gate.proveedor.test:10001");
});

test("poolFromPorts monta un proxy por puerto, rango o lista, e ignora el puerto del host", () => {
  assert.equal(parseProxyHost("127.0.0.1").protocol, "http:");
  const pool = poolFromPorts("http://127.0.0.1:1", "9001, 9001, 9002", "usuario", SECRET);
  assert.deepEqual(
    pool.map((item) => item.server),
    ["http://127.0.0.1:9001", "http://127.0.0.1:9002"],
  );
  assert.equal(pool[0]?.password, SECRET);
  const ranged = poolFromPorts("127.0.0.1", "9001-9003,9005", "usuario", SECRET);
  assert.deepEqual(
    ranged.map((item) => item.server),
    ["http://127.0.0.1:9001", "http://127.0.0.1:9002", "http://127.0.0.1:9003", "http://127.0.0.1:9005"],
  );
  assert.throws(() => poolFromPorts("127.0.0.1", "9003-9001"), { message: PROXY_POOL_INVALID });
});

test("resolveProxyPoolFromEnv lee host, puertos y credenciales DECODO, o dice que falta", () => {
  const ports = resolveProxyPoolFromEnv({
    FANLINK_PROXY_HOST: "127.0.0.1",
    FANLINK_PROXY_PORTS: "9003-9004",
    DECODO_PROXY_USER: "usuario",
    DECODO_PROXY_PASS: SECRET,
  });
  assert.equal(ports.ok, true);
  if (ports.ok) {
    assert.equal(ports.source, "env-ports");
    assert.deepEqual(
      ports.entries.map((item) => item.server),
      ["http://127.0.0.1:9003", "http://127.0.0.1:9004"],
    );
    assert.equal(ports.entries[0]?.username, "usuario");
    assert.equal(ports.entries[0]?.password, SECRET);
  }

  const missing = resolveProxyPoolFromEnv({});
  assert.equal(missing.ok, false);
  assert.equal("missing" in missing && missing.missing, true);

  const half = resolveProxyPoolFromEnv({ FANLINK_PROXY_HOST: "127.0.0.1" });
  assert.equal(half.ok, false);
  assert.equal("error" in half && half.error, PROXY_POOL_INVALID);
});

test("loadProxyPool prefiere el fichero cifrado y no cae a las variables si no se puede leer", async () => {
  const dataDir = await tempDataDir();
  try {
    const env = {
      FANLINK_PROXY_HOST: "127.0.0.1",
      FANLINK_PROXY_PORTS: "9100",
      DECODO_PROXY_USER: "usuario",
      DECODO_PROXY_PASS: SECRET,
    };
    await assert.rejects(loadProxyPool(dataDir, TEST_SESSION_KEY, {}), { message: PROXY_POOL_MISSING });

    const fromEnv = await loadProxyPool(dataDir, TEST_SESSION_KEY, env);
    assert.equal(fromEnv.source, "env-ports");
    assert.equal(fromEnv.entries[0]?.server, "http://127.0.0.1:9100");

    await writeProxyPoolFile(path.join(dataDir, "proxy-pool.bin"), [entry(9200)], TEST_SESSION_KEY);
    const fromFile = await loadProxyPool(dataDir, TEST_SESSION_KEY, env);
    assert.equal(fromFile.source, "file");
    assert.equal(fromFile.entries[0]?.server, "http://127.0.0.1:9200");

    const otherKey = Buffer.alloc(32, 9);
    await assert.rejects(loadProxyPool(dataDir, otherKey, env), { message: PROXY_POOL_UNREADABLE });
    await assert.rejects(loadProxyPool(dataDir, null, env), { message: PROXY_POOL_UNREADABLE });
  } finally {
    await removeDir(dataDir);
  }
});

test("occupiedProxyServers lista servidores usados y firstFreeProxy coge el primero libre", async () => {
  const dataDir = await tempDataDir();
  try {
    const used = randomUUID();
    await mkdir(path.join(dataDir, "proxies"), { recursive: true });
    await writeAccountProxy(path.join(dataDir, "proxies", `${used}.bin`), entry(9001), TEST_SESSION_KEY);
    const occupied = await occupiedProxyServers(dataDir, TEST_SESSION_KEY);
    assert.equal(occupied.get(await proxyServerKey("http://127.0.0.1:9001")), used);
    const pool = parseProxyPool([entry(9001), entry(9002), entry(9003)]);
    const free = await firstFreeProxy(pool, occupied);
    assert.equal(free?.server, "http://127.0.0.1:9002");
    assert.equal(await firstFreeProxy(parseProxyPool([entry(9001)]), occupied), null);
  } finally {
    await removeDir(dataDir);
  }
});

test("assignFreeProxy escribe el primer libre y no cambia uno ya asignado", async () => {
  const dataDir = await tempDataDir();
  try {
    const env = { FANLINK_PROXY_HOST: "127.0.0.1", FANLINK_PROXY_PORTS: "9001-9002", DECODO_PROXY_USER: "usuario", DECODO_PROXY_PASS: SECRET };
    const first = randomUUID();
    const second = randomUUID();
    const assigned = await assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: first, env });
    assert.equal(assigned.created, true);
    assert.equal(assigned.proxy.server, "http://127.0.0.1:9001");
    const again = await assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: first, env });
    assert.equal(again.created, false);
    assert.equal(again.proxy.server, "http://127.0.0.1:9001");
    const other = await assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: second, env });
    assert.equal(other.created, true);
    assert.equal(other.proxy.server, "http://127.0.0.1:9002");
    const third = randomUUID();
    await assert.rejects(assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: third, env }), {
      message: PROXY_NONE_FREE,
    });
    await saveAccountProxyExclusive({ dataDir, key: TEST_SESSION_KEY, accountId: first, proxy: null });
    const reused = await assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: third, env });
    assert.equal(reused.created, true);
    assert.equal(reused.proxy.server, "http://127.0.0.1:9001");
  } finally {
    await removeDir(dataDir);
  }
});

test("assignFreeProxy en paralelo no comparte el mismo servidor", async () => {
  const dataDir = await tempDataDir();
  try {
    const env = { FANLINK_PROXY_HOST: "127.0.0.1", FANLINK_PROXY_PORTS: "9001-9002", DECODO_PROXY_USER: "usuario", DECODO_PROXY_PASS: SECRET };
    const left = randomUUID();
    const right = randomUUID();
    const results = await Promise.all([
      assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: left, env }),
      assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: right, env }),
    ]);
    const servers = results.map((item) => item.proxy.server).sort();
    assert.deepEqual(servers, ["http://127.0.0.1:9001", "http://127.0.0.1:9002"]);
  } finally {
    await removeDir(dataDir);
  }
});

test("saveAccountProxyExclusive rechaza un server usado por otra cuenta y permite quitarlo", async () => {
  const dataDir = await tempDataDir();
  try {
    const owner = randomUUID();
    const other = randomUUID();
    await saveAccountProxyExclusive({ dataDir, key: TEST_SESSION_KEY, accountId: owner, proxy: entry(9001) });
    await assert.rejects(
      saveAccountProxyExclusive({
        dataDir,
        key: TEST_SESSION_KEY,
        accountId: other,
        proxy: { server: "HTTP://127.0.0.1:9001", username: "otro", password: "otra" },
      }),
      { message: PROXY_IN_USE },
    );
    await saveAccountProxyExclusive({ dataDir, key: TEST_SESSION_KEY, accountId: owner, proxy: entry(9001, "mismo") });
    await saveAccountProxyExclusive({ dataDir, key: TEST_SESSION_KEY, accountId: owner, proxy: null });
    const taken = await saveAccountProxyExclusive({
      dataDir,
      key: TEST_SESSION_KEY,
      accountId: other,
      proxy: entry(9001),
    });
    assert.equal(taken?.server, "http://127.0.0.1:9001");
  } finally {
    await removeDir(dataDir);
  }
});

test("los errores del inventario no incluyen usuario, contraseña ni el host", async () => {
  const dataDir = await tempDataDir();
  try {
    const env = {
      FANLINK_PROXY_HOST: `host-secreto-${SECRET}.invalid`,
      FANLINK_PROXY_PORTS: "no-es-un-puerto",
      DECODO_PROXY_USER: "usuario",
      DECODO_PROXY_PASS: SECRET,
    };
    await assert.rejects(loadProxyPool(dataDir, TEST_SESSION_KEY, env), { message: PROXY_POOL_INVALID });
    try {
      await loadProxyPool(dataDir, TEST_SESSION_KEY, env);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      assert.equal(text.includes(SECRET), false);
      assert.equal(text.includes("host-secreto"), false);
    }
  } finally {
    await removeDir(dataDir);
  }
});

test("un .bin ilegible no cuenta como libre: error claro", async () => {
  const dataDir = await tempDataDir();
  try {
    await mkdir(path.join(dataDir, "proxies"), { recursive: true });
    await writeFile(path.join(dataDir, "proxies", "nota.bin"), "no-es-una-cuenta");
    await assert.rejects(occupiedProxyServers(dataDir, TEST_SESSION_KEY), { message: PROXY_BIN_UNREADABLE });
    const used = "00000000-0000-4000-8000-000000000009";
    await writeAccountProxy(path.join(dataDir, "proxies", `${used}.bin`), entry(9001), Buffer.alloc(32, 9));
    await assert.rejects(
      assignFreeProxy({
        dataDir,
        key: TEST_SESSION_KEY,
        accountId: "00000000-0000-4000-8000-00000000000a",
        env: { FANLINK_PROXY_HOST: "127.0.0.1", FANLINK_PROXY_PORTS: "9001-9002", DECODO_PROXY_USER: "usuario", DECODO_PROXY_PASS: SECRET },
      }),
      { message: PROXY_BIN_UNREADABLE },
    );
  } finally {
    await removeDir(dataDir);
  }
});

test("20 altas simultáneas no repiten puerto y al borrar el puerto vuelve al pool", async () => {
  const dataDir = await tempDataDir();
  try {
    const env = {
      FANLINK_PROXY_HOST: "127.0.0.1",
      FANLINK_PROXY_PORTS: "9001-9020",
      DECODO_PROXY_USER: "usuario",
      DECODO_PROXY_PASS: SECRET,
    };
    const ids = Array.from({ length: 20 }, () => randomUUID());
    const results = await Promise.all(ids.map((accountId) => assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId, env })));
    const servers = results.map((item) => item.proxy.server);
    assert.equal(new Set(servers).size, 20);
    const extra = randomUUID();
    await assert.rejects(assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: extra, env }), { message: PROXY_NONE_FREE });
    await saveAccountProxyExclusive({ dataDir, key: TEST_SESSION_KEY, accountId: ids[0]!, proxy: null });
    const reused = await assignFreeProxy({ dataDir, key: TEST_SESSION_KEY, accountId: extra, env });
    assert.equal(reused.created, true);
    assert.equal(reused.proxy.server, "http://127.0.0.1:9001");
  } finally {
    await removeDir(dataDir);
  }
});
