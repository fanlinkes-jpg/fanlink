/**
 * Carreras del envío masivo: doble lanzamiento, reinicio a mitad, tope por cuenta, confirmación y cancelación.
 * PGlite siempre; Postgres real si hay FANLINK_TEST_DATABASE_URL (CI). Ningún test abre red.
 * DATOS DE PRUEBA: cuenta, fans y textos inventados.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import type { ReadSql } from "../sync/store.ts";
import { emptyWizard, type MassWizard } from "../../../src/lib/mass/wizard.ts";
import type { DeliverContext, DeliverResult, RunnerRecipient } from "../../../src/lib/mass/runner.ts";
import { LAUNCH_BUSY, massDryRunForced, runMassLaunch, shortWho, type BindDeliver, type LaunchEnv } from "./mass-launch.ts";
import {
  acquireLaunchLock,
  cancelMassDraft,
  checkLaunchConfirm,
  claimRecipient,
  countMassTestUse,
  loadRecipients,
  openLaunchConfirm,
  recordRecipient,
  recoverStuckRecipients,
  resolveCheckRecipient,
  saveWizardDraft,
  takeLaunchConfirm,
  touchLaunchLock,
} from "./mass-wizard-store.ts";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");
const MIGRATIONS = ["0003_of_sessions.sql", "0011_campaign_drafts.sql", "0014_fan_segments.sql", "0038_vault_fan_filter.sql", "0071_masivos_inteligentes.sql", "0082_masivos_asistente.sql", "0083_masivos_informe.sql", "0084_masivos_reserva.sql"];
/** Cuenta de prueba inventada (UUID). */
const CUENTA = "11111111-2222-4333-8444-555555555555";
const OPEN: LaunchEnv = { FANLINK_ENABLE_SEND: "true", FANLINK_ENABLE_MASS_SEND: "true", FANLINK_MASS_TEST_ACCOUNTS: CUENTA, FANLINK_MASS_TEST_MAX_FANS: "3", FANLINK_MASS_DRY_RUN: "false" };

/** PGlite con un `isolate` que serializa transacciones, como hace el pool de Postgres con una conexión por transacción. */
async function db(): Promise<{ pg: PGlite; sql: ReadSql }> {
  const lite = new PGlite();
  for (const file of MIGRATIONS) await lite.exec(await readFile(path.join(dir, file), "utf8"));
  await lite.exec(`insert into of_session_account (id, creator_id, label, status) values ('${CUENTA}', '${CUENTA}', 'Prueba', 'active')`);
  const raw: ReadSql = { query: async <T>(text: string, params?: unknown[]) => (await lite.query<T>(text, params)).rows };
  let tail: Promise<unknown> = Promise.resolve();
  let inTx = false;
  const queue: Array<() => void> = [];
  const sql: ReadSql = {
    query: async <T>(text: string, params?: unknown[]) => {
      // Fuera de una transacción, espera a que acabe la que esté abierta.
      while (inTx) await new Promise<void>((resolve) => queue.push(resolve));
      return raw.query<T>(text, params);
    },
    isolate: <T>(fn: (tx: ReadSql) => Promise<T>) => {
      const run = tail.then(async () => {
        inTx = true;
        try {
          return await fn(raw);
        } finally {
          inTx = false;
          queue.splice(0).forEach((resolve) => resolve());
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
  return { pg: lite, sql };
}

function textWizard(): MassWizard {
  const w = emptyWizard("general");
  return { ...w, name: "Prueba", messages: [{ ...w.messages[0]!, body: "Hola {name}" }], audience: { ...w.audience, all: false, include: ["whale"] } };
}

async function seed(sql: ReadSql, id: string, fans: string[], wizard = textWizard()): Promise<void> {
  await saveWizardDraft(sql, {
    id, creatorId: CUENTA, wizard,
    recipients: fans.map((fanKey) => ({ fanKey, priceCents: null })),
    createdBy: { id: "dueña", name: "Dueña" }, scheduledAt: null,
  });
}

/** Transporte de prueba: cuenta los POST, respeta beforeSend y responde 200 con id. */
function fakeBind(posts: string[], opts: { onDeliver?: (fanKey: string) => Promise<void> } = {}): { bind: BindDeliver; calls: () => number } {
  let calls = 0;
  const bind: BindDeliver = async () => {
    calls += 1;
    return {
      ok: true,
      deliver: async (recipient: RunnerRecipient, ctx: DeliverContext): Promise<DeliverResult> => {
        await opts.onDeliver?.(recipient.fanKey);
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (await ctx.beforeSend()) return { ok: false, error: "Parado antes de enviar", outcome: "no-salio", stop: "parado" };
        posts.push(recipient.fanKey);
        return { ok: true, messageId: String(posts.length) };
      },
    };
  };
  return { bind, calls: () => calls };
}

const names = async () => new Map([["f1", { name: "Ana", nickname: null }]]);

test("doble lanzamiento a la vez (dos pestañas): cada fan recibe un solo mensaje", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d1", ["f1", "f2", "f3"]);
    const posts: string[] = [];
    const { bind } = fakeBind(posts);
    const launch = () => runMassLaunch(sql, { draftId: "d1", actorId: "dueña", env: OPEN, mode: "real", bind, names });
    const [a, b] = await Promise.all([launch(), launch()]);
    assert.deepEqual([...posts].sort(), ["f1", "f2", "f3"]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, ["bloqueado", "terminado"]);
    const blocked = a.status === "bloqueado" ? a : b;
    assert.equal(blocked.status === "bloqueado" && blocked.reason, LAUNCH_BUSY);
    assert.deepEqual((await loadRecipients(sql, "d1")).map((row) => row.state), ["enviado", "enviado", "enviado"]);
    // Relanzar después no reenvía a nadie.
    const again = await launch();
    assert.equal(again.status, "bloqueado"); // ya no queda nadie: «No queda nadie por enviar.»
    assert.equal(posts.length, 3);
  } finally {
    await lite.close();
  }
});

test("reinicio a mitad: el fan que quedó en «enviando» pasa a «comprobar» y no se reenvía", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d2", ["f1", "f2"]);
    // Primer lanzamiento: reserva f1, OnlyFans responde 200 y el proceso se cae antes de guardarlo.
    assert.equal(await acquireLaunchLock(sql, "d2", "proceso-muerto"), true);
    assert.equal(await claimRecipient(sql, { draftId: "d2", creatorId: CUENTA, fanKey: "f1", lockId: "proceso-muerto", maxFans: 3 }), "ok");
    // Mientras el candado esté vivo, otro lanzamiento no entra.
    const posts: string[] = [];
    const { bind } = fakeBind(posts);
    const busy = await runMassLaunch(sql, { draftId: "d2", actorId: "dueña", env: OPEN, mode: "real", bind, names });
    assert.equal(busy.status === "bloqueado" && busy.reason, LAUNCH_BUSY);
    // El candado caduca (sin latido 10 min) y la reserva de f1 también está vieja.
    await sql.query("update of_campaign_draft set launch_lock_at = now() - interval '11 minutes' where id = 'd2'");
    await sql.query("update of_mass_recipient set claimed_at = now() - interval '3 minutes' where draft_id = 'd2' and fan_key = 'f1'");
    const relaunch = await runMassLaunch(sql, { draftId: "d2", actorId: "dueña", env: OPEN, mode: "real", bind, names });
    assert.deepEqual(posts, ["f2"]);
    assert.equal(relaunch.status, "terminado");
    assert.equal(relaunch.status === "terminado" && relaunch.check, 1);
    const rows = await loadRecipients(sql, "d2");
    assert.equal(rows.find((row) => row.fanKey === "f1")?.state, "comprobar");
    assert.equal(rows.find((row) => row.fanKey === "f2")?.state, "enviado");
    // Y nunca se reenvía solo: otro lanzamiento no toca a f1.
    await runMassLaunch(sql, { draftId: "d2", actorId: "dueña", env: OPEN, mode: "real", bind, names });
    assert.deepEqual(posts, ["f2"]);
  } finally {
    await lite.close();
  }
});

test("lanzamiento con la barrera abierta: envía, guarda el id y deja una línea de log sin textos", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d3", ["f1", "f2"]);
    const posts: string[] = [];
    const lines: string[] = [];
    const { bind, calls } = fakeBind(posts);
    const result = await runMassLaunch(sql, { draftId: "d3", actorId: "dueña-1", env: OPEN, mode: "real", bind, names, log: (line) => lines.push(line) });
    assert.equal(result.status, "terminado");
    assert.equal(result.status === "terminado" && result.sent, 2);
    assert.equal(calls(), 1);
    assert.deepEqual(posts, ["f1", "f2"]);
    const ids = await sql.query<{ message_id: string | null }>("select message_id from of_mass_recipient where draft_id = 'd3' order by fan_key");
    assert.deepEqual(ids.map((row) => row.message_id), ["1", "2"]);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, new RegExp(`^\\[fanlink:masivo\\] lanzamiento borrador=d3 cuenta=11111111 fans=2 modo=real resultado=terminado enviados=2 comprobar=0 fallidos=0 quien=${shortWho("dueña-1")}$`));
    assert.equal(lines[0]!.includes("dueña-1"), false);
    assert.equal(lines[0]!.includes("Hola"), false);
  } finally {
    await lite.close();
  }
});

test("barrera cerrada: no se carga el transporte ni cambia nada", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d4", ["f1"]);
    const posts: string[] = [];
    const { bind, calls } = fakeBind(posts);
    const result = await runMassLaunch(sql, { draftId: "d4", actorId: "dueña", env: { ...OPEN, FANLINK_ENABLE_MASS_SEND: "TRUE" }, mode: "real", bind, names });
    assert.equal(result.status, "bloqueado");
    assert.equal(calls(), 0);
    assert.deepEqual((await loadRecipients(sql, "d4")).map((row) => row.state), ["pendiente"]);
  } finally {
    await lite.close();
  }
});

test("un enviando atascado pasa a comprobar aunque la barrera esté cerrada, el masivo esté bloqueado o solo se pruebe", async () => {
  const { pg: lite, sql } = await db();
  try {
    const posts: string[] = [];
    const { bind, calls } = fakeBind(posts);
    async function stall(id: string, fanKey: string) {
      await seed(sql, id, [fanKey]);
      assert.equal(await acquireLaunchLock(sql, id, `muerto-${id}`), true);
      assert.equal(await claimRecipient(sql, { draftId: id, creatorId: CUENTA, fanKey, lockId: `muerto-${id}`, maxFans: null }), "ok");
      await sql.query("update of_campaign_draft set launch_lock = null, launch_lock_at = null where id = $1", [id]);
      await sql.query("update of_mass_recipient set claimed_at = now() - interval '3 minutes' where draft_id = $1 and fan_key = $2", [id, fanKey]);
    }

    // Caída en el último fan y, al relanzar, la barrera está cerrada: antes se salía sin recuperar.
    await stall("s1", "f1");
    const closed = await runMassLaunch(sql, { draftId: "s1", actorId: "dueña", env: { ...OPEN, FANLINK_ENABLE_MASS_SEND: "false" }, mode: "real", bind, names });
    assert.equal(closed.status, "bloqueado");
    assert.equal(calls(), 0);
    assert.equal((await loadRecipients(sql, "s1"))[0]?.state, "comprobar");

    // Relanzar con el masivo bloqueado (hay tope y este fan ya cuenta como enviando/comprobar).
    await stall("s2", "f2");
    const blocked = await runMassLaunch(sql, { draftId: "s2", actorId: "dueña", env: { ...OPEN, FANLINK_MASS_TEST_MAX_FANS: "1" }, mode: "real", bind, names });
    assert.equal(blocked.status, "bloqueado");
    assert.equal((await loadRecipients(sql, "s2"))[0]?.state, "comprobar");

    // Solo «Probar sin enviar»: también recupera, sin mandar nada.
    await stall("s3", "f3");
    const dry = await runMassLaunch(sql, { draftId: "s3", actorId: "dueña", env: OPEN, mode: "prueba", bind, names });
    assert.equal(dry.status, "simulado");
    assert.equal((await loadRecipients(sql, "s3"))[0]?.state, "comprobar");
    assert.deepEqual(posts, []);
  } finally {
    await lite.close();
  }
});

test("lanzamiento vivo en cola: «Probar sin enviar» no pasa el fan a comprobar; el POST posterior guarda el id (medido)", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "vivo", ["f1"]);
    assert.equal(await acquireLaunchLock(sql, "vivo", "hijo"), true);
    assert.equal(await claimRecipient(sql, { draftId: "vivo", creatorId: CUENTA, fanKey: "f1", lockId: "hijo", maxFans: null }), "ok");
    // El hijo lleva más de 2 min en la cola: claimed_at está viejo, pero el candado sigue vivo.
    await sql.query("update of_mass_recipient set claimed_at = now() - interval '3 minutes' where draft_id = 'vivo' and fan_key = 'f1'");
    await sql.query("update of_campaign_draft set launch_lock_at = now() where id = 'vivo'");

    const posts: string[] = [];
    const { bind, calls } = fakeBind(posts);
    const dry = await runMassLaunch(sql, { draftId: "vivo", actorId: "dueña", env: OPEN, mode: "prueba", bind, names });
    assert.equal(dry.status, "simulado");
    assert.equal(calls(), 0);
    assert.deepEqual(posts, []);
    const during = (await loadRecipients(sql, "vivo"))[0];
    assert.equal(during?.state, "enviando");
    const mid = await sql.query<{ message_id: string | null; claimed_at: Date | string | null }>(
      "select message_id, claimed_at from of_mass_recipient where draft_id = 'vivo' and fan_key = 'f1'",
    );
    assert.equal(mid[0]?.message_id, null);

    // El latido renueva claimed_at: ya no está viejo (medido).
    const before = mid[0]?.claimed_at;
    assert.equal(await touchLaunchLock(sql, "vivo", "hijo"), true);
    const afterTouch = await sql.query<{ claimed_at: Date | string }>(
      "select claimed_at from of_mass_recipient where draft_id = 'vivo' and fan_key = 'f1'",
    );
    const beforeMs = Date.parse(String(before));
    const afterMs = Date.parse(String(afterTouch[0]?.claimed_at));
    assert.ok(afterMs > beforeMs, `claimed_at no se renovó: antes=${before} después=${afterTouch[0]?.claimed_at}`);

    // El hijo termina el POST y cierra la reserva con id. Si se hubiera pasado a comprobar, esto no escribiría.
    assert.equal(await recordRecipient(sql, "vivo", "f1", "enviado", null, "of-99"), true);
    const done = await sql.query<{ state: string; message_id: string | null }>(
      "select state, message_id from of_mass_recipient where draft_id = 'vivo' and fan_key = 'f1'",
    );
    assert.equal(done[0]?.state, "enviado");
    assert.equal(done[0]?.message_id, "of-99");
  } finally {
    await lite.close();
  }
});

test("prueba sin enviar (dry-run): 0 envíos, no cambia ningún fan y dice a quién iría", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d5", ["f1", "f2"]);
    const posts: string[] = [];
    const { bind, calls } = fakeBind(posts);
    const dry = await runMassLaunch(sql, { draftId: "d5", actorId: "dueña", env: OPEN, mode: "prueba", bind, names });
    assert.equal(dry.status, "simulado");
    if (dry.status !== "simulado") return;
    assert.equal(dry.fans, 2);
    assert.deepEqual(dry.who, ["Ana", "f2"]);
    assert.equal(dry.text, "Hola Ana");
    assert.equal(dry.blocked, null);
    // Todo lo que no sea exactamente "false" va en seco, aunque pidan el real: TRUE, 1, yes o sin definir.
    for (const raw of ["true", "TRUE", "1", "yes", "", undefined]) {
      const forced = await runMassLaunch(sql, { draftId: "d5", actorId: "dueña", env: { ...OPEN, FANLINK_MASS_DRY_RUN: raw }, mode: "real", bind, names });
      assert.equal(forced.status, "simulado", String(raw));
    }
    assert.equal(calls(), 0);
    assert.deepEqual(posts, []);
    assert.deepEqual((await loadRecipients(sql, "d5")).map((row) => row.state), ["pendiente", "pendiente"]);
  } finally {
    await lite.close();
  }
});

test("el tope de la prueba es por cuenta: tres masivos no pasan de 3 fans en total", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "a", ["f1", "f2"]);
    await seed(sql, "b", ["f3", "f4"]);
    await seed(sql, "c", ["f5"]);
    const posts: string[] = [];
    const { bind } = fakeBind(posts);
    const run = (id: string) => runMassLaunch(sql, { draftId: id, actorId: "dueña", env: OPEN, mode: "real", bind, names });
    assert.equal((await run("a")).status, "terminado");
    const b = await run("b");
    assert.equal(b.status, "bloqueado");
    assert.match(b.status === "bloqueado" ? b.reason : "", /ya van 2/);
    assert.equal((await run("c")).status, "terminado");
    assert.equal(posts.length, 3);
    const d = await run("b");
    assert.equal(d.status, "bloqueado");
    // Y dos masivos lanzados a la vez tampoco se saltan el tope (se cuenta al reservar cada fan).
    await sql.query("delete from of_mass_recipient");
    await seed(sql, "x", ["g1", "g2"]);
    await seed(sql, "y", ["g3", "g4"]);
    const racePosts: string[] = [];
    const race = fakeBind(racePosts);
    await Promise.all(["x", "y"].map((id) => runMassLaunch(sql, { draftId: id, actorId: "dueña", env: OPEN, mode: "real", bind: race.bind, names })));
    assert.ok(racePosts.length <= 3, `salieron ${racePosts.length}`);
  } finally {
    await lite.close();
  }
});

test("cancelar mientras espera su turno: no sale nada más y los que faltan quedan omitidos", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d6", ["f1", "f2", "f3"]);
    const posts: string[] = [];
    const { bind } = fakeBind(posts, {
      onDeliver: async (fanKey) => {
        if (fanKey === "f2") await cancelMassDraft(sql, "d6", { id: "dueña", name: "Dueña" });
      },
    });
    const result = await runMassLaunch(sql, { draftId: "d6", actorId: "dueña", env: OPEN, mode: "real", bind, names });
    assert.equal(result.status, "cancelado");
    assert.deepEqual(posts, ["f1"]);
    assert.deepEqual((await loadRecipients(sql, "d6")).map((row) => `${row.fanKey}:${row.state}`), ["f1:enviado", "f2:omitido", "f3:omitido"]);
  } finally {
    await lite.close();
  }
});

test("confirmación en dos pasos: un solo uso, la misma persona y 2 minutos", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d7", ["f1"]);
    await openLaunchConfirm(sql, "d7", "dueña", "hash-1");
    assert.equal(await takeLaunchConfirm(sql, "d7", "otra", "hash-1"), false);
    assert.equal(await takeLaunchConfirm(sql, "d7", "dueña", "hash-x"), false);
    assert.equal(await takeLaunchConfirm(sql, "d7", "dueña", "hash-1"), true);
    assert.equal(await takeLaunchConfirm(sql, "d7", "dueña", "hash-1"), false);
    await openLaunchConfirm(sql, "d7", "dueña", "hash-2");
    await sql.query("update of_campaign_draft set launch_confirm_until = now() - interval '1 second' where id = 'd7'");
    assert.equal(await takeLaunchConfirm(sql, "d7", "dueña", "hash-2"), false);
  } finally {
    await lite.close();
  }
});

test("«Probar sin enviar» no gasta el código; un envío reciente no pasa a «comprobar» al caducar el candado", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d8", ["f1", "f2"]);
    await openLaunchConfirm(sql, "d8", "dueña", "hash-p");
    assert.equal(await checkLaunchConfirm(sql, "d8", "dueña", "hash-p"), true);
    assert.equal(await checkLaunchConfirm(sql, "d8", "dueña", "hash-p"), true); // no se gasta
    assert.equal(await takeLaunchConfirm(sql, "d8", "dueña", "hash-p"), true);

    assert.equal(await acquireLaunchLock(sql, "d8", "vivo"), true);
    assert.equal(await claimRecipient(sql, { draftId: "d8", creatorId: CUENTA, fanKey: "f1", lockId: "vivo", maxFans: 3 }), "ok");
    await sql.query("update of_campaign_draft set launch_lock_at = now() - interval '11 minutes' where id = 'd8'");
    // claimed_at es de ahora: no se marca «comprobar» (el proceso puede seguir vivo en una cola larga).
    assert.equal(await recoverStuckRecipients(sql, "d8"), 0);
    assert.equal((await loadRecipients(sql, "d8")).find((row) => row.fanKey === "f1")?.state, "enviando");
    await sql.query("update of_mass_recipient set claimed_at = now() - interval '3 minutes' where draft_id = 'd8' and fan_key = 'f1'");
    assert.equal(await recoverStuckRecipients(sql, "d8"), 1);
    assert.equal((await loadRecipients(sql, "d8")).find((row) => row.fanKey === "f1")?.state, "comprobar");
  } finally {
    await lite.close();
  }
});

test("Salió y No salió cierran «comprobar»; No salió libera el tope", async () => {
  const { pg: lite, sql } = await db();
  try {
    await seed(sql, "d9", ["f1", "f2"]);
    await sql.query("update of_mass_recipient set state = 'comprobar', claimed_at = now() where draft_id = 'd9'");
    assert.equal(await countMassTestUse(sql, CUENTA), 2);
    assert.equal((await resolveCheckRecipient(sql, { draftId: "d9", fanKey: "f1", action: "salio" })).ok, true);
    assert.equal((await resolveCheckRecipient(sql, { draftId: "d9", fanKey: "f2", action: "no-salio" })).ok, true);
    const rows = await loadRecipients(sql, "d9");
    assert.equal(rows.find((row) => row.fanKey === "f1")?.state, "enviado");
    assert.equal(rows.find((row) => row.fanKey === "f2")?.state, "fallido");
    assert.equal(await countMassTestUse(sql, CUENTA), 1);
    assert.equal((await resolveCheckRecipient(sql, { draftId: "d9", fanKey: "f2", action: "no-salio" })).ok, false);
  } finally {
    await lite.close();
  }
});

test("FANLINK_MASS_DRY_RUN: solo exactamente false deja enviar de verdad", () => {
  assert.equal(massDryRunForced({ FANLINK_MASS_DRY_RUN: "false" }), false);
  for (const raw of ["true", "TRUE", "1", "yes", "on", "", " ", undefined]) {
    assert.equal(massDryRunForced({ FANLINK_MASS_DRY_RUN: raw }), true, String(raw));
  }
  assert.equal(massDryRunForced({}), true);
});

test("Postgres real: dos conexiones no reservan dos veces el mismo fan ni cogen dos veces el candado", async (t) => {
  const databaseUrl = process.env.FANLINK_TEST_DATABASE_URL;
  if (!databaseUrl) {
    t.skip("sin FANLINK_TEST_DATABASE_URL");
    return;
  }
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const key = `race-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const creatorId = `cuenta-${key}`;
  const sqlOf = (): ReadSql => ({
    query: async <T>(text: string, params?: unknown[]) => (await pool.query(text, params)).rows as T[],
    isolate: async <T>(fn: (tx: ReadSql) => Promise<T>) => {
      const client = await pool.connect();
      try {
        return await fn({ query: async <R>(text: string, params?: unknown[]) => (await client.query(text, params)).rows as R[] });
      } finally {
        client.release();
      }
    },
  });
  const left = sqlOf();
  const right = sqlOf();
  try {
    for (let round = 0; round < 50; round += 1) {
      const id = `${key}-${round}`;
      await saveWizardDraft(left, {
        id, creatorId, wizard: textWizard(), recipients: [{ fanKey: "f1", priceCents: null }],
        createdBy: { id: "dueña", name: null }, scheduledAt: null,
      });
      const locks = await Promise.all([acquireLaunchLock(left, id, "L"), acquireLaunchLock(right, id, "R")]);
      assert.equal(locks.filter(Boolean).length, 1, `candado vuelta ${round}`);
      const owner = locks[0] ? "L" : "R";
      const claims = await Promise.all([
        claimRecipient(left, { draftId: id, creatorId, fanKey: "f1", lockId: owner, maxFans: null }),
        claimRecipient(right, { draftId: id, creatorId, fanKey: "f1", lockId: owner, maxFans: null }),
      ]);
      assert.equal(claims.filter((item) => item === "ok").length, 1, `reserva vuelta ${round}`);
    }
  } finally {
    await pool.query("delete from of_campaign_draft where creator_id = $1", [creatorId]).catch(() => undefined);
    await pool.end();
  }
});
