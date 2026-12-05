/**
 * Las tres rutas de la compuerta (preflight/lanzamiento, runner, anular) usan el mismo
 * identificador: of_session_account.id (UUID de la sesión), no el creator_id del CRM.
 * En la cuenta de prueba de Jose, esos valores son distintos: creator_id = ftzpx7r,
 * account.id = c312c7d3-b3ad-4bef-a0ce-1e0cc3696ccf. DATOS tomados de logs del servidor
 * (creator= / account=). Ningún test abre red ni llama a OnlyFans.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { ReadSql } from "../sync/store.ts";
import { emptyWizard, type MassWizard } from "../../../src/lib/mass/wizard.ts";
import { runMassBatch, type RunnerRecipient } from "../../../src/lib/mass/runner.ts";
import { massSendGate } from "../../../src/lib/mass/gates.ts";
import { massPreflight, runMassLaunch, type LaunchEnv } from "./mass-launch.ts";
import { massUnsendGate } from "./mass-unsend.ts";
import { saveWizardDraft } from "./mass-wizard-store.ts";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");
const MIGRATIONS = [
  "0003_of_sessions.sql",
  "0011_campaign_drafts.sql",
  "0014_fan_segments.sql",
  "0038_vault_fan_filter.sql",
  "0071_masivos_inteligentes.sql",
  "0082_masivos_asistente.sql",
  "0083_masivos_informe.sql",
  "0084_masivos_reserva.sql",
];

/** UUID de la sesión de OnlyFans (of_session_account.id) de Jose. */
const JOSE_ACCOUNT = "c312c7d3-b3ad-4bef-a0ce-1e0cc3696ccf";
/** creator_id del CRM de Jose. No es un UUID: la compuerta lo rechaza. */
const JOSE_CREATOR = "ftzpx7r";

const OPEN: LaunchEnv = {
  FANLINK_ENABLE_SEND: "true",
  FANLINK_ENABLE_MASS_SEND: "true",
  FANLINK_MASS_TEST_ACCOUNTS: JOSE_ACCOUNT,
  FANLINK_MASS_TEST_MAX_FANS: "3",
  FANLINK_MASS_DRY_RUN: "false",
};

async function db(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const lite = new PGlite();
  for (const file of MIGRATIONS) await lite.exec(await readFile(path.join(dir, file), "utf8"));
  await lite.exec(
    `insert into of_session_account (id, creator_id, label, status) values ('${JOSE_ACCOUNT}', '${JOSE_CREATOR}', 'Jose', 'active')`,
  );
  const sql: ReadSql = { query: async <T>(text: string, params?: unknown[]) => (await lite.query<T>(text, params)).rows };
  return { pg: lite, sql };
}

function textWizard(): MassWizard {
  const w = emptyWizard("general");
  return { ...w, name: "Prueba", messages: [{ ...w.messages[0]!, body: "Hola" }], audience: { ...w.audience, all: false, include: ["whale"] } };
}

async function seed(sql: ReadSql, id = "d-jose"): Promise<void> {
  await saveWizardDraft(sql, {
    id,
    creatorId: JOSE_CREATOR,
    wizard: textWizard(),
    recipients: [{ fanKey: "f1", priceCents: null }],
    createdBy: { id: "dueña", name: "Dueña" },
    scheduledAt: null,
  });
}

function batchOf(accountId: string, env: LaunchEnv, delivered: string[]) {
  const recipients: RunnerRecipient[] = [{ fanKey: "f1", state: "pendiente", priceCents: null }];
  return runMassBatch({
    accountId,
    env,
    runState: "listo",
    recipients,
    currentState: () => "listo",
    claim: () => "ok",
    deliver: async (recipient) => {
      delivered.push(recipient.fanKey);
      return { ok: true, messageId: "m1" };
    },
    record: () => undefined,
  });
}

function unsendOpen(accountId: string, env: LaunchEnv): boolean {
  return massUnsendGate(accountId, env).open;
}

test("preflight, runner y anular se abren o se cierran juntos con el mismo UUID de sesión", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql);
    const pre = await massPreflight(sql, "d-jose", OPEN);
    assert.ok(pre);
    assert.equal(pre.creatorId, JOSE_CREATOR);
    assert.equal(pre.accountId, JOSE_ACCOUNT);
    assert.equal(pre.gateReason, null, "preflight debe abrirse con el UUID de la sesión");

    const delivered: string[] = [];
    const ran = await batchOf(pre.accountId!, OPEN, delivered);
    assert.equal(ran.status, "terminado", "el runner debe abrirse con el mismo UUID");
    assert.deepEqual(delivered, ["f1"]);
    assert.equal(unsendOpen(pre.accountId!, OPEN), true, "anular debe abrirse con el mismo UUID");

    // El creator_id del CRM no abre ninguna de las tres, ni como valor de la variable ni como argumento.
    const closedEnv: LaunchEnv = { ...OPEN, FANLINK_MASS_TEST_ACCOUNTS: JOSE_CREATOR };
    const preClosed = await massPreflight(sql, "d-jose", closedEnv);
    assert.ok(preClosed);
    assert.equal(preClosed.accountId, JOSE_ACCOUNT);
    assert.ok(preClosed.gateReason, "preflight se cierra si la variable no lleva el UUID");
    const deliveredClosed: string[] = [];
    const ranClosed = await batchOf(preClosed.accountId!, closedEnv, deliveredClosed);
    assert.equal(ranClosed.status, "bloqueado");
    assert.deepEqual(deliveredClosed, []);
    assert.equal(unsendOpen(preClosed.accountId!, closedEnv), false);
    assert.equal(massSendGate(JOSE_CREATOR, OPEN).open, false);
    assert.equal(unsendOpen(JOSE_CREATOR, OPEN), false);

    const launched = await runMassLaunch(sql, {
      draftId: "d-jose",
      actorId: "dueña",
      env: OPEN,
      mode: "real",
      names: async () => new Map(),
      bind: async ({ accountId }) => {
        assert.equal(accountId, JOSE_ACCOUNT);
        return {
          ok: true as const,
          deliver: async () => ({ ok: true as const, messageId: "m1" }),
        };
      },
    });
    assert.notEqual(launched.status, "bloqueado");
    assert.equal(launched.status, "terminado");

    await seed(sql, "d-jose-2");
    const blocked = await runMassLaunch(sql, {
      draftId: "d-jose-2",
      actorId: "dueña",
      env: closedEnv,
      mode: "real",
      names: async () => new Map(),
      bind: async () => assert.fail("no debe cargar el transporte con la compuerta cerrada"),
    });
    assert.equal(blocked.status, "bloqueado");
  } finally {
    await pg.close();
  }
});

test("sin fila en of_session_account la compuerta queda cerrada", async () => {
  const { pg, sql } = await db();
  try {
    await saveWizardDraft(sql, {
      id: "d-huérfano",
      creatorId: "otra-creadora",
      wizard: textWizard(),
      recipients: [{ fanKey: "f1", priceCents: null }],
      createdBy: { id: "dueña", name: "Dueña" },
      scheduledAt: null,
    });
    const pre = await massPreflight(sql, "d-huérfano", OPEN);
    assert.ok(pre);
    assert.equal(pre.accountId, null);
    assert.ok(pre.gateReason);
    const delivered: string[] = [];
    const ran = await batchOf("", OPEN, delivered);
    assert.equal(ran.status, "bloqueado");
    assert.deepEqual(delivered, []);
    assert.equal(unsendOpen("", OPEN), false);
  } finally {
    await pg.close();
  }
});
