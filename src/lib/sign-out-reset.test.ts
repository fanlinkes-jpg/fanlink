import assert from "node:assert/strict";
import { test } from "node:test";
import { runSignOut } from "../../scripts/sign-out-plan.mjs";
import { createChatSendSession } from "./chat-send-session.ts";

// signOut (auth/client.ts) llama a chatSendSession.reset() dentro de clearToken.
// runSignOut solo ejecuta clearToken si el servidor confirmó el cierre.
function steps(session: ReturnType<typeof createChatSendSession>, ok: boolean) {
  return {
    livePreview: false,
    hasBearer: false,
    requestSignOut: async () => {
      if (!ok) throw new Error("500");
    },
    clearToken: () => session.reset(),
    redirect: () => undefined,
    timeoutMs: 500,
  };
}

test("la cola no se vacía si el cierre de sesión falla, y sí cuando sale bien", async () => {
  const session = createChatSendSession({ uuid: () => "id-1" });
  session.setTransport(() => new Promise(() => undefined));
  session.bindUser("ana");
  session.press({ body: "hola", creatorId: "c-1", threadKey: "hilo", fanKey: "7", priceCents: null, priceLabel: null, vault: [], key: "Enter", shiftKey: false, realSend: true, now: 1_000 });
  assert.equal(session.getJobs().length, 1);
  await assert.rejects(runSignOut(steps(session, false)));
  assert.equal(session.getJobs().length, 1, "un logout fallido vació la cola");
  await runSignOut(steps(session, true));
  assert.equal(session.getJobs().length, 0);
});
