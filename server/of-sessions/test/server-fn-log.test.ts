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

test("timedServerFn mide el handler entero y un 4xx tipado llega como resultado, no como throw", async () => {
  const { WorkspaceAccessError } = await import("../../../src/lib/access-policy.ts");
  const { rejectedChatSend } = await import("../send/chat-message.ts");
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => {
    lines.push(String(args[0] ?? ""));
  };
  try {
    const started = Date.now();
    const result = await timedServerFn("sendChatMessage", "c-1", async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      try {
        throw new WorkspaceAccessError("Escribe un mensaje.");
      } catch (error) {
        const rejected = rejectedChatSend(error);
        if (rejected) return rejected;
        throw error;
      }
    });
    const elapsed = Date.now() - started;
    assert.equal(result.sent, false);
    assert.equal(result.rejected, true);
    assert.equal(result.httpStatus, 400);
    assert.equal(result.reason, "Escribe un mensaje.");
    const log = lines.find((line) => line.includes("fn=sendChatMessage"));
    assert.ok(log, `faltaba el log de duración: ${lines.join(" | ")}`);
    assert.equal(log.includes("error=si"), false, "un resultado tipado no es un throw");
    assert.match(log, /ms=\d+/);
    const ms = Number(/ms=(\d+)/.exec(log)?.[1]);
    assert.ok(ms >= 15, `tiene que medir el handler entero, ms=${ms}, elapsed=${elapsed}`);
  } finally {
    console.info = original;
  }
});
