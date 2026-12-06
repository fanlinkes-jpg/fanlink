/** Ritmo del masivo: hueco por cuenta y cupo por minuto, con reloj de prueba. DATOS DE PRUEBA: cuenta inventada. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyWizard } from "../../../src/lib/mass/wizard.ts";
import { liveTransportRefusal, LOCK_HEARTBEAT_MS, MASS_ACCOUNT_GAP_MS, massPostSlot, massSendGapMs } from "../send/mass-transport-live.ts";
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

test("el transporte se niega a lo que no sabe hacer (varios mensajes, desenvío, etiquetas) y deja pasar medios, PPV y «Todos»", () => {
  const w = emptyWizard("general");
  w.messages = [{ ...w.messages[0]!, body: "Hola" }];
  assert.equal(liveTransportRefusal(w), null);
  assert.ok(liveTransportRefusal({ ...w, messages: [w.messages[0]!, { ...w.messages[0]!, delayMinutes: 5 }] }));
  assert.equal(liveTransportRefusal({ ...w, messages: [{ ...w.messages[0]!, vaultIds: ["1"], ppvVaultIds: ["1"], prices: { whale: 1_000 } }] }), null);
  assert.equal(liveTransportRefusal({ ...w, audience: { ...w.audience, all: true } }), null);
  assert.equal(liveTransportRefusal({ ...w, kind: "prioritario", stopOnReply: true }), null);
  assert.ok(liveTransportRefusal({ ...w, unsend: { enabled: true, hours: 1, minutes: 0 } }));
  assert.ok(liveTransportRefusal({ ...w, tagCreatorIds: ["c1"] }));
});

test("el latido del candado corre durante la espera del cupo, no solo al terminarla (medido con reloj de prueba)", async () => {
  const c = clock();
  const account = `cuenta-latido-${Date.now()}`;
  const beats: number[] = [];
  const heartbeat = async () => {
    beats.push(c.now());
    return true;
  };
  assert.equal((await massPostSlot({ accountId: account, perMinute: 4, now: c.now, sleep: c.sleep, beforeSend: async () => false, heartbeat, job: async () => undefined })).sent, true);
  const startWait = c.now();
  beats.length = 0;
  let postedAt = 0;
  const slot = await massPostSlot({
    accountId: account, perMinute: 4, now: c.now, sleep: c.sleep,
    beforeSend: async () => false,
    heartbeat,
    job: async () => { postedAt = c.now(); },
  });
  assert.equal(slot.sent, true);
  const gap = massSendGapMs(4);
  assert.ok(postedAt - startWait >= gap, `el POST salió a los ${postedAt - startWait} ms, el hueco es ${gap}`);
  const mid = beats.filter((t) => t > startWait && t < postedAt);
  assert.ok(mid.length >= 2, `latidos a mitad de la espera de ${gap} ms: ${mid.length} (${beats.join(",")}); POST=${postedAt} inicio=${startWait}`);
  assert.equal(LOCK_HEARTBEAT_MS, 1_000);
  // Los latidos intermedios no están pegados al final: al menos uno ocurre más de un trozo antes del POST.
  assert.ok(mid.some((t) => postedAt - t >= LOCK_HEARTBEAT_MS), `latidos solo al final: ${mid.join(",")}`);
});

test("si el candado se pierde a mitad de la espera, el POST no sale (medido)", async () => {
  const c = clock();
  const account = `cuenta-perdido-${Date.now()}`;
  assert.equal((await massPostSlot({ accountId: account, perMinute: 4, now: c.now, sleep: c.sleep, beforeSend: async () => false, job: async () => undefined })).sent, true);
  const startWait = c.now();
  let posts = 0;
  const slot = await massPostSlot({
    accountId: account, perMinute: 4, now: c.now, sleep: c.sleep,
    beforeSend: async () => false,
    heartbeat: async () => c.now() - startWait < 4_000,
    job: async () => posts++,
  });
  assert.deepEqual(slot, { sent: false, why: "parado" });
  assert.equal(posts, 0);
  assert.ok(c.now() - startWait < massSendGapMs(4), `no paró hasta el final de la espera (${c.now() - startWait} ms)`);
});

test("el latido del candado corre mientras el turno espera en la cola de la cuenta (medido con reloj de prueba)", async () => {
  const c = clock();
  const account = `cuenta-cola-${Date.now()}`;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let firstStarted = false;
  const first = massPostSlot({
    accountId: account, perMinute: 4, now: c.now, sleep: c.sleep,
    beforeSend: async () => false,
    job: async () => {
      firstStarted = true;
      await held;
    },
  });
  for (let i = 0; i < 50 && !firstStarted; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(firstStarted, true);

  const beats: number[] = [];
  const startQueue = c.now();
  let releasedAt = 0;
  let queueSleeps = 0;
  let postedAt = 0;
  const second = massPostSlot({
    accountId: account,
    perMinute: 4,
    now: c.now,
    sleep: async (ms) => {
      await c.sleep(ms);
      queueSleeps += 1;
      if (queueSleeps === 5 && releasedAt === 0) {
        releasedAt = c.now();
        release();
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    beforeSend: async () => false,
    heartbeat: async () => {
      beats.push(c.now());
      return true;
    },
    job: async () => {
      postedAt = c.now();
    },
  });
  try {
    assert.equal((await second).sent, true);
    await first;
    assert.ok(releasedAt > startQueue, "el primer turno no se soltó a mitad de la cola");
    const midQueue = beats.filter((t) => t > startQueue && t <= releasedAt);
    assert.ok(midQueue.length >= 2, `latidos en la cola de la cuenta: ${midQueue.length} (${beats.join(",")}); suelta=${releasedAt} inicio=${startQueue}`);
    assert.ok(midQueue.some((t) => releasedAt - t >= LOCK_HEARTBEAT_MS), `latidos de cola solo al soltar: ${midQueue.join(",")}`);
    assert.ok(postedAt > releasedAt, `el POST salió a ${postedAt}, la cola se soltó a ${releasedAt}`);
  } finally {
    release();
    await first.catch(() => undefined);
  }
});
