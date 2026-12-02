/**
 * El masivo no sale con el bloqueo puesto. DATOS DE PRUEBA: fans y cuenta inventados.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAP_REACHED, LOCK_LOST, launchNote, runMassBatch, TRANSPORT_PENDIENTE, unverifiedTransport, type RunnerInput, type RunnerRecipient } from "./runner.ts";
import type { MassEnv } from "./gates.ts";

/** Cuenta de prueba inventada para el test (UUID). */
const CUENTA = "11111111-2222-4333-8444-555555555555";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RECIPIENTS: RunnerRecipient[] = [
  { fanKey: "prueba-1", state: "pendiente", priceCents: null },
  { fanKey: "prueba-2", state: "pendiente", priceCents: 1_000 },
];

async function withFetchSpy<T>(fn: (calls: string[]) => Promise<T>): Promise<T> {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    throw new Error("red prohibida en el test");
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function run(env: MassEnv, deliver = unverifiedTransport) {
  const delivered: string[] = [];
  const recorded: string[] = [];
  const result = runMassBatch({
    accountId: CUENTA,
    env,
    runState: "listo",
    recipients: RECIPIENTS,
    currentState: () => "listo",
    claim: () => "ok",
    deliver: async (recipient) => {
      delivered.push(recipient.fanKey);
      return deliver();
    },
    record: (fanKey, state) => void recorded.push(`${fanKey}:${state}`),
  });
  return { result, delivered, recorded };
}

const CLOSED_CASES: Array<[string, MassEnv]> = [
  ["sin variables (como el servidor)", {}],
  ["MASS=false", { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "false", FANLINK_MASS_TEST_ACCOUNTS: CUENTA }],
  ["SEND=false", { FANLINK_ENABLE_SEND: "false", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: CUENTA }],
  ["cuenta fuera de FANLINK_MASS_TEST_ACCOUNTS", { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: "00000000-0000-4000-8000-000000000000" }],
];

for (const [label, env] of CLOSED_CASES) {
  test(`con el bloqueo (${label}) no sale ninguna petición a OnlyFans ni se llama al transporte`, async () => {
    await withFetchSpy(async (calls) => {
      const { result, delivered, recorded } = run(env);
      const value = await result;
      assert.equal(value.status, "bloqueado");
      assert.equal(value.attempted, 0);
      assert.deepEqual(delivered, []);
      assert.deepEqual(recorded, []);
      assert.deepEqual(calls, []);
    });
  });
}

test("aunque la compuerta se abriera, el transporte por defecto no está conectado: bloqueado y sin red", async () => {
  await withFetchSpy(async (calls) => {
    const value = await runMassBatch({
      accountId: CUENTA,
      env: { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: CUENTA },
      runState: "listo",
      recipients: RECIPIENTS,
      currentState: () => "listo",
      claim: () => assert.fail("no debe reservar"),
      deliver: unverifiedTransport,
      record: () => assert.fail("no debe registrar nada"),
    });
    assert.deepEqual(value, { status: "bloqueado", reason: TRANSPORT_PENDIENTE, attempted: 0 });
    assert.deepEqual(calls, []);
  });
});

test("con un transporte de prueba: pausar corta entre dos fans y solo toca pendientes", async () => {
  let paused = false;
  const seen: string[] = [];
  const value = await runMassBatch({
    accountId: CUENTA,
    env: { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: CUENTA },
    runState: "listo",
    recipients: [{ fanKey: "ya", state: "enviado", priceCents: null }, ...RECIPIENTS],
    currentState: () => (paused ? "pausado" : "listo"),
    claim: () => "ok",
    deliver: async (recipient) => {
      seen.push(recipient.fanKey);
      paused = true;
      return { ok: true, messageId: "1" };
    },
    record: () => undefined,
  });
  assert.deepEqual(seen, ["prueba-1"]);
  assert.deepEqual(value, { status: "pausado", attempted: 1, sent: 1, failed: 0, check: 0 });
});

test("el motor, el asistente y su almacén no llaman a la API ni leen la clave de sesión", async () => {
  const files = [
    "src/lib/mass/runner.ts",
    "src/lib/mass/wizard.ts",
    "src/lib/mass/auto.ts",
    "src/lib/mass-wizard.server.ts",
    "server/of-sessions/campaigns/mass-wizard-store.ts",
    "server/of-sessions/campaigns/mass-launch.ts",
    "server/of-sessions/campaigns/auto-message-store.ts",
  ];
  for (const file of files) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    for (const token of ["api2", "onlyfans.com", "FANLINK_SESSION_KEY", "fetch("]) assert.equal(source.includes(token), false, `${file} contiene ${token}`);
  }
});

test("el despliegue deja los masivos apagados", async () => {
  const compose = await readFile(path.join(ROOT, "docker-compose.yml"), "utf8");
  assert.match(compose, /FANLINK_ENABLE_MASS_SEND: \$\{FANLINK_ENABLE_MASS_SEND:-false\}/);
  const example = await readFile(path.join(ROOT, "deploy/env.example"), "utf8");
  assert.match(example, /^FANLINK_ENABLE_MASS_SEND=false$/m);
  // Sin cuentas de prueba por defecto: la barrera de masivos no deja pasar a nadie.
  assert.match(example, /^FANLINK_MASS_TEST_ACCOUNTS=$/m);
  assert.match(example, /^FANLINK_MASS_TEST_MAX_FANS=3$/m);
  // Por defecto va en seco (env.example=true). Solo exactamente false deja enviar de verdad.
  assert.match(example, /^FANLINK_MASS_DRY_RUN=true$/m);
});

test("un masivo cancelado no llama al transporte", async () => {
  const value = await runMassBatch({
    accountId: CUENTA,
    env: { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: CUENTA },
    runState: "cancelado",
    recipients: RECIPIENTS,
    currentState: () => "cancelado",
    claim: () => assert.fail("no debe reservar"),
    deliver: async () => ({ ok: true }),
    record: () => assert.fail("no debe registrar"),
  });
  assert.deepEqual(value, { status: "bloqueado", reason: "El masivo está cancelado.", attempted: 0 });
});

test("401 o 429 paran el lote, no marcan enviado y devuelven el fan a pendiente", async () => {
  const recorded: string[] = [];
  const value = await runMassBatch({
    accountId: CUENTA,
    env: OPEN,
    runState: "listo",
    recipients: RECIPIENTS,
    currentState: () => "listo",
    claim: () => "ok",
    deliver: async () => ({ ok: false, error: "OnlyFans respondió 429", outcome: "no-salio", stop: "429" }),
    record: (fanKey, state) => void recorded.push(`${fanKey}:${state}`),
  });
  assert.equal(value.status, "parado");
  if (value.status !== "parado") return;
  assert.equal(value.sent, 0);
  assert.deepEqual(recorded, ["prueba-1:pendiente"]);
});

const OPEN: MassEnv = { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: CUENTA };

function base(over: Partial<RunnerInput>): RunnerInput {
  return {
    accountId: CUENTA,
    env: OPEN,
    runState: "listo",
    recipients: RECIPIENTS,
    currentState: () => "listo",
    claim: () => "ok",
    deliver: async () => ({ ok: true, messageId: "1" }),
    record: () => undefined,
    ...over,
  };
}

test("cancelar durante la espera del turno: no sale el POST y el fan queda omitido", async () => {
  let state: "listo" | "cancelado" = "listo";
  const posts: string[] = [];
  const recorded: string[] = [];
  const value = await runMassBatch(base({
    currentState: () => state,
    deliver: async (recipient, ctx) => {
      state = "cancelado"; // la chatter cancela mientras el transporte espera su turno
      if (await ctx.beforeSend()) return { ok: false, error: "Parado antes de enviar", outcome: "no-salio", stop: "parado" };
      posts.push(recipient.fanKey);
      return { ok: true, messageId: "9" };
    },
    record: (fanKey, s) => void recorded.push(`${fanKey}:${s}`),
  }));
  assert.deepEqual(posts, []);
  assert.deepEqual(recorded, ["prueba-1:omitido"]);
  assert.equal(value.status, "cancelado");
});

test("un fan reservado por otro lanzamiento se salta; el tope de la prueba para el lote", async () => {
  const posts: string[] = [];
  const busy = await runMassBatch(base({ claim: (fanKey) => (fanKey === "prueba-1" ? "ocupado" : "ok"), deliver: async (r) => (posts.push(r.fanKey), { ok: true, messageId: "1" }) }));
  assert.deepEqual(posts, ["prueba-2"]);
  assert.equal(busy.status, "terminado");
  const capped = await runMassBatch(base({ claim: () => "tope", deliver: async () => assert.fail("no debe enviar") }));
  assert.equal(capped.status, "parado");
  assert.equal(capped.status === "parado" && capped.reason, CAP_REACHED);
});

test("200 sin id o un transporte que lanza quedan en «comprobar» y paran el lote", async () => {
  const recorded: string[] = [];
  const value = await runMassBatch(base({
    deliver: async () => { throw new Error("se cortó"); },
    record: (fanKey, s) => void recorded.push(`${fanKey}:${s}`),
  }));
  assert.deepEqual(recorded, ["prueba-1:comprobar"]);
  assert.equal(value.status, "parado");
  assert.equal(value.status === "parado" && value.check, 1);
});

test("el aviso para el chatter no enseña nada técnico", () => {
  const note = launchNote({ status: "bloqueado", reason: "FANLINK_ENABLE_MASS_SEND está apagado. El envío real no se ejecuta.", attempted: 0 });
  assert.equal(note.includes("FANLINK"), false);
  assert.match(note, /apagado/);
  assert.equal(launchNote({ status: "bloqueado", reason: TRANSPORT_PENDIENTE, attempted: 0 }).includes("ONLYFANS"), false);
  assert.match(launchNote({ status: "simulado", fans: 2, blocked: null }), /No se ha enviado nada/);
  assert.match(launchNote({ status: "parado", attempted: 1, sent: 0, failed: 0, check: 0, reason: "OnlyFans respondió 429" }), /esperar/);
});

test("si se pierde el candado durante la espera, no hay POST y el fan vuelve a pendiente", async () => {
  const posts: string[] = [];
  const recorded: string[] = [];
  let holds = 0;
  const value = await runMassBatch(base({
    holdLock: () => {
      holds += 1;
      return holds < 3;
    },
    deliver: async (recipient, ctx) => {
      for (let i = 0; i < 5; i += 1) {
        if (!(await ctx.heartbeat())) return { ok: false, error: LOCK_LOST, outcome: "no-salio", stop: "parado" };
      }
      if (await ctx.beforeSend()) return { ok: false, error: "Parado antes de enviar", outcome: "no-salio", stop: "parado" };
      posts.push(recipient.fanKey);
      return { ok: true, messageId: "1" };
    },
    record: (fanKey, state) => void recorded.push(`${fanKey}:${state}`),
  }));
  assert.deepEqual(posts, []);
  assert.equal(value.status, "parado");
  assert.equal(value.status === "parado" && value.reason, LOCK_LOST);
  assert.deepEqual(recorded, ["prueba-1:pendiente"]);
});

test("si el candado ya no es nuestro antes de reservar, no se reclama ningún fan", async () => {
  const recorded: string[] = [];
  const value = await runMassBatch(base({
    holdLock: () => false,
    claim: () => assert.fail("no debe reservar"),
    deliver: async () => assert.fail("no debe enviar"),
    record: (fanKey, state) => void recorded.push(`${fanKey}:${state}`),
  }));
  assert.equal(value.status, "parado");
  assert.deepEqual(recorded, []);
});
