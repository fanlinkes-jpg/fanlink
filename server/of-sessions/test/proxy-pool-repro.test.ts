import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { readAccountProxy, writeAccountProxy } from "../proxy.ts";
import {
  PROXY_BIN_UNREADABLE,
  PROXY_IN_USE,
  PROXY_NONE_FREE,
  PROXY_RESERVE_GRACE_MS,
  assignFreeProxy,
  proxyServerKey,
  reconcileProxyReservations,
  saveAccountProxyExclusive,
} from "../proxy-pool.ts";
import { removeAccountFiles } from "../store/account-cleanup.mjs";
import { removeDir, tempDataDir, TEST_SESSION_KEY } from "./helpers.ts";

const env = (ports: string) => ({
  FANLINK_PROXY_HOST: "http://proxy.example",
  FANLINK_PROXY_PORTS: ports,
  DECODO_PROXY_USER: "u",
  DECODO_PROXY_PASS: "p",
});
const key = TEST_SESSION_KEY;
const poolModule = fileURLToPath(new URL("../proxy-pool.ts", import.meta.url));

test("R3 alias de host y otro esquema se rechazan como el mismo puerto", async () => {
  const dataDir = await tempDataDir();
  try {
    await saveAccountProxyExclusive({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000001",
      proxy: { server: "http://127.0.0.1:10001", username: "u", password: "p" },
    });
    const same = await saveAccountProxyExclusive({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000002",
      proxy: { server: "http://127.0.0.1:10001" },
    }).then(
      () => "ACEPTADO",
      (error: Error) => error.message,
    );
    const upper = await saveAccountProxyExclusive({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000003",
      proxy: { server: "HTTP://127.0.0.1:10001" },
    }).then(
      () => "ACEPTADO",
      (error: Error) => error.message,
    );
    const alias = await saveAccountProxyExclusive({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000004",
      proxy: { server: "http://localhost:10001" },
    }).then(
      () => "ACEPTADO",
      (error: Error) => error.message,
    );
    const scheme = await saveAccountProxyExclusive({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000005",
      proxy: { server: "socks5://127.0.0.1:10001" },
    }).then(
      () => "ACEPTADO",
      (error: Error) => error.message,
    );
    assert.equal(same, PROXY_IN_USE);
    assert.equal(upper, PROXY_IN_USE);
    assert.equal(alias, PROXY_IN_USE);
    assert.equal(scheme, PROXY_IN_USE);
    assert.equal(await proxyServerKey("http://localhost:10001"), await proxyServerKey("socks5://127.0.0.1:10001"));
  } finally {
    await removeDir(dataDir);
  }
});

test("R6 liberar al borrar (removeAccountFiles) y reasignar, incluida la reserva", async () => {
  const dataDir = await tempDataDir();
  try {
    const a = await assignFreeProxy({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000006",
      env: env("10001"),
    });
    removeAccountFiles(dataDir, ["00000000-0000-4000-8000-000000000006"]);
    const reserved = await readdir(path.join(dataDir, "proxies", "ports")).catch(() => []);
    assert.equal(reserved.length, 0);
    const b = await assignFreeProxy({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000007",
      env: env("10001"),
    });
    assert.equal(a.proxy.server, "http://proxy.example:10001");
    assert.equal(b.proxy.server, "http://proxy.example:10001");
  } finally {
    await removeDir(dataDir);
  }
});

test("R7 un .bin ilegible no cuenta como libre", async () => {
  const dataDir = await tempDataDir();
  try {
    await writeAccountProxy(
      path.join(dataDir, "proxies", "00000000-0000-4000-8000-000000000099.bin"),
      { server: "http://proxy.example:10001", username: "u", password: "p" },
      Buffer.alloc(32, 9),
    );
    await assert.rejects(
      assignFreeProxy({
        dataDir,
        key,
        accountId: "00000000-0000-4000-8000-000000000009",
        env: env("10001-10002"),
      }),
      { message: PROXY_BIN_UNREADABLE },
    );
    await assert.rejects(
      saveAccountProxyExclusive({
        dataDir,
        key,
        accountId: "00000000-0000-4000-8000-000000000003",
        proxy: { server: "http://proxy.example:10001" },
      }),
      { message: PROXY_BIN_UNREADABLE },
    );
  } finally {
    await removeDir(dataDir);
  }
});

test("R8 dos procesos a la vez sobre el mismo data dir (1 puerto libre), 15 rondas", { timeout: 120_000 }, async () => {
  const child = (dataDir: string, id: string) =>
    new Promise<string>((resolve) => {
      const code = `import { assignFreeProxy } from ${JSON.stringify(poolModule)};
      assignFreeProxy({ dataDir: ${JSON.stringify(dataDir)}, key: Buffer.alloc(32, 7), accountId: ${JSON.stringify(id)}, env: { FANLINK_PROXY_HOST: "http://proxy.example", FANLINK_PROXY_PORTS: "10001", DECODO_PROXY_USER: "u", DECODO_PROXY_PASS: "p" } })
      .then((r) => console.log("OK " + r.proxy.server), (e) => console.log("ERR " + e.message));`;
      const proc = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      let out = "";
      proc.stdout.on("data", (chunk) => {
        out += chunk;
      });
      proc.on("close", () => resolve(out.trim()));
    });
  let doubles = 0;
  for (let i = 0; i < 15; i += 1) {
    const dataDir = await tempDataDir();
    const [left, right] = await Promise.all([
      child(dataDir, "00000000-0000-4000-8000-000000000001"),
      child(dataDir, "00000000-0000-4000-8000-000000000002"),
    ]);
    const files = await readdir(path.join(dataDir, "proxies")).catch(() => []);
    const servers = (
      await Promise.all(files.filter((name) => name.endsWith(".bin")).map((name) => readAccountProxy(path.join(dataDir, "proxies", name), key)))
    )
      .filter(Boolean)
      .map((proxy) => proxy!.server);
    if (new Set(servers).size !== servers.length || servers.length > 1) doubles += 1;
    assert.equal(new Set(servers).size, servers.length, `ronda ${i}: ${left} | ${right} -> ${servers.join(",")}`);
    const oks = [left, right].filter((line) => line.startsWith("OK ")).length;
    const errs = [left, right].filter((line) => line.startsWith("ERR ")).length;
    assert.equal(oks + errs, 2);
    assert.equal(oks, 1);
    assert.equal(errs, 1);
    await removeDir(dataDir);
  }
  assert.equal(doubles, 0);
});

test("R7b .bin legado legible sin reserva: el personalizado y el alta no lo duplican", async () => {
  const dataDir = await tempDataDir();
  try {
    const legacy = "00000000-0000-4000-8000-000000000001";
    await writeAccountProxy(
      path.join(dataDir, "proxies", `${legacy}.bin`),
      { server: "http://10.9.9.9:10001", username: "u", password: "p" },
      key,
    );
    await assert.rejects(
      saveAccountProxyExclusive({
        dataDir,
        key,
        accountId: "00000000-0000-4000-8000-000000000002",
        proxy: { server: "http://10.9.9.9:10001" },
      }),
      { message: PROXY_IN_USE },
    );
    const migrated = await reconcileProxyReservations({ dataDir, key, knownAccountIds: [legacy] });
    assert.equal(migrated.migrated, 1);
    const reserved = await readdir(path.join(dataDir, "proxies", "ports"));
    assert.equal(reserved.includes("10.9.9.9_10001"), true);
    const auto = await assignFreeProxy({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000003",
      env: { FANLINK_PROXY_HOST: "http://10.9.9.9", FANLINK_PROXY_PORTS: "10001-10002", DECODO_PROXY_USER: "u", DECODO_PROXY_PASS: "p" },
    });
    assert.equal(auto.proxy.server, "http://10.9.9.9:10002");
  } finally {
    await removeDir(dataDir);
  }
});

test("R8b knownAccountIds protege una reserva sin .bin; solo se barre si la cuenta ya no está y no es reciente", async () => {
  const portsEnv = { FANLINK_PROXY_HOST: "http://10.9.9.9", FANLINK_PROXY_PORTS: "10001", DECODO_PROXY_USER: "u", DECODO_PROXY_PASS: "p" };
  const owner = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  const dataDir = await tempDataDir();
  try {
    await mkdir(path.join(dataDir, "proxies", "ports"), { recursive: true });
    const fresh = path.join(dataDir, "proxies", "ports", "10.9.9.9_10001");
    await writeFile(fresh, owner);
    const oldStamp = new Date(Date.now() - PROXY_RESERVE_GRACE_MS - 1_000);
    await utimes(fresh, oldStamp, oldStamp);
    const kept = await reconcileProxyReservations({ dataDir, key, knownAccountIds: [owner, other] });
    assert.equal(kept.swept, 0);
    assert.deepEqual(await readdir(path.join(dataDir, "proxies", "ports")), ["10.9.9.9_10001"]);
    await assert.rejects(assignFreeProxy({ dataDir, key, accountId: other, env: portsEnv }), { message: PROXY_NONE_FREE });
  } finally {
    await removeDir(dataDir);
  }
  const staleDir = await tempDataDir();
  try {
    const file = path.join(staleDir, "proxies", "ports", "10.9.9.9_10001");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, owner);
    const stale = new Date(Date.now() - PROXY_RESERVE_GRACE_MS - 1_000);
    await utimes(file, stale, stale);
    const swept = await reconcileProxyReservations({ dataDir: staleDir, key, knownAccountIds: [other] });
    assert.equal(swept.swept, 1);
    assert.deepEqual(await readdir(path.join(staleDir, "proxies", "ports")), []);
    const otra = await assignFreeProxy({ dataDir: staleDir, key, accountId: other, env: portsEnv });
    assert.equal(otra.proxy.server, "http://10.9.9.9:10001");
  } finally {
    await removeDir(staleDir);
  }
});

test("R8c DNS que rota IPs no desdobla el mismo host:puerto", async () => {
  const require = createRequire(import.meta.url);
  const dnsp = require("node:dns/promises") as { lookup: (...args: unknown[]) => Promise<unknown> };
  const orig = dnsp.lookup;
  let n = 0;
  dnsp.lookup = async () => ({ address: `203.0.113.${(n++ % 12) + 1}`, family: 4 });
  syncBuiltinESMExports();
  const dataDir = await tempDataDir();
  const gateEnv = {
    FANLINK_PROXY_HOST: "http://gate.proveedor.test",
    FANLINK_PROXY_PORTS: "10001",
    DECODO_PROXY_USER: "u",
    DECODO_PROXY_PASS: "p",
  };
  try {
    assert.equal(proxyServerKey("http://gate.proveedor.test:10001"), "gate.proveedor.test:10001");
    const a = await assignFreeProxy({
      dataDir,
      key,
      accountId: "00000000-0000-4000-8000-000000000001",
      env: gateEnv,
    });
    assert.equal(a.proxy.server, "http://gate.proveedor.test:10001");
    await assert.rejects(
      assignFreeProxy({
        dataDir,
        key,
        accountId: "00000000-0000-4000-8000-000000000002",
        env: gateEnv,
      }),
      { message: PROXY_NONE_FREE },
    );
    await assert.rejects(
      saveAccountProxyExclusive({
        dataDir,
        key,
        accountId: "00000000-0000-4000-8000-000000000003",
        proxy: { server: "http://gate.proveedor.test:10001" },
      }),
      { message: PROXY_IN_USE },
    );
    assert.equal(n, 0);
    const reserved = await readdir(path.join(dataDir, "proxies", "ports"));
    assert.deepEqual(reserved, ["gate.proveedor.test_10001"]);
  } finally {
    dnsp.lookup = orig;
    syncBuiltinESMExports();
    await removeDir(dataDir);
  }
});

test("CARRERA un segundo proceso no barre una reserva en curso de una cuenta conocida", { timeout: 60_000 }, async () => {
  const dataDir = await tempDataDir();
  const owner = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  try {
    await mkdir(path.join(dataDir, "proxies", "ports"), { recursive: true, mode: 0o700 });
    await writeFile(path.join(dataDir, "proxies", "ports", "10.9.9.9_10001"), owner, { mode: 0o600 });
    const child = await new Promise<string>((resolve) => {
      const code = `import { reconcileProxyReservations } from ${JSON.stringify(poolModule)};
        reconcileProxyReservations({ dataDir: ${JSON.stringify(dataDir)}, key: Buffer.alloc(32, 7), knownAccountIds: [${JSON.stringify(owner)}] })
        .then((r) => console.log(JSON.stringify(r)), (e) => console.log("ERR " + e.message));`;
      const proc = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      let out = "";
      proc.stdout.on("data", (chunk) => {
        out += chunk;
      });
      proc.on("close", () => resolve(out.trim()));
    });
    const result = JSON.parse(child) as { swept: number };
    assert.equal(result.swept, 0);
    assert.deepEqual(await readdir(path.join(dataDir, "proxies", "ports")), ["10.9.9.9_10001"]);
    await writeAccountProxy(
      path.join(dataDir, "proxies", `${owner}.bin`),
      { server: "http://10.9.9.9:10001", username: "u", password: "p" },
      key,
    );
    await assert.rejects(
      assignFreeProxy({
        dataDir,
        key,
        accountId: other,
        env: { FANLINK_PROXY_HOST: "http://10.9.9.9", FANLINK_PROXY_PORTS: "10001", DECODO_PROXY_USER: "u", DECODO_PROXY_PASS: "p" },
      }),
      { message: PROXY_NONE_FREE },
    );
  } finally {
    await removeDir(dataDir);
  }
});

test("migración: un .bin duplicado queda sin reserva y se registra en el log", async () => {
  const dataDir = await tempDataDir();
  const lines: string[] = [];
  const orig = console.info;
  console.info = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    await writeAccountProxy(
      path.join(dataDir, "proxies", "00000000-0000-4000-8000-000000000001.bin"),
      { server: "http://10.9.9.9:10001", username: "u", password: "p" },
      key,
    );
    await writeAccountProxy(
      path.join(dataDir, "proxies", "00000000-0000-4000-8000-000000000002.bin"),
      { server: "http://10.9.9.9:10001", username: "secreto", password: "clave-oculta" },
      key,
    );
    const first = await reconcileProxyReservations({
      dataDir,
      key,
      knownAccountIds: ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
    });
    const second = await reconcileProxyReservations({
      dataDir,
      key,
      knownAccountIds: ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
    });
    assert.equal(first.migrated, 1);
    assert.equal(first.unreserved, 1);
    assert.equal(second.migrated, 0);
    assert.equal(second.unreserved, 1);
    const notice = lines.find((line) => line.includes("[fanlink:proxy]") && line.includes("bins_sin_reserva=1"));
    assert.equal(Boolean(notice), true);
    assert.equal(notice?.includes("motivo=puerto-duplicado"), true);
    assert.equal(notice?.includes("10.9.9.9"), false);
    assert.equal(notice?.includes("clave-oculta"), false);
    assert.equal(notice?.includes("secreto"), false);
  } finally {
    console.info = orig;
    await removeDir(dataDir);
  }
});
