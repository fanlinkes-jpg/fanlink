import assert from "node:assert/strict";
import test from "node:test";
import { massSendGate, massTestAccounts } from "./gates.ts";
import { gatedUnsendWriter, massUnsendGate } from "../../../server/of-sessions/campaigns/mass-unsend.ts";
import { deliverMassVault, MASS_NO_TRANSPORT } from "../../../server/of-sessions/send/mass-vault.ts";

const JOSE = "c312c7d3-b3ad-4bef-a0ce-1e0cc3696ccf";
const OPEN = { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: JOSE };

test("la compuerta de masivos está cerrada por defecto", () => {
  assert.equal(massSendGate(JOSE, {}).open, false);
  assert.equal(massSendGate(JOSE, { ...OPEN, FANLINK_ENABLE_MASS_SEND: "false" }).open, false);
  assert.equal(massSendGate(JOSE, { ...OPEN, FANLINK_ENABLE_MASS_SEND: "TRUE" }).open, false);
  assert.equal(massSendGate(JOSE, { ...OPEN, FANLINK_ENABLE_SEND: "false" }).open, false);
  assert.equal(massSendGate(JOSE, { ...OPEN, FANLINK_MASS_TEST_ACCOUNTS: "" }).open, false);
});


test("con null o undefined la compuerta queda cerrada y no lanza", () => {
  assert.equal(massSendGate(null, OPEN).open, false);
  assert.equal(massSendGate(undefined, OPEN).open, false);
  assert.equal(massUnsendGate(null, { ...OPEN, FANLINK_MASS_DRY_RUN: "false" }).open, false);
  assert.equal(massUnsendGate(undefined, { ...OPEN, FANLINK_MASS_DRY_RUN: "false" }).open, false);
  const writer = gatedUnsendWriter(null, { ...OPEN, FANLINK_MASS_DRY_RUN: "false" }, async () => {
    assert.fail("no se llama al writer con id null");
    return { ok: false, reason: "x", wrote: false, action: "unsend" };
  });
  assert.equal(writer.unsend, null);
});

test("solo abre para una cuenta de prueba con el id entero", () => {
  assert.equal(massSendGate(JOSE, OPEN).open, true);
  assert.equal(massSendGate(JOSE.toUpperCase(), OPEN).open, true);
  assert.equal(massSendGate("otra-cuenta", OPEN).open, false);
  assert.equal(massSendGate("00000000-0000-4000-8000-000000000000", OPEN).open, false);
});

test("la lista de prueba no acepta comodines, handles ni trozos", () => {
  for (const raw of ["*", "all", "true", "@ftzpx7r", "c312c7d3", `${JOSE}x`, ` ${JOSE.slice(0, -1)} `]) {
    assert.equal(massTestAccounts({ FANLINK_MASS_TEST_ACCOUNTS: raw }).size, 0, raw);
    assert.equal(massSendGate(JOSE, { ...OPEN, FANLINK_MASS_TEST_ACCOUNTS: raw }).open, false, raw);
  }
  assert.deepEqual([...massTestAccounts({ FANLINK_MASS_TEST_ACCOUNTS: ` ${JOSE} , *, x ` })], [JOSE]);
});

test("el masivo de la bóveda no dice «enviado» sin transporte", async () => {
  const none = await deliverMassVault({ accountId: JOSE, env: OPEN, sales: [] });
  assert.deepEqual(none, { sent: false, opened: false, reason: MASS_NO_TRANSPORT });
  const refused = await deliverMassVault({ accountId: JOSE, env: OPEN, sales: [], open: async () => ({ delivered: false, reason: "no" }) });
  assert.deepEqual(refused, { sent: false, opened: true, reason: "no" });
  const closed = await deliverMassVault({ accountId: JOSE, env: {}, sales: [], open: async () => assert.fail("no se abre con la compuerta cerrada") });
  assert.equal(closed.sent, false);
  assert.equal(closed.opened, false);
});
