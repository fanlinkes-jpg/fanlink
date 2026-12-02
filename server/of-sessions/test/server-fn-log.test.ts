import assert from "node:assert/strict";
import test from "node:test";
import { logMark } from "../live/log-safe.ts";
import { serverFnLogLine, timedServerFn } from "../sync/server-fn-log.ts";
import { clearIdleRefresh, lastChatterActivity } from "../sync/idle-refresh.ts";

test("el log de un serverFn lleva marca corta de la cuenta, la duración y nada sensible", async () => {
  clearIdleRefresh();
  const line = serverFnLogLine("readVisibleFanSpend", "3zk7kbr", 42);
  assert.equal(line.includes("3zk7kbr"), false);
  assert.equal(line.includes("cuenta=" + logMark("3zk7kbr")), true);
  assert.equal(line.includes("fn=readVisibleFanSpend"), true);
  assert.equal(line.includes("ms=42"), true);
  assert.equal(line.includes("error="), false);
  const failed = serverFnLogLine("readChatVault", "abc", 9, true);
  assert.equal(failed.includes("error=si"), true);

  const out = await timedServerFn("listOnlineFans", "creator-1", async () => 7);
  assert.equal(out, 7);
  // Solo mide: marcar actividad aquí frenaría el reposo con lecturas de fondo.
  assert.equal(lastChatterActivity("creator-1"), null);
});
