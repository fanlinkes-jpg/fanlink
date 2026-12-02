import assert from "node:assert/strict";
import { test } from "node:test";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import { clearAccountChatPace } from "../sync/api-list-pace.ts";
import { clearIdleRefresh, lastChatterActivity } from "../sync/idle-refresh.ts";
import { fetchSignedVault } from "../sync/of-chat-api.ts";
import { clearSignRulesCache } from "../sync/of-sign.ts";
import { walkVault } from "../sync/vault-walk.ts";

const RULES = {
  static_param: "param",
  format: "1:{}:{:x}:2",
  checksum_indexes: [0, 1],
  checksum_constants: [4, 6],
  checksum_constant: 10,
  app_token: "token",
  remove_headers: ["user-id"],
};

const state: StorageStateFile = {
  cookies: [
    { name: "auth_id", value: "42", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
    { name: "sess", value: "ok", domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
  ],
  origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
};

const fetchImpl = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("dynamic-rules")) return new Response(JSON.stringify(RULES), { status: 200 });
  return new Response(JSON.stringify({ list: [], hasMore: false }), { status: 200 });
}) as typeof fetch;

function reset(): void {
  clearSignRulesCache();
  clearAccountChatPace();
  clearIdleRefresh();
}

test("la bóveda de fondo no marca actividad; con priority ui sí", async () => {
  reset();
  const deps = { fetch: fetchImpl, now: () => Date.now(), accountId: "acc-v1", sleep: async () => undefined };
  await fetchSignedVault(state, deps, "all", 0, { includeLists: false });
  assert.equal(lastChatterActivity("acc-v1"), null);
  await fetchSignedVault(state, { ...deps, priority: "ui" }, "all", 0, { includeLists: false });
  assert.notEqual(lastChatterActivity("acc-v1"), null);
  reset();
});

test("walkVault con background:false va en UI y con background:true de fondo", async () => {
  reset();
  const sql = { query: async () => [] } as never;
  const base = { creatorId: "c-v2", state, fetch: fetchImpl, now: () => Date.now(), sql, sleep: async () => undefined, singlePage: true, follow: false } as const;
  await walkVault({ ...base, accountId: "acc-v2-bg", background: true });
  assert.equal(lastChatterActivity("acc-v2-bg"), null);
  await walkVault({ ...base, accountId: "acc-v2-ui", background: false });
  assert.notEqual(lastChatterActivity("acc-v2-ui"), null);
  reset();
});
