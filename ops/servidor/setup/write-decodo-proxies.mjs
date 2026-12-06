#!/usr/bin/env node
/**
 * Writes data/proxies/<accountId>.bin for the three Mac accounts using
 * writeAccountProxy (AES-256-GCM / FLS1) and FANLINK_SESSION_KEY.
 * Credentials come from the environment. Never logged.
 */
import { chmod, stat } from "node:fs/promises";
import path from "node:path";
import {
  parseAccountProxy,
  proxyLabel,
  readAccountProxy,
  writeAccountProxy,
} from "/app/server/of-sessions/proxy.ts";
import { decodeSessionKey } from "/app/server/of-sessions/crypto.ts";

const HOST = "isp.decodo.com";

/** Port assignment from proxies-asignacion.md; account ids from Mac accounts.json. */
const ASSIGNMENTS = [
  { accountId: "7816f9e7-3d30-4fe8-8719-c09cb516bca6", creatorId: "3zk7kbr", label: "Jose", port: 10001 },
  { accountId: "5338df3b-8ee5-4b7a-9d98-e8810083a10b", creatorId: "vtdcoi5", label: "Baby Rabbit", port: 10002 },
  { accountId: "0f6a9e4f-8cd4-4243-9396-2779693f2f16", creatorId: "u1fpdnp", label: "Allison Miller", port: 10003 },
];

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`missing ${name}`);
    process.exit(1);
  }
  return value;
}

const dataDir = (process.env.FANLINK_DATA_DIR?.trim() || "/app/data");
const outDir = process.env.PROXY_OUT_DIR?.trim() || path.join(dataDir, "proxies");
const key = decodeSessionKey(requiredEnv("FANLINK_SESSION_KEY"));
const username = requiredEnv("DECODO_PROXY_USER");
const password = requiredEnv("DECODO_PROXY_PASS");

for (const row of ASSIGNMENTS) {
  const file = path.join(outDir, `${row.accountId}.bin`);
  const proxy = parseAccountProxy({
    server: `http://${HOST}:${row.port}`,
    username,
    password,
  });
  await writeAccountProxy(file, proxy, key);
  await chmod(file, 0o600);
  const st = await stat(file);
  const stored = await readAccountProxy(file, key);
  const label = proxyLabel(stored);
  if (!stored || label !== `http://${HOST}:${row.port}`) {
    console.error(`verify_failed account=${row.accountId} creatorId=${row.creatorId}`);
    process.exit(1);
  }
  console.log(
    `wrote account=${row.accountId} creatorId=${row.creatorId} label=${row.label} proxy=${label} size=${st.size} mode=600`,
  );
}
console.log("done");
