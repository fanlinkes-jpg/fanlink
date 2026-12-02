/** Ritmo del masivo: hueco por cuenta y cupo por minuto, con reloj de prueba. DATOS DE PRUEBA: cuenta inventada. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyWizard } from "../../../src/lib/mass/wizard.ts";
import { liveTransportRefusal, MASS_ACCOUNT_GAP_MS, massPostSlot, massSendGapMs } from "../send/mass-transport-live.ts";
import { clearAccountPauses, pauseAccountFor } from "../sync/backoff.ts";

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, sleep: async (ms: number) => void (now += ms) };
}

test("dos envíos seguidos de la misma cuenta van separados por 60000/por-minuto y nunca menos de 1,5 s", async () => {
  const c = clock();
  const at: number[] = [];
  const account = `cuenta-gap-${Date.now()}`;
  for (let i = 0; i < 3; i += 1) {
    const slot = await massPostSlot({ accountId: account, perMinute: 4, now: c.now, sleep: c.sleep, beforeSend: async () => false, job: async () => at.push(c.now()) });
    assert.equal(slot.sent, true);
  }
  assert.equal(massSendGapMs(4), 15_000);
  for (let i = 1; i < at.length; i += 1) {
    assert.ok(at[i]! - at[i - 1]! >= 15_000, `hueco ${at[i]! - at[i - 1]!} ms`);
  }
  // Con 30 por minuto (el máximo) el hueco sigue siendo de al menos 1,5 s.
  const fast = `cuenta-rapida-${Date.now()}`;
  const times: number[] = [];
  for (let i = 0; i < 3; i += 1) await massPostSlot({ accountId: fast, perMinute: 30, now: c.now, sleep: c.sleep, beforeSend: async () => false, job: async () => times.push(c.now()) });
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i]! - times[i - 1]! >= MASS_ACCOUNT_GAP_MS);
});

test("cancelar o pausar durante la espera: el POST no sale", async () => {
  const c = clock();
  const account = `cuenta-cancel-${Date.now()}`;
  let posts = 0;
  await massPostSlot({ accountId: account, perMinute: 4, now: c.now, sleep: c.sleep, beforeSend: async () => false, job: async () => posts++ });
  let cancelled = false;
  const pending = massPostSlot({
    accountId: account, perMinute: 4, now: c.now,
    sleep: async (ms) => { cancelled = true; await c.sleep(ms); }, // se cancela mientras espera su turno
    beforeSend: async () => cancelled,
    job: async () => posts++,
  });
  assert.deepEqual(await pending, { sent: false, why: "parado" });
  assert.equal(posts, 1);
});

test("con la cuenta en pausa (429 previo) no sale nada", async () => {
  const c = clock(Date.now());
  const account = `cuenta-pausa-${Date.now()}`;
  pauseAccountFor(account, "429", 60_000, c.now());
  try {
    const slot = await massPostSlot({ accountId: account, perMinute: 4, now: c.now, sleep: c.sleep, beforeSend: async () => false, job: async () => assert.fail("no debe enviar") });
    assert.deepEqual(slot, { sent: false, why: "pausa" });
  } finally {
    clearAccountPauses();
  }
});

test("el transporte se niega a lo que no sabe hacer: varios mensajes, medios, desenvío y etiquetas", () => {
  const w = emptyWizard("general");
  w.messages = [{ ...w.messages[0]!, body: "Hola" }];
  assert.equal(liveTransportRefusal(w), null);
  assert.ok(liveTransportRefusal({ ...w, messages: [w.messages[0]!, { ...w.messages[0]!, delayMinutes: 5 }] }));
  assert.ok(liveTransportRefusal({ ...w, messages: [{ ...w.messages[0]!, vaultIds: ["v1"] }] }));
  assert.ok(liveTransportRefusal({ ...w, unsend: { enabled: true, hours: 1, minutes: 0 } }));
  assert.ok(liveTransportRefusal({ ...w, tagCreatorIds: ["c1"] }));
});
