/** Almacén del asistente de masivos en PGlite. DATOS DE PRUEBA: cuenta y fans inventados. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { ReadSql } from "../sync/store.ts";
import { emptyWizard, type MassWizard } from "../../../src/lib/mass/wizard.ts";
import { newAuto } from "../../../src/lib/mass/auto.ts";
import { deleteAutoMessage, listAutoMessages, readAutoCreator, saveAutoMessage } from "./auto-message-store.ts";
import { cancelMassDraft, listMassReportRows, listMassRows, loadAutoHistory, loadBoughtItems, loadMassHistory, loadMassResults, loadRecipients, loadWizardDraft, readDraftMeta, recordRecipient, rowStatus, saveWizardDraft, setRunState } from "./mass-wizard-store.ts";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");

async function db(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  for (const file of ["0011_campaign_drafts.sql", "0014_fan_segments.sql", "0038_vault_fan_filter.sql", "0071_masivos_inteligentes.sql", "0082_masivos_asistente.sql", "0083_masivos_informe.sql", "0084_masivos_reserva.sql"]) {
    await pg.exec(await readFile(path.join(dir, file), "utf8"));
  }
  return { pg, sql: { query: async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows } };
}

/** Reserva el fan (pendiente → enviando) y cierra la reserva, como hace el motor. */
async function closeAs(sql: ReadSql, draftId: string, fanKey: string, state: "enviado" | "fallido", error: string | null): Promise<void> {
  await sql.query("update of_mass_recipient set state = 'enviando' where draft_id = $1 and fan_key = $2 and state = 'pendiente'", [draftId, fanKey]);
  assert.equal(await recordRecipient(sql, draftId, fanKey, state, error), true);
}

const wizard = (): MassWizard => ({
  ...emptyWizard("prioritario"),
  name: "Viernes",
  messages: [
    { body: "Hola {name}", vaultIds: ["v1", "v2"], ppvVaultIds: ["v1"], prices: { whale: 2_500, top: null }, delayMinutes: 0 },
    { body: "¿Lo viste?", vaultIds: ["v3"], ppvVaultIds: [], prices: {}, delayMinutes: 30 },
  ],
  audience: { ...emptyWizard().audience, include: ["whale", "top"] },
});

test("guarda el masivo con una fila pendiente por fan, lo lista y no marca nada como enviado", async () => {
  const { pg, sql } = await db();
  try {
    await saveWizardDraft(sql, {
      id: "m1", creatorId: "cuenta-prueba", wizard: wizard(),
      recipients: [{ fanKey: "f1", priceCents: 2_500 }, { fanKey: "f2", priceCents: null }],
      createdBy: { id: "u1", name: "Ana" }, scheduledAt: null,
    });
    const rows = await listMassRows(sql, null);
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.status, "borrador");
    assert.equal(row.priority, true);
    assert.equal(row.kind, "prioritario");
    assert.equal(row.messages, 2);
    assert.equal(row.senderName, "Ana");
    assert.equal(row.attachments, 3);
    assert.equal(row.minPriceCents, 2_500);
    assert.equal(row.recipients, 2);
    assert.deepEqual((await loadRecipients(sql, "m1")).map((item) => item.state), ["pendiente", "pendiente"]);
    assert.deepEqual(await listMassRows(sql, ["otra"]), []);
    const stored = await pg.query<{ wizard_json: string }>("select wizard_json from of_campaign_draft where id = 'm1'");
    assert.equal(JSON.parse(stored.rows[0]!.wizard_json).name, "Viernes");
  } finally {
    await pg.close();
  }
});

test("guarda y devuelve la mezcla de un medio gratis y otro de pago con su precio, en el mismo orden", async () => {
  const { pg, sql } = await db();
  try {
    const mixed: MassWizard = {
      ...emptyWizard("general"),
      name: "Mezcla",
      messages: [{ body: "Hola {name}", vaultIds: ["m1", "m2"], ppvVaultIds: ["m2"], prices: { whale: 1_000, top: 1_000 }, delayMinutes: 0 }],
      audience: { ...emptyWizard().audience, include: ["whale", "top"] },
    };
    await saveWizardDraft(sql, {
      id: "mix", creatorId: "cuenta-prueba", wizard: mixed,
      recipients: [{ fanKey: "f1", priceCents: 1_000 }],
      createdBy: { id: "u1", name: null }, scheduledAt: null,
    });
    const loaded = await loadWizardDraft(sql, "mix");
    assert.deepEqual(loaded?.wizard.messages[0]?.vaultIds, ["m1", "m2"]);
    assert.deepEqual(loaded?.wizard.messages[0]?.ppvVaultIds, ["m2"]);
    assert.deepEqual(loaded?.wizard.messages[0]?.prices, { whale: 1_000, top: 1_000 });
    assert.equal((await listMassRows(sql, null))[0]!.attachments, 2);
  } finally {
    await pg.close();
  }
});

test("pausar, registrar un envío y leer el historial para el límite por fan", async () => {
  const { pg, sql } = await db();
  try {
    await saveWizardDraft(sql, {
      id: "m2", creatorId: "cuenta-prueba", wizard: wizard(),
      recipients: [{ fanKey: "f1", priceCents: null }, { fanKey: "f2", priceCents: null }],
      createdBy: { id: "u1", name: null }, scheduledAt: "2026-12-05T19:00:00.000Z",
    });
    assert.equal((await listMassRows(sql, null))[0]!.status, "programado");
    await setRunState(sql, "m2", "pausado");
    assert.deepEqual(await readDraftMeta(sql, "m2"), { creatorId: "cuenta-prueba", runState: "pausado" });
    assert.equal((await listMassRows(sql, null))[0]!.status, "pausado");
    await setRunState(sql, "m2", "listo");
    // Sin reserva no se marca nada: recordRecipient solo cierra filas en «enviando».
    assert.equal(await recordRecipient(sql, "m2", "f1", "enviado", null), false);
    assert.equal((await loadRecipients(sql, "m2")).find((row) => row.fanKey === "f1")?.state, "pendiente");
    await closeAs(sql, "m2", "f1", "enviado", null);
    assert.equal((await listMassRows(sql, null))[0]!.status, "enviando");
    const history = await loadMassHistory(sql, "cuenta-prueba", 24);
    assert.equal(history.get("f1")?.length, 1);
    assert.equal(history.has("f2"), false);
    // «enviando» y «comprobar» también cuentan: un Duplicar no los vuelve a incluir.
    await sql.query("update of_mass_recipient set state = 'enviando', claimed_at = now() where draft_id = 'm2' and fan_key = 'f2'");
    await sql.query("insert into of_mass_recipient (draft_id, creator_id, fan_key, state, claimed_at) values ('m2', 'cuenta-prueba', 'f3', 'comprobar', now())");
    const again = await loadMassHistory(sql, "cuenta-prueba", 24);
    assert.equal(again.get("f1")?.length, 1);
    assert.equal(again.has("f2"), true);
    assert.equal(again.has("f3"), true);
    await assert.rejects(pg.query("update of_campaign_draft set run_state = 'otro' where id = 'm2'"));
  } finally {
    await pg.close();
  }
});

test("estado de la fila", () => {
  assert.equal(rowStatus({ status: "draft", runState: "listo", pendientes: 3, enviados: 0 }), "borrador");
  assert.equal(rowStatus({ status: "scheduled", runState: "listo", pendientes: 3, enviados: 0 }), "programado");
  assert.equal(rowStatus({ status: "scheduled", runState: "pausado", pendientes: 3, enviados: 1 }), "pausado");
  assert.equal(rowStatus({ status: "draft", runState: null, pendientes: 0, enviados: 3 }), "enviado");
});

test("resultados: enviados del CRM; vistos, comprados e ingresos «Sin datos» (null)", async () => {
  const { pg, sql } = await db();
  try {
    await saveWizardDraft(sql, {
      id: "m3", creatorId: "cuenta-prueba", wizard: wizard(),
      recipients: [{ fanKey: "f1", priceCents: null }, { fanKey: "f2", priceCents: null }, { fanKey: "f3", priceCents: null }],
      createdBy: { id: "u1", name: null }, scheduledAt: null,
    });
    await closeAs(sql, "m3", "f1", "enviado", null);
    await closeAs(sql, "m3", "f2", "fallido", "x");
    assert.deepEqual(await loadMassResults(sql, "m3"), { enviados: 1, pendientes: 1, fallidos: 1, omitidos: 0, vistos: null, comprados: null, ingresosCents: null });
  } finally {
    await pg.close();
  }
});

test("mejoras: quién compró ya esos medios y quién recibió un automático", async () => {
  const { pg, sql } = await db();
  try {
    await pg.exec(`insert into of_vault_fan_send (id, creator_id, fan_key, item_key, purchased) values
      ('s1', 'cuenta-prueba', 'f1', 'v1', true),
      ('s2', 'cuenta-prueba', 'f2', 'v1', null),
      ('s3', 'cuenta-prueba', 'f3', 'v2', true),
      ('s4', 'otra', 'f4', 'v1', true)`);
    const bought = await loadBoughtItems(sql, "cuenta-prueba", ["v1"]);
    assert.deepEqual([...bought.keys()], ["f1"], "purchased null no cuenta como compra; otra creadora tampoco");
    assert.equal((await loadAutoHistory(sql, "cuenta-prueba", 6)).size, 0, "sin motor de automáticos no hay historial");
    await pg.exec("insert into of_auto_send (auto_id, creator_id, fan_key, sent_at) values ('a1', 'cuenta-prueba', 'f1', now() - interval '1 hour'), ('a1', 'cuenta-prueba', 'f2', now() - interval '10 hours')");
    assert.deepEqual([...(await loadAutoHistory(sql, "cuenta-prueba", 6)).keys()], ["f1"]);
    assert.equal((await loadAutoHistory(sql, "cuenta-prueba", 0)).size, 0);
  } finally {
    await pg.close();
  }
});

test("automáticos: guardar, listar, no pisar otra creadora y borrar", async () => {
  const { pg, sql } = await db();
  try {
    const auto = { ...newAuto("cuenta-prueba", "caduca_pronto"), id: "a1", daysBefore: 5 };
    await saveAutoMessage(sql, auto, { id: "u1", name: "Ana" });
    let rows = await listAutoMessages(sql, ["cuenta-prueba"]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.trigger, "caduca_pronto");
    assert.equal(rows[0]!.daysBefore, 5);
    assert.equal(rows[0]!.createdByName, "Ana");
    assert.equal(rows[0]!.stopOnReply, true);
    await saveAutoMessage(sql, { ...auto, name: "Cambiado" }, { id: "u1", name: "Ana" });
    await saveAutoMessage(sql, { ...auto, creatorId: "otra", name: "Pisado" }, { id: "u2", name: null });
    rows = await listAutoMessages(sql, null);
    assert.deepEqual(rows.map((row) => [row.creatorId, row.name]), [["cuenta-prueba", "Cambiado"]]);
    assert.equal(await readAutoCreator(sql, "a1"), "cuenta-prueba");
    await assert.rejects(pg.query("insert into of_auto_message (id, creator_id, trigger, name, config_json) values ('a2', 'c', 'inventado', 'x', '{}')"));
    await deleteAutoMessage(sql, "a1");
    assert.deepEqual(await listAutoMessages(sql, null), []);
  } finally {
    await pg.close();
  }
});

test("cancelar deja registro y pasa los pendientes a omitido; un enviado no se toca ni se deshace", async () => {
  const { pg, sql } = await db();
  try {
    await saveWizardDraft(sql, {
      id: "m3", creatorId: "cuenta-prueba", wizard: wizard(),
      recipients: [{ fanKey: "f1", priceCents: null }, { fanKey: "f2", priceCents: null }],
      createdBy: { id: "u1", name: "Ana" }, scheduledAt: null,
    });
    await closeAs(sql, "m3", "f1", "enviado", null);
    const done = await cancelMassDraft(sql, "m3", { id: "u2", name: "Luis" });
    assert.equal(done.ok, true);
    assert.equal((await listMassRows(sql, null))[0]!.status, "cancelado");
    assert.deepEqual(await readDraftMeta(sql, "m3"), { creatorId: "cuenta-prueba", runState: "cancelado" });
    const rec = await loadRecipients(sql, "m3");
    assert.equal(rec.find((item) => item.fanKey === "f1")?.state, "enviado");
    assert.equal(rec.find((item) => item.fanKey === "f2")?.state, "omitido");
    const report = (await listMassReportRows(sql, null)).find((item) => item.id === "m3");
    assert.equal(report?.canceledBy, "Luis");
    assert.equal(report?.vistos, null);
    assert.equal(report?.enviados, 1);
    const again = await cancelMassDraft(sql, "m3", { id: "u2", name: "Luis" });
    assert.equal(again.ok, false);
    const copy = await loadWizardDraft(sql, "m3");
    assert.equal(copy?.wizard.name, "Viernes");
  } finally {
    await pg.close();
  }
});

test("los borradores viejos de Campañas (sin asistente) no salen en la lista ni en el informe", async () => {
  const { pg, sql } = await db();
  try {
    await pg.query(
      `insert into of_campaign_draft (id, creator_id, name, segment, body, scheduled_at, recipient_count, status)
       values ('viejo', 'cuenta-prueba', 'Campaña vieja', 'grupos', 'Hola', now(), 500, 'scheduled')`,
    );
    assert.equal((await listMassRows(sql, null)).some((row) => row.id === "viejo"), false);
    assert.equal((await listMassReportRows(sql, null)).some((row) => row.id === "viejo"), false);
  } finally {
    await pg.close();
  }
});
