import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readdir } from "node:fs/promises";
import { readAccountProxy, writeAccountProxy } from "../proxy.ts";
import {
  PROXY_BIN_UNREADABLE,
  PROXY_IN_USE,
  assignFreeProxy,
  proxyServerKey,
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
