/**
 * Las rutas de la compuerta (preflight/lanzamiento, runner, anular y vault-send) usan el mismo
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
import { bindWizardMassDeliver, massPreflight, runMassLaunch, type LaunchEnv } from "./mass-launch.ts";
import { gatedUnsendWriter, massUnsendGate } from "./mass-unsend.ts";
import { handleVaultSend } from "../http/vault-http.ts";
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
/** Segunda sesión: otro UUID, otra creadora. No está en la lista de prueba. */
const OTHER_ACCOUNT = "11111111-2222-4333-8444-555555555555";
const OTHER_CREATOR = "otra";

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
    `insert into of_session_account (id, creator_id, label, status) values
      ('${JOSE_ACCOUNT}', '${JOSE_CREATOR}', 'Jose', 'active'),
      ('${OTHER_ACCOUNT}', '${OTHER_CREATOR}', 'Otra', 'active')`,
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


async function seedOther(sql: ReadSql, id = "d-otra"): Promise<void> {
  await saveWizardDraft(sql, {
    id,
    creatorId: OTHER_CREATOR,
    wizard: textWizard(),
    recipients: [{ fanKey: "f1", priceCents: null }],
    createdBy: { id: "dueña", name: "Dueña" },
    scheduledAt: null,
  });
}

function jsonRequest(body: unknown): Request {
  return new Request("http://local/api/vault-send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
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

function unsendOpen(accountId: string | null | undefined, env: LaunchEnv): boolean {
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
    assert.equal(massSendGate(null, OPEN).open, false);
    assert.equal(massSendGate(undefined, OPEN).open, false);
    assert.equal(unsendOpen(null, OPEN), false);
    const writer = gatedUnsendWriter(null, { ...OPEN, FANLINK_MASS_DRY_RUN: "false" }, async () => {
      assert.fail("no se llama al writer con id null");
      return { ok: false, reason: "x", wrote: false, action: "unsend" };
    });
    assert.equal(writer.unsend, null);
  } finally {
    await pg.close();
  }
});

test("con dos sesiones solo se abre la que está en FANLINK_MASS_TEST_ACCOUNTS", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql);
    await seedOther(sql);
    const preJose = await massPreflight(sql, "d-jose", OPEN);
    assert.ok(preJose);
    assert.equal(preJose.accountId, JOSE_ACCOUNT);
    assert.equal(preJose.gateReason, null);

    const preOther = await massPreflight(sql, "d-otra", OPEN);
    assert.ok(preOther);
    assert.equal(preOther.accountId, OTHER_ACCOUNT);
    assert.ok(preOther.gateReason, "la sesión que no está en la lista queda cerrada");

    assert.equal(unsendOpen(JOSE_ACCOUNT, OPEN), true);
    assert.equal(unsendOpen(OTHER_ACCOUNT, OPEN), false);

    let joseBinds = 0;
    const launched = await runMassLaunch(sql, {
      draftId: "d-jose",
      actorId: "dueña",
      env: OPEN,
      mode: "real",
      names: async () => new Map(),
      bind: async ({ accountId }) => {
        joseBinds += 1;
        assert.equal(accountId, JOSE_ACCOUNT);
        return { ok: true as const, deliver: async () => ({ ok: true as const, messageId: "m1" }) };
      },
    });
    assert.equal(launched.status, "terminado");
    assert.equal(joseBinds, 1);

    let otherBinds = 0;
    const blocked = await runMassLaunch(sql, {
      draftId: "d-otra",
      actorId: "dueña",
      env: OPEN,
      mode: "real",
      names: async () => new Map(),
      bind: async () => {
        otherBinds += 1;
        assert.fail("no debe cargar el transporte de la sesión que no está en la lista");
      },
    });
    assert.equal(blocked.status, "bloqueado");
    assert.equal(otherBinds, 0);
  } finally {
    await pg.close();
  }
});

test("el bind del wizard no carga el transporte con la compuerta cerrada", async () => {
  const wizard = textWizard();
  const names = new Map();
  let loaded = 0;
  const load = async () => {
    loaded += 1;
    assert.fail("no debe cargar el transporte firmado");
    return {
      bindLiveMassDeliver: async () => ({ ok: false as const, reason: "x" }),
      getOfSessionManager: async () => {
        throw new Error("no");
      },
    };
  };
  const closedOther = await bindWizardMassDeliver({ creatorId: OTHER_CREATOR, accountId: OTHER_ACCOUNT, wizard, names }, OPEN, load);
  assert.equal(closedOther.ok, false);
  const closedNull = await bindWizardMassDeliver({ creatorId: JOSE_CREATOR, accountId: null, wizard, names }, OPEN, load);
  assert.equal(closedNull.ok, false);
  assert.equal(loaded, 0);

  const opened = await bindWizardMassDeliver({ creatorId: JOSE_CREATOR, accountId: JOSE_ACCOUNT, wizard, names }, OPEN, async () => {
    loaded += 1;
    return {
      bindLiveMassDeliver: async () => ({ ok: true as const, deliver: async () => ({ ok: true as const, messageId: "m" }) }),
      getOfSessionManager: async () => ({}),
    };
  });
  assert.equal(opened.ok, true);
  assert.equal(loaded, 1);
});

test("vault-send en masivo resuelve el UUID de la sesión y ignora el accountId del cuerpo", async () => {
  const { pg, sql } = await db();
  const actor = { userId: "dueña", role: "owner" as const, perms: [] as string[], creatorIds: [] as string[] };
  try {
    let opened = 0;
    const spoof = await handleVaultSend(jsonRequest({
      mode: "mass",
      creatorId: OTHER_CREATOR,
      accountId: JOSE_ACCOUNT,
      itemIds: [],
    }), {
      session: async () => actor,
      sql,
      env: OPEN,
      openMass: async () => {
        opened += 1;
        return { delivered: true, reason: null };
      },
    });
    const spoofBody = await spoof.json() as { sent: boolean; opened: boolean };
    assert.equal(spoofBody.sent, false);
    assert.equal(spoofBody.opened, false);
    assert.equal(opened, 0);

    const honest = await handleVaultSend(jsonRequest({
      mode: "mass",
      creatorId: JOSE_CREATOR,
      accountId: OTHER_ACCOUNT,
      itemIds: [],
    }), {
      session: async () => actor,
      sql,
      env: OPEN,
      openMass: async () => {
        opened += 1;
        return { delivered: true, reason: null };
      },
    });
    const honestBody = await honest.json() as { sent: boolean; opened: boolean };
    assert.equal(honestBody.sent, true);
    assert.equal(honestBody.opened, true);
    assert.equal(opened, 1);
  } finally {
    await pg.close();
  }
});

test("un chatter no lanza un masivo por vault-send sobre una creadora que no tiene asignada", async () => {
  const { pg, sql } = await db();
  const chatter = { userId: "chatter", role: "member" as const, perms: ["mensajes", "vault"], creatorIds: [JOSE_CREATOR] };
  try {
    let opened = 0;
    const denied = await handleVaultSend(jsonRequest({
      mode: "mass",
      creatorId: OTHER_CREATOR,
      accountId: JOSE_ACCOUNT,
      itemIds: [],
    }), {
      session: async () => chatter,
      sql,
      env: OPEN,
      openMass: async () => {
        opened += 1;
        return { delivered: true, reason: null };
      },
    });
    assert.equal(denied.status, 403);
    const body = await denied.json() as { sent: boolean; opened: boolean; reason: string };
    assert.equal(body.sent, false);
    assert.equal(body.opened, false);
    assert.equal(body.reason, "Sin datos");
    assert.equal(opened, 0);
  } finally {
    await pg.close();
  }
});
