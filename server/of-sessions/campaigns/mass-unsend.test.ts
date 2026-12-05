/** «Anular envío» de un masivo en PGlite con fetch simulado. DATOS DE PRUEBA: cuenta, fans e ids inventados. No llama a OnlyFans. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { ReadSql } from "../sync/store.ts";
import type { StorageStateFile } from "../sessions/storage-state.ts";
import type { SignRules } from "../sync/of-sign.ts";
import { MESSAGE_ACTION_TIMEOUT_REASON, messageActionPlan, UNSEND_NOT_FOUND_REASON, writeMessageAction } from "../sync/message-actions.ts";
import { emptyWizard, type MassWizard } from "../../../src/lib/mass/wizard.ts";
import { listMassReportRows, loadRecipients, readDraftMeta, recordRecipient, saveWizardDraft } from "./mass-wizard-store.ts";
import { UNSEND_BAD_FAN, UNSEND_DRY_RUN_REASON, UNSEND_NO_MESSAGE_ID, gatedUnsendWriter, massUnsendGate, unsendMassDraft, unsendRequestFor, type UnsendWriter } from "./mass-unsend.ts";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");

async function db(withUnsend = true): Promise<{ pg: PGlite; sql: ReadSql }> {
  const pg = new PGlite();
  const files = ["0011_campaign_drafts.sql", "0014_fan_segments.sql", "0038_vault_fan_filter.sql", "0071_masivos_inteligentes.sql", "0082_masivos_asistente.sql", "0083_masivos_informe.sql", "0084_masivos_reserva.sql"];
  if (withUnsend) files.push("0085_masivos_anular.sql", "0087_masivos_anular_reserva.sql");
  for (const file of files) await pg.exec(await readFile(path.join(dir, file), "utf8"));
  return { pg, sql: { query: async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows } };
}

const rules: SignRules = {
  staticParam: "param",
  format: "1:{}:{:x}:2",
  checksumIndexes: [0, 1],
  checksumConstants: [50, 50],
  checksumConstant: 100,
  appToken: "token",
  removeHeaders: ["user-id"],
};
const account = { creatorId: "cuenta-prueba", accountId: "a1", handle: "ana", userId: "42", label: "Ana" };

function state(): StorageStateFile {
  const cookie = (name: string, value: string) => ({ name, value, domain: ".onlyfans.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const });
  return {
    cookies: [cookie("auth_id", "42"), cookie("sess", "ok")],
    origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "huella" }] }],
  };
}

/** Writer real (writeMessageAction) con fetch simulado. `reply` decide la respuesta por ruta. */
function harness(flag: string | undefined, reply: (path: string) => { status: number; payload: unknown } = () => ({ status: 200, payload: { success: true } })) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const deps = {
    rules,
    now: () => 1_700_000_000_000,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ method: (init?.method ?? "GET").toUpperCase(), path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
      const out = reply(url.pathname);
      return { status: out.status, ok: out.status >= 200 && out.status < 300, json: async () => out.payload } as unknown as Response;
    }) as typeof fetch,
  };
  const unsend: UnsendWriter = (request, opts) => writeMessageAction({ flag, allowlist: undefined, account, state: state(), deps, request, retried: opts?.retried });
  return { calls, unsend };
}

const wizard = (): MassWizard => ({
  ...emptyWizard("general"),
  name: "Prueba",
  messages: [{ body: "Hola", vaultIds: [], ppvVaultIds: [], prices: {}, delayMinutes: 0 }],
});

/** Masivo con fans enviados (con o sin id de OnlyFans) y pendientes. */
async function seed(sql: ReadSql, sent: Array<{ fanKey: string; messageId: string | null }>, pending: string[] = []): Promise<void> {
  await saveWizardDraft(sql, {
    id: "m1", creatorId: "cuenta-prueba", wizard: wizard(),
    recipients: [...sent.map((item) => item.fanKey), ...pending].map((fanKey) => ({ fanKey, priceCents: null })),
    createdBy: { id: "u1", name: "Ana" }, scheduledAt: null,
  });
  for (const item of sent) {
    await sql.query("update of_mass_recipient set state = 'enviando' where draft_id = 'm1' and fan_key = $1", [item.fanKey]);
    assert.equal(await recordRecipient(sql, "m1", item.fanKey, "enviado", null, item.messageId), true);
  }
}

const by = { id: "u1", name: "Ana" };

async function unsentAt(sql: ReadSql, fanKey: string): Promise<{ unsent_at: unknown; unsend_error: string | null }> {
  const rows = await sql.query<{ unsent_at: unknown; unsend_error: string | null }>(
    "select unsent_at, unsend_error from of_mass_recipient where draft_id = 'm1' and fan_key = $1", [fanKey]);
  return rows[0]!;
}

test("el plan de anular es DELETE /api2/v2/messages/{id} con withUserId del fan", () => {
  const plan = unsendRequestFor({ fanKey: "482191", messageId: "9001" });
  assert.equal(plan.ok, true);
  assert.ok(plan.ok);
  assert.deepEqual(plan.request, { action: "unsend", messageId: "9001", fanId: "482191" });
  assert.deepEqual(messageActionPlan(plan.request), { ok: true, method: "DELETE", path: "/api2/v2/messages/9001", body: { withUserId: 482191 } });
  assert.deepEqual(unsendRequestFor({ fanKey: "482191", messageId: null }), { ok: false, reason: UNSEND_NO_MESSAGE_ID });
  assert.deepEqual(unsendRequestFor({ fanKey: "fan-sin-id", messageId: "9001" }), { ok: false, reason: UNSEND_BAD_FAN });
  assert.deepEqual(unsendRequestFor({ fanKey: "482191", messageId: "9001/../queue" }), { ok: false, reason: UNSEND_NO_MESSAGE_ID });
});

test("anula en OnlyFans cada fan enviado con id y solo lo marca cuando OnlyFans confirma", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }, { fanKey: "222", messageId: "9002" }]);
    const { calls, unsend } = harness("true");
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.deepEqual(calls, [
      { method: "DELETE", path: "/api2/v2/messages/9001", body: { withUserId: 111 } },
      { method: "DELETE", path: "/api2/v2/messages/9002", body: { withUserId: 222 } },
    ]);
    assert.equal(result.anulados, 2);
    assert.equal(result.fallidos, 0);
    assert.equal(result.ok, true);
    assert.ok((await unsentAt(sql, "111")).unsent_at);
    // Siguen en «enviado»: salieron de verdad y cuentan en el tope.
    assert.deepEqual((await loadRecipients(sql, "m1")).map((row) => row.state), ["enviado", "enviado"]);
    const report = (await listMassReportRows(sql, null))[0]!;
    assert.equal(report.anulables, 0);
    assert.equal(report.anulados, 2);
    // Una segunda pulsación no vuelve a llamar.
    const again = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 2);
    assert.equal(again.anulados, 0);
  } finally {
    await pg.close();
  }
});

test("sin id de mensaje o con fan no numérico no llama a OnlyFans y lo cuenta como no anulado con motivo", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: null }, { fanKey: "fan-sin-id", messageId: "9003" }]);
    const { calls, unsend } = harness("true");
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 0);
    assert.equal(result.anulados, 0);
    assert.equal(result.fallidos, 2);
    assert.deepEqual(result.failures.sort((a, b) => a.fanKey.localeCompare(b.fanKey)), [
      { fanKey: "111", reason: UNSEND_NO_MESSAGE_ID },
      { fanKey: "fan-sin-id", reason: UNSEND_BAD_FAN },
    ]);
    assert.equal((await unsentAt(sql, "111")).unsent_at, null);
    // Sin id no cuenta como anulable para el botón.
    assert.equal((await listMassReportRows(sql, null))[0]!.anulables, 1);
  } finally {
    await pg.close();
  }
});

test("si OnlyFans falla o no confirma, no se marca como anulado y se guarda el motivo", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }, { fanKey: "222", messageId: "9002" }, { fanKey: "333", messageId: "9003" }]);
    const { calls, unsend } = harness("true", (p) => p.endsWith("/9001")
      ? { status: 400, payload: { error: { message: "Message can not be deleted" } } }
      : p.endsWith("/9002")
        ? { status: 200, payload: { success: false } }
        : { status: 200, payload: { success: true } });
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 3);
    assert.equal(result.anulados, 1);
    assert.equal(result.fallidos, 2);
    assert.equal(result.ok, false);
    assert.equal((await unsentAt(sql, "111")).unsent_at, null);
    assert.equal((await unsentAt(sql, "111")).unsend_error, "Message can not be deleted");
    assert.equal((await unsentAt(sql, "222")).unsent_at, null);
    assert.ok((await unsentAt(sql, "333")).unsent_at);
    assert.equal((await listMassReportRows(sql, null))[0]!.anulables, 2);
  } finally {
    await pg.close();
  }
});

test("con FANLINK_ENABLE_SEND apagado no llama a OnlyFans y no marca nada", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }]);
    const { calls, unsend } = harness(undefined);
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 0);
    assert.equal(result.anulados, 0);
    assert.equal(result.failures[0]?.reason, "Envío real desactivado");
    assert.equal((await unsentAt(sql, "111")).unsent_at, null);
    // Sin writer (runtime con gate cerrado o sin sesión): tampoco llama.
    const closed = await unsendMassDraft(sql, { draftId: "m1", by, unsend: null, closedReason: "Envío real desactivado" });
    assert.equal(closed.fallidos, 1);
    assert.equal(closed.reason, "Envío real desactivado");
  } finally {
    await pg.close();
  }
});

test("si quedan pendientes, anular para la cola del CRM igual que Cancelar", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }], ["222"]);
    const { unsend } = harness("true");
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(result.colaParada, true);
    assert.equal(result.anulados, 1);
    assert.equal((await readDraftMeta(sql, "m1"))?.runState, "cancelado");
    const states = Object.fromEntries((await loadRecipients(sql, "m1")).map((row) => [row.fanKey, row.state]));
    assert.deepEqual(states, { "111": "enviado", "222": "omitido" });
  } finally {
    await pg.close();
  }
});

test("sin la migración 0085 no llama a OnlyFans y el informe sigue leyendo", async () => {
  const { pg, sql } = await db(false);
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }]);
    const { calls, unsend } = harness("true");
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 0);
    assert.match(result.reason ?? "", /0085/);
    const row = (await listMassReportRows(sql, null))[0]!;
    assert.equal(row.anulables, 1);
    assert.equal(row.anulados, 0);
  } finally {
    await pg.close();
  }
});

test("los fans que fallan siempre pasan al final: no bloquean a los que no se han intentado", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }, { fanKey: "222", messageId: "9002" }, { fanKey: "333", messageId: "9003" }]);
    const { calls, unsend } = harness("true", (p) => p.endsWith("/9003")
      ? { status: 200, payload: { success: true } }
      : { status: 400, payload: { error: { message: "Message can not be deleted" } } });
    // Tope 2: la primera pulsación intenta 111 y 222 (fallan) y deja 333 para la siguiente.
    const first = await unsendMassDraft(sql, { draftId: "m1", by, unsend, max: 2 });
    assert.deepEqual(calls.map((call) => call.path), ["/api2/v2/messages/9001", "/api2/v2/messages/9002"]);
    assert.equal(first.anulados, 0);
    assert.equal(first.fallidos, 2);
    assert.equal(first.pendientes, 1);
    // La segunda empieza por el que nunca se intentó (333), aunque 111 y 222 sigan primeros por fan_key; luego el intento más antiguo (111).
    const second = await unsendMassDraft(sql, { draftId: "m1", by, unsend, max: 2 });
    assert.equal(calls[2]?.path, "/api2/v2/messages/9003");
    assert.equal(second.anulados, 1);
    assert.equal(second.fallidos, 1);
    assert.equal(second.pendientes, 1);
    assert.ok((await unsentAt(sql, "333")).unsent_at);
    // Los que fallaron rotan por intento más antiguo: no se quedan siempre los mismos delante (222, luego 111).
    const third = await unsendMassDraft(sql, { draftId: "m1", by, unsend, max: 1 });
    assert.equal(third.fallidos, 1);
    assert.equal(third.pendientes, 1);
    assert.deepEqual(calls.slice(2).map((call) => call.path), ["/api2/v2/messages/9003", "/api2/v2/messages/9001", "/api2/v2/messages/9002"]);
    const fourth = await unsendMassDraft(sql, { draftId: "m1", by, unsend, max: 1 });
    assert.equal(calls[5]?.path, "/api2/v2/messages/9001");
    assert.equal(fourth.pendientes, 1);
  } finally {
    await pg.close();
  }
});

test("los fans sin id de mensaje se cuentan aparte aunque queden detrás del tope", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }, { fanKey: "222", messageId: "9002" }, { fanKey: "333", messageId: null }, { fanKey: "444", messageId: null }]);
    const { calls, unsend } = harness("true");
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend, max: 1 });
    assert.equal(calls.length, 1);
    assert.equal(result.anulados, 1);
    // «Faltan N» solo cuenta los que otra pulsación sí puede anular; los sin id van en su propio número.
    assert.equal(result.pendientes, 1);
    assert.equal(result.sinId, 2);
    assert.equal(result.fallidos, 0);
  } finally {
    await pg.close();
  }
});

test("dos pulsaciones a la vez no repiten el DELETE de un fan", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }, { fanKey: "222", messageId: "9002" }]);
    const { calls, unsend } = harness("true");
    // Cada DELETE tarda: la otra pulsación tiene tiempo de leer y de intentar el mismo fan.
    const slow: UnsendWriter = async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return unsend(request);
    };
    const [a, b] = await Promise.all([
      unsendMassDraft(sql, { draftId: "m1", by, unsend: slow }),
      unsendMassDraft(sql, { draftId: "m1", by: { id: "u2", name: "Beto" }, unsend: slow }),
    ]);
    assert.deepEqual(calls.map((call) => call.path).sort(), ["/api2/v2/messages/9001", "/api2/v2/messages/9002"]);
    assert.equal(a.anulados + b.anulados, 2);
    assert.equal(a.fallidos + b.fallidos, 0);
    assert.ok(a.enCurso + b.enCurso >= 1);
    assert.equal((await listMassReportRows(sql, null))[0]!.anulados, 2);
  } finally {
    await pg.close();
  }
});

test("un fan reservado por otra pulsación se salta y se avisa; la reserva caduca", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }]);
    const { calls, unsend } = harness("true");
    await sql.query("update of_mass_recipient set unsend_claimed_at = now() where draft_id = 'm1' and fan_key = '111'");
    const busy = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 0);
    assert.equal(busy.enCurso, 1);
    assert.equal(busy.fallidos, 0);
    assert.match(busy.reason ?? "", /Otra persona/);
    assert.equal((await unsentAt(sql, "111")).unsent_at, null);
    // Si el servidor se cayó a mitad, a los 2 minutos se puede volver a intentar.
    await sql.query("update of_mass_recipient set unsend_claimed_at = now() - interval '3 minutes' where draft_id = 'm1' and fan_key = '111'");
    const retry = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 1);
    assert.equal(retry.anulados, 1);
  } finally {
    await pg.close();
  }
});

const BASE_FILES = ["0011_campaign_drafts.sql", "0014_fan_segments.sql", "0038_vault_fan_filter.sql", "0071_masivos_inteligentes.sql", "0082_masivos_asistente.sql", "0083_masivos_informe.sql", "0084_masivos_reserva.sql"];

/** La 0085 tal como quedó en 937c6e3 (con unsend_tried_at y unsend_claimed_at), ya aplicada en alguna base. */
const OLD_0085 = `alter table of_mass_recipient add column if not exists unsent_at timestamptz;
alter table of_mass_recipient add column if not exists unsent_by_id text;
alter table of_mass_recipient add column if not exists unsent_by_name text;
alter table of_mass_recipient add column if not exists unsend_error text;
alter table of_mass_recipient add column if not exists unsend_tried_at timestamptz;
alter table of_mass_recipient add column if not exists unsend_claimed_at timestamptz;`;

async function columns(pg: PGlite): Promise<string[]> {
  const rows = await pg.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_name = 'of_mass_recipient' and column_name like 'unsen%' order by column_name");
  return rows.rows.map((row) => row.column_name);
}

const ALL_UNSEND_COLS = ["unsend_claimed_at", "unsend_error", "unsend_tried_at", "unsent_at", "unsent_by_id", "unsent_by_name"];

test("migración: base con la 0085 vieja (con las dos columnas) recibe la 0087 sin error y anula", async () => {
  const pg = new PGlite();
  try {
    for (const file of BASE_FILES) await pg.exec(await readFile(path.join(dir, file), "utf8"));
    await pg.exec(OLD_0085);
    await pg.exec(await readFile(path.join(dir, "0087_masivos_anular_reserva.sql"), "utf8"));
    await pg.exec(await readFile(path.join(dir, "0087_masivos_anular_reserva.sql"), "utf8"));
    assert.deepEqual(await columns(pg), ALL_UNSEND_COLS);
    const sql: ReadSql = { query: async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows };
    await seed(sql, [{ fanKey: "111", messageId: "9001" }]);
    const { calls, unsend } = harness("true");
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 1);
    assert.equal(result.anulados, 1);
  } finally {
    await pg.close();
  }
});

test("migración: la 0085 nueva ya no trae las columnas de reserva; sin la 0087 no llama a OnlyFans", async () => {
  const pg = new PGlite();
  try {
    for (const file of [...BASE_FILES, "0085_masivos_anular.sql"]) await pg.exec(await readFile(path.join(dir, file), "utf8"));
    assert.deepEqual(await columns(pg), ["unsend_error", "unsent_at", "unsent_by_id", "unsent_by_name"]);
    const sql: ReadSql = { query: async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows };
    await seed(sql, [{ fanKey: "111", messageId: "9001" }]);
    const { calls, unsend } = harness("true");
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend });
    assert.equal(calls.length, 0);
    assert.match(result.reason ?? "", /0087/);
    await pg.exec(await readFile(path.join(dir, "0087_masivos_anular_reserva.sql"), "utf8"));
    assert.deepEqual(await columns(pg), ALL_UNSEND_COLS);
  } finally {
    await pg.close();
  }
});

const JOSE = "11111111-2222-4333-8444-555555555555";
const OTRA = "99999999-2222-4333-8444-555555555555";
const OPEN_ENV = { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: JOSE, FANLINK_MASS_DRY_RUN: "false" };

test("compuerta: abierta solo con masivo encendido, cuenta de prueba y FANLINK_MASS_DRY_RUN=false exacto", () => {
  assert.deepEqual(massUnsendGate(JOSE, OPEN_ENV), { open: true });
  assert.equal(massUnsendGate(JOSE, { FANLINK_ENABLE_SEND: "true" }).open, false);
  assert.equal(massUnsendGate(OTRA, OPEN_ENV).open, false);
  assert.equal(massUnsendGate(JOSE, { ...OPEN_ENV, FANLINK_ENABLE_MASS_SEND: undefined }).open, false);
  assert.equal(massUnsendGate(JOSE, { ...OPEN_ENV, FANLINK_ENABLE_SEND: undefined }).open, false);
  for (const dry of [undefined, "", "true", "TRUE", "False", "0", "no"]) {
    assert.deepEqual(massUnsendGate(JOSE, { ...OPEN_ENV, FANLINK_MASS_DRY_RUN: dry }), { open: false, reason: UNSEND_DRY_RUN_REASON });
  }
});

for (const [name, accountId, env] of [
  ["otra cuenta (fuera de FANLINK_MASS_TEST_ACCOUNTS)", OTRA, OPEN_ENV],
  ["masivo apagado (FANLINK_ENABLE_MASS_SEND)", JOSE, { ...OPEN_ENV, FANLINK_ENABLE_MASS_SEND: "false" }],
  ["solo FANLINK_ENABLE_SEND=true", JOSE, { FANLINK_ENABLE_SEND: "true" }],
  ["FANLINK_MASS_DRY_RUN=true", JOSE, { ...OPEN_ENV, FANLINK_MASS_DRY_RUN: "true" }],
  ["FANLINK_MASS_DRY_RUN vacío", JOSE, { ...OPEN_ENV, FANLINK_MASS_DRY_RUN: "" }],
  ["FANLINK_MASS_DRY_RUN=False", JOSE, { ...OPEN_ENV, FANLINK_MASS_DRY_RUN: "False" }],
  ["FANLINK_MASS_DRY_RUN sin definir", JOSE, { ...OPEN_ENV, FANLINK_MASS_DRY_RUN: undefined }],
] as const) {
  test(`compuerta cerrada (${name}): ningún DELETE`, async () => {
    const { pg, sql } = await db();
    try {
      await seed(sql, [{ fanKey: "111", messageId: "9001" }, { fanKey: "222", messageId: "9002" }]);
      const { calls, unsend } = harness("true");
      const guarded = gatedUnsendWriter(accountId, env, unsend);
      assert.equal(guarded.unsend, null);
      const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend: guarded.unsend, closedReason: guarded.closedReason });
      assert.equal(calls.length, 0);
      assert.equal(result.anulados, 0);
      assert.equal((await unsentAt(sql, "111")).unsent_at, null);
    } finally {
      await pg.close();
    }
  });
}

test("con la compuerta cerrada, el clic para la cola del CRM y no llama a OnlyFans", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }], ["222"]);
    const { calls, unsend } = harness("true");
    const guarded = gatedUnsendWriter(JOSE, { ...OPEN_ENV, FANLINK_MASS_DRY_RUN: "true" }, unsend);
    assert.equal(guarded.unsend, null);
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend: guarded.unsend, closedReason: guarded.closedReason });
    assert.equal(calls.length, 0);
    assert.equal(result.anulados, 0);
    assert.equal(result.colaParada, true);
    assert.equal((await unsentAt(sql, "111")).unsent_at, null);
    assert.equal((await readDraftMeta(sql, "m1"))?.runState, "cancelado");
    const states = Object.fromEntries((await loadRecipients(sql, "m1")).map((row) => [row.fanKey, row.state]));
    assert.deepEqual(states, { "111": "enviado", "222": "omitido" });
  } finally {
    await pg.close();
  }
});

test("compuerta abierta con la cuenta de prueba: sale el DELETE; si se cierra a mitad, no sale ninguno más", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }, { fanKey: "222", messageId: "9002" }]);
    const env: Record<string, string | undefined> = { ...OPEN_ENV };
    const { calls, unsend } = harness("true");
    const guarded = gatedUnsendWriter(JOSE, env, async (request) => {
      const out = await unsend(request);
      env.FANLINK_MASS_DRY_RUN = "true";
      return out;
    });
    assert.ok(guarded.unsend);
    const result = await unsendMassDraft(sql, { draftId: "m1", by, unsend: guarded.unsend });
    assert.equal(calls.filter((call) => call.method === "DELETE").length, 1);
    assert.equal(result.anulados, 1);
  } finally {
    await pg.close();
  }
});

test("dos 404 seguidos en el masivo dan error las dos veces y no se marca", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }]);
    const first = harness("true", () => ({ status: 404, payload: { error: { message: "Not Found" } } }));
    const failed = await unsendMassDraft(sql, { draftId: "m1", by, unsend: first.unsend });
    assert.equal(failed.anulados, 0);
    assert.equal(failed.fallidos, 1);
    const row = await unsentAt(sql, "111");
    assert.equal(row.unsent_at, null);
    assert.equal(row.unsend_error, UNSEND_NOT_FOUND_REASON);

    const again = harness("true", () => ({ status: 404, payload: { error: { message: "Not Found" } } }));
    const still = await unsendMassDraft(sql, { draftId: "m1", by, unsend: again.unsend });
    assert.equal(still.anulados, 0);
    assert.equal(still.fallidos, 1);
    const later = await unsentAt(sql, "111");
    assert.equal(later.unsent_at, null);
    assert.equal(later.unsend_error, UNSEND_NOT_FOUND_REASON);
  } finally {
    await pg.close();
  }
});

test("tras un tope registrado, un 404 en el masivo sí cuenta como anulado", async () => {
  const { pg, sql } = await db();
  try {
    await seed(sql, [{ fanKey: "111", messageId: "9001" }]);
    await sql.query(
      "update of_mass_recipient set unsend_error = $1, unsend_tried_at = now(), unsend_claimed_at = null where draft_id = 'm1' and fan_key = '111'",
      [MESSAGE_ACTION_TIMEOUT_REASON],
    );
    const retry = harness("true", () => ({ status: 404, payload: { error: { message: "Not Found" } } }));
    const ok = await unsendMassDraft(sql, { draftId: "m1", by, unsend: retry.unsend });
    assert.equal(ok.anulados, 1);
    assert.equal(ok.fallidos, 0);
    assert.ok((await unsentAt(sql, "111")).unsent_at);
    assert.equal((await unsentAt(sql, "111")).unsend_error, null);
  } finally {
    await pg.close();
  }
});
