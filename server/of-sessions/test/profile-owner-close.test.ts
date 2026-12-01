import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowserContext } from "playwright";
import { ProfileOwner } from "../sessions/profile-owner.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("closeAll cierra las cuentas en paralelo, guarda cada sesión antes de su cierre y registra la duración", async () => {
  const events: string[] = [];
  const contexts = new Map<BrowserContext, string>();
  const owner = new ProfileOwner({
    openShared: async (accountId) => {
      const context = { id: accountId } as unknown as BrowserContext;
      contexts.set(context, accountId);
      return context;
    },
    openExclusive: async () => {
      throw new Error("no");
    },
    openVisible: async () => {
      throw new Error("no");
    },
    persist: async (accountId) => {
      events.push(`persist:${accountId}`);
      await wait(300);
      if (accountId === "c") throw new Error("disco lleno");
    },
    closeContext: async (context) => {
      await wait(300);
      events.push(`close:${contexts.get(context)}`);
    },
    isStopped: () => false,
  });
  for (const id of ["a", "b", "c"]) await owner.lease(id);
  const logs: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  const started = Date.now();
  try {
    await owner.closeAll();
  } finally {
    console.info = original;
  }
  const elapsed = Date.now() - started;
  // En serie serían 3 × 600 ms; en paralelo, unos 600 ms.
  assert.ok(elapsed < 1_200, `tardó ${elapsed} ms`);
  for (const id of ["a", "b", "c"]) {
    const persisted = events.indexOf(`persist:${id}`);
    const closed = events.indexOf(`close:${id}`);
    assert.ok(persisted >= 0 && closed > persisted, `${id}: persist antes de close (${events.join(",")})`);
  }
  const line = logs.find((item) => item.includes("cierre-total"));
  assert.match(line ?? "", /cierre-total cuentas=3 fallos=0 duracion=\d+ms/);
});
