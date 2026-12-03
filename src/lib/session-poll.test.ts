import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSIONS_POLL_BUSY_MS, SESSIONS_POLL_IDLE_MS, sessionsPollMs } from "./session-poll.ts";

test("listCreatorSessions: 2 s con un login en marcha, 15 s en calma y nada con la pestaña oculta", () => {
  assert.equal(sessionsPollMs([], true), SESSIONS_POLL_IDLE_MS);
  assert.equal(sessionsPollMs([{ loginInProgress: false, status: "active" }], true), SESSIONS_POLL_IDLE_MS);
  assert.equal(sessionsPollMs([{ loginInProgress: true, status: "active" }], true), SESSIONS_POLL_BUSY_MS);
  assert.equal(sessionsPollMs([{ loginInProgress: false, status: "pending_login" }], true), SESSIONS_POLL_BUSY_MS);
  assert.equal(sessionsPollMs([{ loginInProgress: true, status: "pending_login" }], false), null);
});
