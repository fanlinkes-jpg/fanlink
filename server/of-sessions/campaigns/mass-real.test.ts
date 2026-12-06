/**
 * Lanzamiento REAL de masivos con PPV, medios y «Todos los fans»: lo que se desbloquea, lo que sigue bloqueado
 * (varios mensajes, desenvío automático, etiquetas), la comprobación de la bóveda al lanzar y la idempotencia.
 * PGlite; el transporte es de mentira y no abre red. Nada de esto está probado contra OnlyFans.
 * DATOS DE PRUEBA: cuenta, fans y medios inventados.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { ReadSql } from "../sync/store.ts";
import { emptyWizard, type MassWizard } from "../../../src/lib/mass/wizard.ts";
import type { DeliverContext, DeliverResult, RunnerRecipient } from "../../../src/lib/mass/runner.ts";
import { runMassBatch, launchNote } from "../../../src/lib/mass/runner.ts";
import { massPreflight, runMassLaunch, settleOrDetach, type BindDeliver, type LaunchEnv } from "./mass-launch.ts";
import { MASS_UNSUPPORTED } from "../send/mass-transport.ts";
import { deliverResultFromPost } from "../send/mass-transport-live.ts";
import { CONSENT_REASON } from "../send/reject-body.ts";
import { loadRecipients, saveWizardDraft } from "./mass-wizard-store.ts";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");
const MIGRATIONS = ["0003_of_sessions.sql", "0011_campaign_drafts.sql", "0014_fan_segments.sql", "0037_vault_mirror.sql", "0038_vault_fan_filter.sql", "0071_masivos_inteligentes.sql", "0082_masivos_asistente.sql", "0083_masivos_informe.sql", "0084_masivos_reserva.sql"];
const CUENTA = "11111111-2222-4333-8444-555555555555";
/** Producción: borrador real, sin tope de fans. */
const PROD: LaunchEnv = { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: CUENTA, FANLINK_MASS_TEST_MAX_FANS: "off", FANLINK_MASS_DRY_RUN: "false" };

async function db(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const lite = new PGlite();
  for (const file of MIGRATIONS) await lite.exec(await readFile(path.join(dir, file), "utf8"));
  await lite.exec(`insert into of_session_account (id, creator_id, label, status) values ('${CUENTA}', '${CUENTA}', 'Prueba', 'active')`);
  await lite.exec(`insert into of_vault_item (creator_id, item_key, title, kind, folder) values
    ('${CUENTA}', '111', 'foto gratis', 'photo', 'Mensajes'),
    ('${CUENTA}', '222', 'video de pago', 'video', 'Mensajes'),
    ('${CUENTA}', '333', 'No vender esta', 'photo', 'Mensajes')`);
  const sql: ReadSql = { query: async <T>(text: string, params?: unknown[]) => (await lite.query<T>(text, params)).rows };
  return { pg: lite, sql };
}

/** Masivo con PPV (1 medio gratis de vista previa + 1 de pago), «Todos los fans» y «Parar si responde». */
function ppvWizard(over: Partial<MassWizard> = {}): MassWizard {
  const w = emptyWizard("prioritario");
  return {
    ...w,
    name: "PPV",
    stopOnReply: true,
    audience: { ...w.audience, all: true },
    messages: [{ ...w.messages[0]!, body: "Hola {name}", vaultIds: ["111", "222"], ppvVaultIds: ["222"], prices: { whale: 1_500, "sin-gasto": 500 } }],
    ...over,
  };
}

async function seed(sql: ReadSql, id: string, wizard: MassWizard, fans: Array<[string, number | null]>): Promise<void> {
  await saveWizardDraft(sql, {
    id, creatorId: CUENTA, wizard,
    recipients: fans.map(([fanKey, priceCents]) => ({ fanKey, priceCents })),
    createdBy: { id: "dueña", name: "Dueña" }, scheduledAt: null,
  });
}

function fakeBind(seen: Array<{ fanKey: string; priceCents: number | null }>): { bind: BindDeliver; binds: () => number } {
  let binds = 0;
  const bind: BindDeliver = async () => {
    binds += 1;
    return {
      ok: true,
      deliver: async (recipient: RunnerRecipient, ctx: DeliverContext): Promise<DeliverResult> => {
        if (await ctx.beforeSend()) return { ok: false, error: "Parado antes de enviar", outcome: "no-salio", stop: "parado" };
        seen.push({ fanKey: recipient.fanKey, priceCents: recipient.priceCents });
        return { ok: true, messageId: String(seen.length) };
      },
    };
  };
  return { bind, binds: () => binds };
}

const names = async () => new Map<string, { name: string | null; nickname: string | null }>();

test("PPV con medios a «Todos los fans» y «Parar si responde» sale: cada fan con su precio y sin tope de fans", async () => {
  const { pg, sql } = await db();
  try {
    const fans: Array<[string, number | null]> = Array.from({ length: 40 }, (_, i) => [`${1000 + i}`, i % 2 ? 500 : 1_500]);
    await seed(sql, "d-ppv", ppvWizard(), fans);
    const pre = await massPreflight(sql, "d-ppv", PROD);
    assert.equal(pre?.block, null);
    assert.equal(pre?.gateReason, null);
    const seen: Array<{ fanKey: string; priceCents: number | null }> = [];
    const { bind } = fakeBind(seen);
    const outcome = await runMassLaunch(sql, { draftId: "d-ppv", actorId: "dueña", env: PROD, mode: "real", bind, names });
    assert.equal(outcome.status, "terminado");
    assert.equal(seen.length, 40);
    assert.deepEqual(seen.slice(0, 2).map((item) => item.priceCents), [1_500, 500]);
    assert.ok((await loadRecipients(sql, "d-ppv")).every((row) => row.state === "enviado"));
  } finally {
    await pg.close();
  }
});

test("la prueba sin enviar (dry-run) ya no avisa de bloqueo por PPV, medios o Todos los fans", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, "d-seco", ppvWizard(), [["1001", 1_500], ["1002", 500]]);
    const seen: Array<{ fanKey: string; priceCents: number | null }> = [];
    const { bind, binds } = fakeBind(seen);
    const outcome = await runMassLaunch(sql, { draftId: "d-seco", actorId: "dueña", env: { ...PROD, FANLINK_MASS_DRY_RUN: "true" }, mode: "real", bind, names });
    assert.equal(outcome.status, "simulado");
    assert.equal(outcome.status === "simulado" && outcome.blocked, null);
    assert.equal(binds(), 0);
    assert.equal(seen.length, 0);
  } finally {
    await pg.close();
  }
});

test("varios mensajes, desenvío automático y etiquetas siguen bloqueados con su texto y no abren el transporte", async () => {
  const { pg, sql } = await db();
  try {
    const base = ppvWizard();
    const piece = base.messages[0]!;
    const cases: Array<[string, MassWizard, string]> = [
      ["d-multi", { ...base, messages: [piece, { ...piece, delayMinutes: 5 }] }, MASS_UNSUPPORTED.messages],
      ["d-unsend", { ...base, unsend: { enabled: true, hours: 1, minutes: 0 } }, MASS_UNSUPPORTED.unsend],
      ["d-tags", { ...base, tagCreatorIds: ["c1"] }, MASS_UNSUPPORTED.tags],
    ];
    for (const [id, wizard, expected] of cases) {
      await seed(sql, id, wizard, [["1001", 1_500]]);
      const seen: Array<{ fanKey: string; priceCents: number | null }> = [];
      const { bind, binds } = fakeBind(seen);
      const outcome = await runMassLaunch(sql, { draftId: id, actorId: "dueña", env: PROD, mode: "real", bind, names });
      assert.equal(outcome.status, "bloqueado", id);
      assert.equal(outcome.status === "bloqueado" && outcome.reason, expected, id);
      assert.equal(binds(), 0, id);
      assert.equal(seen.length, 0, id);
      assert.deepEqual((await loadRecipients(sql, id)).map((row) => row.state), ["pendiente"], id);
      assert.equal(launchNote(outcome), expected, id);
    }
  } finally {
    await pg.close();
  }
});

test("al lanzar se vuelve a mirar la bóveda: un medio en NO VENDER o que ya no existe bloquea y no envía nada", async () => {
  const { pg, sql } = await db();
  try {
    const w = ppvWizard();
    const noVender: MassWizard = { ...w, messages: [{ ...w.messages[0]!, vaultIds: ["111", "333"], ppvVaultIds: ["333"] }] };
    await seed(sql, "d-nv", noVender, [["1001", 1_500]]);
    const seen: Array<{ fanKey: string; priceCents: number | null }> = [];
    const { bind, binds } = fakeBind(seen);
    const blocked = await runMassLaunch(sql, { draftId: "d-nv", actorId: "dueña", env: PROD, mode: "real", bind, names });
    assert.equal(blocked.status, "bloqueado");
    assert.match(blocked.status === "bloqueado" ? blocked.reason : "", /NO VENDER/);

    const missing: MassWizard = { ...w, messages: [{ ...w.messages[0]!, vaultIds: ["111", "999"], ppvVaultIds: ["999"] }] };
    await seed(sql, "d-falta", missing, [["1001", 1_500]]);
    const gone = await runMassLaunch(sql, { draftId: "d-falta", actorId: "dueña", env: PROD, mode: "real", bind, names });
    assert.equal(gone.status, "bloqueado");
    assert.match(gone.status === "bloqueado" ? gone.reason : "", /999/);
    assert.equal(binds(), 0);
    assert.equal(seen.length, 0);
  } finally {
    await pg.close();
  }
});

test("idempotencia con PPV: dos lanzamientos a la vez y un relanzamiento no mandan nada dos veces", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, "d-idem", ppvWizard(), [["1001", 1_500], ["1002", 500], ["1003", 1_500]]);
    const seen: Array<{ fanKey: string; priceCents: number | null }> = [];
    const { bind } = fakeBind(seen);
    const launch = () => runMassLaunch(sql, { draftId: "d-idem", actorId: "dueña", env: PROD, mode: "real", bind, names });
    const [a, b] = await Promise.all([launch(), launch()]);
    assert.deepEqual([a.status, b.status].sort(), ["bloqueado", "terminado"]);
    assert.deepEqual(seen.map((item) => item.fanKey).sort(), ["1001", "1002", "1003"]);
    const again = await launch();
    assert.equal(again.status, "bloqueado");
    assert.equal(seen.length, 3);
  } finally {
    await pg.close();
  }
});

test("«Consent not accepted»: el fan queda fallido con el texto en español y el lote se para; el resto sigue pendiente", async () => {
  const consent = deliverResultFromPost(
    { delivered: false, messageId: null, reason: CONSENT_REASON, stop: null, check: false, retryAfterMs: 0, dryRun: false, consent: true },
    "cuenta-consent",
  );
  assert.deepEqual(consent, { ok: false, error: CONSENT_REASON, outcome: "fallido", stop: "parado" });
  // Un rechazo normal (no consentimiento) no para el lote.
  const other = deliverResultFromPost(
    { delivered: false, messageId: null, reason: "OnlyFans dice: Wrong price", stop: null, check: false, retryAfterMs: 0, dryRun: false, consent: false },
    "cuenta-consent",
  );
  assert.deepEqual(other, { ok: false, error: "OnlyFans dice: Wrong price", outcome: "fallido" });

  const states = new Map<string, string>();
  const errors = new Map<string, string | null>();
  const delivered: string[] = [];
  const result = await runMassBatch({
    accountId: CUENTA,
    env: PROD,
    runState: "listo",
    recipients: ["1", "2", "3"].map((fanKey) => ({ fanKey, state: "pendiente" as const, priceCents: 1_500 })),
    currentState: () => "listo",
    claim: () => "ok",
    deliver: async (recipient) => {
      delivered.push(recipient.fanKey);
      return consent;
    },
    record: (fanKey, state, error) => {
      states.set(fanKey, state);
      errors.set(fanKey, error);
    },
  });
  assert.equal(result.status, "parado");
  assert.deepEqual(delivered, ["1"]);
  assert.equal(states.get("1"), "fallido");
  assert.equal(errors.get("1"), CONSENT_REASON);
  assert.equal(states.has("2"), false);
  assert.equal(launchNote(result), `No enviados: 1. ${CONSENT_REASON}`);
});

test("settleOrDetach: si acaba a tiempo devuelve el resultado; si no, sigue en segundo plano y un error tardío no se pierde", async () => {
  const quick = await settleOrDetach(Promise.resolve(7), 50, () => assert.fail("sin error"));
  assert.deepEqual(quick, { done: true, value: 7 });
  await assert.rejects(settleOrDetach(Promise.reject(new Error("pronto")), 50, () => assert.fail("llega a tiempo")), /pronto/);

  let finish: (value: string) => void = () => undefined;
  const slow = new Promise<string>((resolve) => { finish = resolve; });
  assert.deepEqual(await settleOrDetach(slow, 5, () => assert.fail("sin error")), { done: false });
  finish("tarde");
  assert.equal(await slow, "tarde");

  const late: unknown[] = [];
  let boom: (error: Error) => void = () => undefined;
  const failing = new Promise<string>((_, reject) => { boom = reject; });
  assert.deepEqual(await settleOrDetach(failing, 5, (error) => late.push(error)), { done: false });
  boom(new Error("tarde"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(late.length, 1);
  assert.match(String((late[0] as Error).message), /tarde/);
});
