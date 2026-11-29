import assert from "node:assert/strict";
import { test } from "node:test";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import {
  likeBody,
  messageActionPlan,
  messageHidePath,
  messageLikePath,
  normalizeMessageActionRequest,
  writeMessageAction,
} from "../sync/message-actions.ts";
import type { SignRules } from "../sync/of-sign.ts";

const rules: SignRules = {
  staticParam: "param",
  format: "1:{}:{:x}:2",
  checksumIndexes: [0, 1],
  checksumConstants: [50, 50],
  checksumConstant: 100,
  appToken: "token",
  removeHeaders: ["user-id"],
};
const account = { creatorId: "c1", accountId: "a1", handle: "ana", userId: "42", label: "Ana" };

function state(): StorageStateFile {
  const cookie = (name: string, value: string) => ({ name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const });
  return {
    cookies: [cookie("auth_id", "42"), cookie("sess", "ok")],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

function harness(status = 200) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const deps = {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({
        method: (init?.method ?? "GET").toUpperCase(),
        path: url.pathname + url.search,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return { status, ok: status >= 200 && status < 300, json: async () => ({ success: true }) } as unknown as Response;
    }) as typeof fetch,
  };
  return { calls, deps };
}

test("las rutas de like y ocultar solo aceptan ids numéricos", () => {
  assert.equal(messageLikePath("9001"), "/api2/v2/messages/9001/like");
  assert.equal(messageHidePath("9001"), "/api2/v2/messages/9001/hide");
  assert.equal(messageLikePath("9001/../x"), null);
  assert.equal(messageHidePath("abc"), null);
  assert.deepEqual(likeBody("482191"), { withUserId: 482191 });
  assert.equal(likeBody("fan"), null);
});

test("el plan confirma like, unlike y hide, y deja el resto en Próximamente", () => {
  assert.deepEqual(messageActionPlan({ action: "like", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "POST",
    path: "/api2/v2/messages/9/like",
    body: { withUserId: 2 },
  });
  assert.deepEqual(messageActionPlan({ action: "unlike", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "DELETE",
    path: "/api2/v2/messages/9/like",
    body: { withUserId: 2 },
  });
  assert.deepEqual(messageActionPlan({ action: "hide", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "PUT",
    path: "/api2/v2/messages/9/hide",
    body: {},
  });
  for (const action of ["pin", "bookmark", "report", "unsend"] as const) {
    assert.deepEqual(messageActionPlan({ action, messageId: "9", fanId: "2" }), { ok: false, reason: "Próximamente" });
  }
});

test("solo se aceptan peticiones con ids numéricos y una acción conocida", () => {
  assert.deepEqual(normalizeMessageActionRequest({ action: "like", messageId: "9", fanId: "2" }), { action: "like", messageId: "9", fanId: "2" });
  assert.equal(normalizeMessageActionRequest({ action: "copy", messageId: "9", fanId: "2" }), null);
  assert.equal(normalizeMessageActionRequest({ action: "like", messageId: "x", fanId: "2" }), null);
  assert.equal(normalizeMessageActionRequest(null), null);
});

test("sin el gate de envío no se llama a OnlyFans", async () => {
  for (const [flag, allowlist] of [[undefined, "c1"], ["true", undefined], ["true", "otra"]] as const) {
    const { calls, deps } = harness();
    const result = await writeMessageAction({
      flag,
      allowlist,
      account,
      state: state(),
      deps,
      request: { action: "like", messageId: "9", fanId: "2" },
    });
    assert.equal(result.ok, false);
    assert.equal(result.wrote, false);
    assert.equal(calls.length, 0);
  }
});

test("con el gate abierto like, unlike y hide llaman a las rutas confirmadas", async () => {
  const like = harness();
  const liked = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: like.deps,
    request: { action: "like", messageId: "9", fanId: "2" },
  });
  assert.equal(liked.ok, true);
  assert.deepEqual(like.calls, [{ method: "POST", path: "/api2/v2/messages/9/like", body: { withUserId: 2 } }]);

  const unlike = harness();
  const unliked = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: unlike.deps,
    request: { action: "unlike", messageId: "9", fanId: "2" },
  });
  assert.equal(unliked.ok, true);
  assert.deepEqual(unlike.calls, [{ method: "DELETE", path: "/api2/v2/messages/9/like", body: { withUserId: 2 } }]);

  const hide = harness();
  const hidden = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: hide.deps,
    request: { action: "hide", messageId: "9", fanId: "2" },
  });
  assert.equal(hidden.ok, true);
  assert.deepEqual(hide.calls, [{ method: "PUT", path: "/api2/v2/messages/9/hide", body: {} }]);
});

test("una acción sin ruta confirmada no llama a OnlyFans aunque el gate esté abierto", async () => {
  const { calls, deps } = harness();
  const result = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps,
    request: { action: "unsend", messageId: "9", fanId: "2" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "Próximamente");
  assert.equal(result.wrote, false);
  assert.equal(calls.length, 0);
});

test("un rechazo de OnlyFans no se da por hecho", async () => {
  const { deps, calls } = harness(401);
  const result = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps,
    request: { action: "like", messageId: "9", fanId: "2" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.wrote, false);
  assert.match(result.reason ?? "", /sesión/);
  assert.equal(calls.length, 1);
});
