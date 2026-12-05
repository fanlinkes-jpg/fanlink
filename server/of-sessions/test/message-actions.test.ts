import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import {
  bookmarkBody,
  likeBody,
  messageActionPlan,
  messageBookmarkPath,
  messageHidePath,
  messageLikePath,
  messagePinPath,
  messageReportPath,
  messageUnsendPath,
  normalizeMessageActionRequest,
  normalizeReportReasons,
  ofActionAccepted,
  ofUnsendAlreadyGone,
  ofErrorText,
  publicOfActionReason,
  clearUnsendAttempts,
  hasUnsendAttempt,
  MESSAGE_ACTION_TIMEOUT_REASON,
  UNSEND_NOT_FOUND_REASON,
  readReportReasons,
  reportReasonsPath,
  writeMessageAction,
} from "../sync/message-actions.ts";
import type { SignRules } from "../sync/of-sign.ts";

beforeEach(() => clearUnsendAttempts());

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

function harness(status = 200, payload: unknown = { success: true }) {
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
      return { status, ok: status >= 200 && status < 300, json: async () => payload } as unknown as Response;
    }) as typeof fetch,
  };
  return { calls, deps };
}

const report = { reasonId: "12", issue: "Spam en el chat", signature: true, username: "fan" };

test("las rutas del menú solo aceptan ids numéricos", () => {
  assert.equal(messageLikePath("9001"), "/api2/v2/messages/9001/like");
  assert.equal(messageHidePath("9001"), "/api2/v2/messages/9001/hide");
  assert.equal(messagePinPath("9001", "482191"), "/api2/v2/messages/9001/pin/user/482191");
  assert.equal(messagePinPath("9001", "fan"), null);
  assert.equal(messageUnsendPath("9001"), "/api2/v2/messages/9001");
  assert.equal(messageBookmarkPath("9001"), "/api2/v2/posts/9001/bookmarks");
  assert.equal(messageReportPath("9001"), "/api2/v2/messages/9001/report");
  assert.equal(reportReasonsPath(), "/api2/v2/reports/reasons");
  assert.equal(messageLikePath("9001/../x"), null);
  assert.deepEqual(likeBody("482191"), { withUserId: 482191 });
  assert.deepEqual(bookmarkBody("55"), { chat_group_id: 55 });
  assert.equal(bookmarkBody(undefined), null);
});

test("el plan confirma pin, marcador, reportar y cancelar envío con las rutas del bundle", () => {
  assert.deepEqual(messageActionPlan({ action: "like", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "POST",
    path: "/api2/v2/messages/9/like",
    body: { withUserId: 2 },
  });
  assert.deepEqual(messageActionPlan({ action: "hide", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "PUT",
    path: "/api2/v2/messages/9/hide",
    body: { withUserId: 2 },
  });
  assert.deepEqual(messageActionPlan({ action: "pin", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "POST",
    path: "/api2/v2/messages/9/pin/user/2",
    body: null,
  });
  assert.deepEqual(messageActionPlan({ action: "unpin", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "DELETE",
    path: "/api2/v2/messages/9/pin/user/2",
    body: null,
  });
  assert.deepEqual(messageActionPlan({ action: "bookmark", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "POST",
    path: "/api2/v2/posts/9/bookmarks",
    body: null,
  });
  assert.deepEqual(messageActionPlan({ action: "unbookmark", messageId: "9", fanId: "2", queueId: "88" }), {
    ok: true,
    method: "DELETE",
    path: "/api2/v2/posts/9/bookmarks",
    body: { chat_group_id: 88 },
  });
  assert.deepEqual(messageActionPlan({ action: "unsend", messageId: "9", fanId: "2" }), {
    ok: true,
    method: "DELETE",
    path: "/api2/v2/messages/9",
    body: { withUserId: 2 },
  });
  assert.deepEqual(messageActionPlan({ action: "report", messageId: "9", fanId: "2", report }), {
    ok: true,
    method: "POST",
    path: "/api2/v2/messages/9/report",
    body: { issues: ["other"], reasonId: "12", issue: "Spam en el chat", signature: true, username: "fan", withUserId: 2 },
  });
  assert.deepEqual(messageActionPlan({ action: "report", messageId: "9", fanId: "2" }), { ok: false, reason: "Confirma el reporte y el motivo." });
});

test("solo se aceptan peticiones con ids numéricos y una acción conocida", () => {
  assert.deepEqual(normalizeMessageActionRequest({ action: "like", messageId: "9", fanId: "2" }), { action: "like", messageId: "9", fanId: "2" });
  assert.equal(normalizeMessageActionRequest({ action: "copy", messageId: "9", fanId: "2" }), null);
  assert.equal(normalizeMessageActionRequest({ action: "like", messageId: "x", fanId: "2" }), null);
  assert.equal(normalizeMessageActionRequest({ action: "report", messageId: "9", fanId: "2" }), null);
  assert.deepEqual(
    normalizeMessageActionRequest({ action: "report", messageId: "9", fanId: "2", report }),
    { action: "report", messageId: "9", fanId: "2", report },
  );
  assert.equal(normalizeMessageActionRequest(null), null);
});

test("sin flag, vacío o false no se llama a OnlyFans; con true y sin allowlist sí", async () => {
  const closed = harness();
  const denied = await writeMessageAction({
    flag: "false",
    allowlist: "c1",
    account,
    state: state(),
    deps: closed.deps,
    request: { action: "like", messageId: "9", fanId: "2" },
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.wrote, false);
  assert.equal(closed.calls.length, 0);

  for (const allowlist of [undefined, "otra", "c1"] as const) {
    const { calls, deps } = harness();
    const result = await writeMessageAction({
      flag: "true",
      allowlist,
      account,
      state: state(),
      deps,
      request: { action: "like", messageId: "9", fanId: "2" },
    });
    assert.equal(result.ok, true);
    assert.equal(result.wrote, true);
    assert.equal(calls.length, 1);
  }

  const implicit = harness();
  const opened = await writeMessageAction({
    flag: undefined,
    allowlist: undefined,
    account,
    state: state(),
    deps: implicit.deps,
    request: { action: "like", messageId: "9", fanId: "2" },
  });
  assert.equal(opened.ok, false);
  assert.equal(opened.wrote, false);
  assert.equal(implicit.calls.length, 0);

  const empty = harness();
  const blank = await writeMessageAction({
    flag: "",
    allowlist: "c1",
    account,
    state: state(),
    deps: empty.deps,
    request: { action: "like", messageId: "9", fanId: "2" },
  });
  assert.equal(blank.ok, false);
  assert.equal(blank.wrote, false);
  assert.equal(empty.calls.length, 0);
});

test("con el gate abierto las acciones confirmadas del bundle llaman a OnlyFans", async () => {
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

  const pin = harness();
  const pinned = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: pin.deps,
    request: { action: "pin", messageId: "9", fanId: "2" },
  });
  assert.equal(pinned.ok, true);
  assert.deepEqual(pin.calls, [{ method: "POST", path: "/api2/v2/messages/9/pin/user/2", body: null }]);

  const bookmark = harness();
  const marked = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: bookmark.deps,
    request: { action: "bookmark", messageId: "9", fanId: "2" },
  });
  assert.equal(marked.ok, true);
  assert.deepEqual(bookmark.calls, [{ method: "POST", path: "/api2/v2/posts/9/bookmarks", body: null }]);

  const unsend = harness();
  const canceled = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: unsend.deps,
    request: { action: "unsend", messageId: "9", fanId: "2" },
  });
  assert.equal(canceled.ok, true);
  assert.deepEqual(unsend.calls, [{ method: "DELETE", path: "/api2/v2/messages/9", body: { withUserId: 2 } }]);

  const reportCall = harness();
  const reported = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: reportCall.deps,
    request: { action: "report", messageId: "9", fanId: "2", report },
  });
  assert.equal(reported.ok, true);
  assert.deepEqual(reportCall.calls, [{
    method: "POST",
    path: "/api2/v2/messages/9/report",
    body: { issues: ["other"], reasonId: "12", issue: "Spam en el chat", signature: true, username: "fan", withUserId: 2 },
  }]);
});

test("un reporte sin confirmación ni motivo no llama a OnlyFans aunque el gate esté abierto", async () => {
  const { calls, deps } = harness();
  const result = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps,
    request: { action: "report", messageId: "9", fanId: "2" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "Confirma el reporte y el motivo.");
  assert.equal(result.wrote, false);
  assert.equal(calls.length, 0);
});

test("los motivos de reporte se leen por GET y también respetan el gate", async () => {
  const closed = harness(200, { list: [{ id: "12", name: "Spam" }] });
  const denied = await readReportReasons({
    flag: "false",
    allowlist: "c1",
    account,
    state: state(),
    deps: closed.deps,
  });
  assert.equal(denied.ok, false);
  assert.equal(closed.calls.length, 0);

  const open = harness(200, { list: [{ id: "12", name: "Spam" }, { title: "sin id" }] });
  const listed = await readReportReasons({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: open.deps,
  });
  assert.equal(listed.ok, true);
  assert.deepEqual(open.calls, [{ method: "GET", path: "/api2/v2/reports/reasons", body: null }]);
  assert.deepEqual(listed.reasons, [{ id: "12", label: "Spam" }]);
});

test("normalizeReportReasons ignora entradas sin id", () => {
  assert.deepEqual(normalizeReportReasons([{ id: "1", title: "Odioso" }, { name: "no" }]), [{ id: "1", label: "Odioso" }]);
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

test("un 400 de negocio no se confunde con un rechazo de firma", async () => {
  const { deps, calls } = harness(400, { error: { message: "This message can no longer be unsent" } });
  const result = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps,
    request: { action: "unsend", messageId: "9", fanId: "2" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.wrote, false);
  assert.match(result.reason ?? "", /ya no permite anular|tiempo/i);
  assert.doesNotMatch(result.reason ?? "", /firma/);
  assert.equal(calls.length, 1);
});

test("si OnlyFans devuelve success false no se da la acción por hecha", async () => {
  const { deps } = harness(200, { success: false, error: { message: "Daily limit exceeded" } });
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
  assert.match(result.reason ?? "", /Daily limit exceeded/);
});

test("ofActionAccepted y el motivo público no filtran secretos", () => {
  assert.equal(ofActionAccepted(200, { success: true }), true);
  assert.equal(ofActionAccepted(204, null), true);
  assert.equal(ofActionAccepted(200, { success: false }), false);
  assert.equal(ofActionAccepted(400, { error: { message: "no" } }), false);
  assert.equal(ofErrorText({ error: { message: "sess=abc token" } }), null);
  assert.equal(publicOfActionReason(400, { error: { message: "Nope" } }, "fallback"), "Nope");
});

test("anular: sin evidencia del cuerpo real, un HTML, un null o un {} no confirma; un 204, success:true o un id en el cuerpo sí (sin probar contra OnlyFans)", () => {
  // Otras acciones siguen igual: un 200 sin objeto no se rechaza (p. ej. un like).
  assert.equal(ofActionAccepted(200, null), true);
  assert.equal(ofActionAccepted(200, "<html></html>"), true);
  // Anular: opción segura.
  assert.equal(ofActionAccepted(200, null, "unsend"), false);
  assert.equal(ofActionAccepted(200, "<html></html>", "unsend"), false);
  assert.equal(ofActionAccepted(200, [], "unsend"), false);
  assert.equal(ofActionAccepted(200, { success: true }, "unsend"), true);
  assert.equal(ofActionAccepted(200, { id: "9" }, "unsend"), true);
  assert.equal(ofActionAccepted(200, {}, "unsend"), false);
  assert.equal(ofActionAccepted(200, { success: false }, "unsend"), false);
  assert.equal(ofActionAccepted(204, null, "unsend"), true);
  assert.equal(ofActionAccepted(204, "<html></html>", "unsend"), true);
  assert.equal(ofUnsendAlreadyGone(404, false), false);
  assert.equal(ofUnsendAlreadyGone(404, true), true);
  assert.equal(ofUnsendAlreadyGone(200, true), false);
  assert.equal(ofUnsendAlreadyGone(400, true), false);
});


test("un 200 con cuerpo vacío o no JSON no confirma anular; un 204 sí (sin probar contra OnlyFans)", async () => {
  const request = { action: "unsend" as const, messageId: "9", fanId: "2" };
  const empty = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: {
      rules,
      now: () => 1_700_000_000_000,
      fetch: (async () => ({ status: 200, ok: true, json: async () => { throw new Error("vacío"); } }) as unknown as Response) as typeof fetch,
    },
    request,
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.wrote, false);

  const html = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: {
      rules,
      now: () => 1_700_000_000_000,
      fetch: (async () => ({ status: 200, ok: true, json: async () => "<html>login</html>" }) as unknown as Response) as typeof fetch,
    },
    request,
  });
  assert.equal(html.ok, false);
  assert.equal(html.wrote, false);

  const noContent = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: harness(204, null).deps,
    request,
  });
  assert.equal(noContent.ok, true);
  assert.equal(noContent.wrote, true);
});

test("un 404 en el primer intento de anular es un fallo; dos 404 seguidos también", async () => {
  const request = { action: "unsend" as const, messageId: "9", fanId: "2" };
  const first = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: harness(404, { error: { message: "Not Found" } }).deps,
    request,
  });
  assert.equal(first.ok, false);
  assert.equal(first.wrote, false);
  assert.equal(first.reason, UNSEND_NOT_FOUND_REASON);
  assert.equal(hasUnsendAttempt(account.accountId, account.creatorId, request.messageId), false);
  // En el primer intento también se rechaza un 404 HTML o un {}.
  const html = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: harness(404, "<html>Not Found</html>").deps,
    request: { action: "unsend", messageId: "10", fanId: "2" },
  });
  assert.equal(html.ok, false);
  assert.equal(html.wrote, false);
  const empty = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: harness(404, {}).deps,
    request: { action: "unsend", messageId: "11", fanId: "2" },
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.wrote, false);
  // Un like u otra acción no se da por hecha con un 404.
  const like = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: harness(404, null).deps,
    request: { action: "like", messageId: "9", fanId: "2" },
  });
  assert.equal(like.ok, false);
  assert.equal(like.wrote, false);

  // Un segundo 404 no se da por hecho: el 404 no registra intento previo.
  const second = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: harness(404, { error: { message: "Not Found" } }).deps,
    request,
    retried: hasUnsendAttempt(account.accountId, account.creatorId, request.messageId),
  });
  assert.equal(second.ok, false);
  assert.equal(second.wrote, false);
  assert.equal(second.reason, UNSEND_NOT_FOUND_REASON);
});

test("tras un tope, un 404 en el 1:1 sí cuenta como anulado", async () => {
  const request = { action: "unsend" as const, messageId: "9", fanId: "2" };
  const hungFetch = (async () => new Promise<Response>(() => undefined)) as typeof fetch;
  const timedOut = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: { rules, now: () => 1_700_000_000_000, fetch: hungFetch },
    request,
    timeoutMs: 60,
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.wrote, false);
  assert.equal(timedOut.reason, MESSAGE_ACTION_TIMEOUT_REASON);
  assert.equal(hasUnsendAttempt(account.accountId, account.creatorId, request.messageId), true);
  const retried = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: harness(404, { error: { message: "Not Found" } }).deps,
    request,
    retried: hasUnsendAttempt(account.accountId, account.creatorId, request.messageId),
  });
  assert.equal(retried.ok, true);
  assert.equal(retried.wrote, true);
});

test("un fetch que no respeta la señal también suelta el turno al agotar el tope y no se da por hecha", async () => {
  const hungFetch = (async () => new Promise<Response>(() => undefined)) as typeof fetch;
  const started = Date.now();
  const result = await writeMessageAction({
    flag: "true",
    allowlist: "c1",
    account,
    state: state(),
    deps: { rules, now: () => 1_700_000_000_000, fetch: hungFetch },
    request: { action: "unsend", messageId: "9", fanId: "2" },
    timeoutMs: 60,
  });
  assert.ok(Date.now() - started < 2_000, "no se queda colgada");
  assert.equal(result.ok, false);
  assert.equal(result.wrote, false);
});
