import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { chromium } from "playwright";
import { claimSend, sendClaimKey } from "../send/claim.ts";
import { composeChat } from "../send/compose.ts";
import { sendChatMessageView, type SendChatHooks } from "../send/chat-message.ts";
import { DUPLICATE_IN_FLIGHT_REASON } from "../../../src/lib/chat-send-result.ts";
import { deliverPpvPost } from "../send/ppv-api.ts";
import { deliverTextReplyPost } from "../send/online-broadcast.ts";
import { attachmentsConfirmed, planVaultPieces, vaultPieceReady } from "../send/vault-piece.ts";
import type { ReadSql } from "../sync/store.ts";
import { startFixture } from "./fixture-site.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const VAULT_FILES = ["0037_vault_mirror.sql", "0038_vault_fan_filter.sql", "0039_outbound_media.sql", "0040_vault_full_tags.sql", "0041_send_claim.sql", "0042_vault_paid_with.sql"];
const SEND_FILES = ["0007_of_reads.sql", "0008_sync_schedule.sql", "0009_of_chats.sql", "0013_chat_price.sql", "0019_chat_author.sql", "0063_staff_employees.sql", "0065_staff_roles.sql", "0064_outbound_author_name.sql", "0024_outbound_schedule.sql", "0025_outbound_send.sql", ...VAULT_FILES];

const account = { id: "acc-9", creatorId: "9ikis52", identityHandle: "bigpoppa1111", identityUserId: "42", identityState: "ok", label: "Prueba" };
const access = { userId: "chatter-a", role: "member" as const, perms: ["mensajes"], creatorIds: ["9ikis52"] };
const env = { FANLINK_SEND_PER_MINUTE: "30", FANLINK_ENABLE_SEND: "true", FANLINK_SEND_ALLOW_ACCOUNTS: "9ikis52,@bigpoppa1111" };

test("se adjunta por id aunque el título falte o se repita, y el título solo no basta", () => {
  const mirror = [
    { id: "a", title: "playa", folder: "Playa", listName: "Playa", listId: "p" },
    { id: "b", title: "playa", folder: "Ciudad", listName: "Ciudad", listId: "c" },
    { id: "c", title: "Sin datos", folder: "Playa", listName: "Playa", listId: "p" },
    { id: "d", title: "sola", folder: null, listName: null, listId: null },
  ];
  const blanks = Array.from({ length: 749 }, (_, index) => ({
    id: `m-${index}`,
    title: index === 0 ? null : "Sin datos",
    folder: "Playa",
    listName: "Playa",
    listId: "p",
  }));
  assert.equal(planVaultPieces(mirror, ["ausente"]).ok, false);
  assert.equal(planVaultPieces(mirror, ["c"]).ok, true);
  assert.equal(planVaultPieces(mirror, ["a", "b"]).ok, true);
  const pair = planVaultPieces(mirror, ["a", "b"]);
  assert.equal(pair.ok && pair.pieces[0]?.id, "a");
  assert.equal(pair.ok && pair.pieces[0]?.title, "playa");
  assert.equal(planVaultPieces(mirror, ["a"]).ok, true);
  const one = planVaultPieces(mirror, ["a"]);
  assert.equal(one.ok && one.pieces[0]?.folder, "Playa");
  assert.equal(planVaultPieces(mirror, ["d"]).ok, true);
  assert.equal(planVaultPieces(blanks, ["m-0", "m-12"]).ok, true);
  assert.equal(planVaultPieces([
    { id: "a", title: "igual", folder: "Playa", listName: null, listId: null },
    { id: "b", title: "igual", folder: "Playa", listName: null, listId: null },
  ], ["a"]).ok, true);
  assert.equal(vaultPieceReady({ id: "a", title: "playa", folder: "Playa" }, [{ id: null, title: "playa", folder: null }]), false);
  assert.equal(vaultPieceReady({ id: "a", title: "playa", folder: "Playa" }, [{ id: null, title: "playa", folder: "Playa" }]), true);
  assert.equal(vaultPieceReady({ id: "a", title: "playa", folder: "Playa" }, [{ id: "otro", title: "playa", folder: "Playa" }]), false);
  assert.equal(vaultPieceReady({ id: "a", title: "otra", folder: null }, [{ id: "a", title: "distinto", folder: "X" }]), true);
  assert.equal(vaultPieceReady({ id: "c", title: "", folder: null }, [{ id: "c", title: "Sin datos", folder: "Playa" }]), true);
  assert.equal(attachmentsConfirmed(1, 1), true);
  assert.equal(attachmentsConfirmed(0, 1), false);
  assert.equal(attachmentsConfirmed(2, 1), false);
});

test("vaultTitle de una pieza NO VENDER, sin ids, no envía y no abre el navegador", async () => {
  const db = new PGlite();
  try {
    await apply(db, VAULT_FILES);
    await db.exec(`insert into of_vault_list (creator_id, list_key, name) values ('9ikis52', 'nv', 'NO VENDER')`);
    await db.exec(`insert into of_vault_item (creator_id, item_key, title, folder, list_key, list_name) values ('9ikis52', 'v1', 'clip', 'NO VENDER', 'nv', 'NO VENDER')`);
    let opened = false;
    const attack = {
      creatorId: "9ikis52",
      fanKey: "7",
      threadKey: "7",
      body: "hola",
      priceCents: null,
      vaultTitle: "clip",
    };
    const result = await sendChatMessageView("chatter-a", attack, hooks(asSql(db), async () => {
      opened = true;
      return { messageId: "1", reason: null, attachedIds: ["v1"] };
    }));
    assert.equal(result.sent, false);
    assert.equal(result.reason, "NO VENDER");
    assert.equal(opened, false);
    assert.equal(await count(db, "of_vault_fan_send"), 0);
  } finally {
    await db.close();
  }
});

test("un id que no está no abre el navegador; un título vacío o repetido sí sale", async () => {
  const db = new PGlite();
  try {
    await apply(db, SEND_FILES);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')`);
    await db.exec(`insert into of_vault_item (creator_id, item_key, title, folder, list_name) values
      ('9ikis52', 'vacia', null, 'Playa', 'Playa'),
      ('9ikis52', 'a', 'Sin datos', 'Playa', 'Playa'),
      ('9ikis52', 'b', 'Sin datos', 'Ciudad', 'Ciudad'),
      ('9ikis52', 'c', 'igual', 'Playa', 'Playa'),
      ('9ikis52', 'd', 'igual', 'Playa', 'Playa')`);
    let opened = 0;
    const open = async () => {
      opened += 1;
      return { messageId: String(opened), reason: null, attachedIds: ["vacia"] };
    };
    const missing = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "falta", priceCents: null, vaultItemIds: ["no-esta"],
    }, hooks(asSql(db), open));
    assert.equal(missing.sent, false);
    assert.equal(missing.reason, "NO VENDER");
    assert.equal(opened, 0);
    const empty = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "vacia", priceCents: 500, vaultItemIds: ["vacia"], previewIds: ["vacia"],
    }, hooks(asSql(db), open));
    assert.equal(empty.sent, true);
    assert.equal(opened, 1);
    const shared = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "dos", priceCents: 500, vaultItemIds: ["a", "b"], previewIds: ["a"],
    }, hooks(asSql(db), async () => {
      opened += 1;
      return { messageId: "9", reason: null, attachedIds: ["a", "b"] };
    }));
    assert.equal(shared.sent, true);
    assert.equal(shared.reason, null);
    const sameFolder = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "carpeta", priceCents: null, vaultItemIds: ["c", "d"],
    }, hooks(asSql(db), async () => {
      opened += 1;
      return { messageId: "10", reason: null, attachedIds: ["c"] };
    }));
    assert.equal(sameFolder.sent, true);
    assert.equal(opened, 3);
  } finally {
    await db.close();
  }
});

test("el historial solo anota las piezas adjuntadas y dos envíos iguales no salen a la vez", async () => {
  const db = new PGlite();
  try {
    await apply(db, SEND_FILES);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')`);
    await db.exec(`insert into of_vault_item (creator_id, item_key, title, folder, list_name) values
      ('9ikis52', 'libre', 'playa', 'Playa', 'Playa'),
      ('9ikis52', 'otra', 'ciudad', 'Ciudad', 'Ciudad')`);
    const sql = asSql(db);
    let opened = 0;
    const sent = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "una", priceCents: null, vaultItemIds: ["libre", "otra"],
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: "1", reason: null, attachedIds: ["libre"] };
    }));
    assert.equal(sent.sent, true);
    assert.equal(opened, 1);
    const noted = await db.query<{ item_key: string }>("select item_key from of_vault_fan_send order by item_key");
    assert.deepEqual(noted.rows.map((row) => row.item_key), ["libre"]);
    const again = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "una", priceCents: null, vaultItemIds: ["libre", "otra"],
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: "2", reason: null, attachedIds: ["libre", "otra"] };
    }));
    assert.equal(again.sent, false);
    assert.equal(again.reason, DUPLICATE_IN_FLIGHT_REASON);
    assert.notEqual(again.reason, "Pendiente de confirmar");
    assert.equal(again.rejected, true);
    assert.equal(again.httpStatus, 409);
    assert.equal(opened, 1);
    assert.equal(await count(db, "of_chat_outbound"), 1);
    const failed = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "reintento", priceCents: null, vaultItemIds: ["otra"],
    }, hooks(sql, async () => ({ messageId: null, reason: "no está el botón Send" })));
    assert.equal(failed.sent, false);
    const retry = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "reintento", priceCents: null, vaultItemIds: ["otra"],
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: "3", reason: null, attachedIds: ["otra"] };
    }));
    assert.equal(retry.sent, true);
    assert.equal(opened, 2);
    const at = new Date("2026-11-07T10:00:00.000Z");
    const key = sendClaimKey({ authorId: "a", creatorId: "c", threadKey: "1", fanKey: null, body: "x", priceCents: null, vaultItemIds: [] });
    assert.equal(await claimSend(sql, key, "a", at), true);
    assert.equal(await claimSend(sql, key, "b", new Date(at.getTime() + 10_000)), false);
    assert.equal(await claimSend(sql, key, "c", new Date(at.getTime() + 31_000)), true);
  } finally {
    await db.close();
  }
});

test("un PPV que la API rechaza es un error, no «Pendiente de confirmar»; sin id sí queda pendiente; sin reglas de firma es error", async () => {
  const db = new PGlite();
  try {
    await apply(db, SEND_FILES);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')`);
    await db.exec(`insert into of_vault_item (creator_id, item_key, title, folder, list_name) values ('9ikis52', '501', 'playa', 'Playa', 'Playa')`);
    const sql = asSql(db);
    const input = (body: string) => ({
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body, priceCents: 4000, vaultItemIds: ["501"],
    });
    const status = async (body: string) => (await db.query<{ status: string; error_reason: string | null }>(
      "select status, error_reason from of_chat_outbound where body = $1", [body])).rows[0];
    let opened = 0;
    const withPpv = (postPpv: NonNullable<SendChatHooks["postPpv"]>): SendChatHooks => ({
      ...hooks(sql, async () => { opened += 1; return { messageId: null, reason: null }; }),
      postPpv,
    });

    const rejected = await sendChatMessageView("chatter-a", input("rechazado"),
      withPpv(async () => ({ messageId: null, reason: "No se envió", dryRun: false })));
    assert.equal(rejected.sent, false);
    assert.equal(rejected.reason, "No se envió");
    assert.deepEqual(await status("rechazado"), { status: "error", error_reason: "No se envió" });

    const limited = await sendChatMessageView("chatter-a", input("limite"),
      withPpv(async () => ({ messageId: null, reason: "OnlyFans respondió 429", dryRun: false })));
    assert.equal(limited.reason, "OnlyFans respondió 429");
    assert.equal((await status("limite"))?.status, "error");

    const noId = await sendChatMessageView("chatter-a", input("sin id"),
      withPpv(async () => ({ messageId: null, reason: "Pendiente de confirmar", dryRun: false })));
    assert.equal(noId.reason, "Pendiente de confirmar");
    assert.deepEqual(await status("sin id"), { status: "pending", error_reason: "Pendiente de confirmar" });

    // Las reglas de firma fallan antes del POST: no salió, es un error reintentable.
    const unsigned = await sendChatMessageView("chatter-a", input("sin reglas"),
      withPpv(async () => { throw new Error("No se pudieron leer las reglas de firma"); }));
    assert.equal(unsigned.sent, false);
    assert.notEqual(unsigned.reason, "Pendiente de confirmar");
    assert.equal((await status("sin reglas"))?.status, "error");
    const textUnsigned = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "texto sin reglas", priceCents: null,
    }, {
      ...hooks(sql, async () => { opened += 1; return { messageId: null, reason: null }; }),
      postSigned: async () => { throw new Error("No se pudieron leer las reglas de firma"); },
    });
    assert.equal(textUnsigned.sent, false);
    assert.notEqual(textUnsigned.reason, "Pendiente de confirmar");
    assert.equal((await status("texto sin reglas"))?.status, "error");

    const ok = await sendChatMessageView("chatter-a", input("bien"),
      withPpv(async () => ({ messageId: "9001", reason: null, dryRun: false })));
    assert.equal(ok.sent, true);
    assert.equal((await status("bien"))?.status, "sent");
    assert.equal(opened, 0);
  } finally {
    await db.close();
  }
});

test("POST cortado (socket hang up) por sendChatMessageView: PPV y texto quedan pendientes, sin abrir el navegador y sin segundo POST", async () => {
  const db = new PGlite();
  try {
    await apply(db, SEND_FILES);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')`);
    await db.exec(`insert into of_vault_item (creator_id, item_key, title, folder, list_name) values ('9ikis52', '501', 'playa', 'Playa', 'Playa')`);
    const sql = asSql(db);
    let opened = 0;
    let posts = 0;
    const cut = async () => { posts += 1; throw new Error("socket hang up"); };
    const base: SendChatHooks = { ...hooks(sql, async () => { opened += 1; return { messageId: null, reason: null }; }) };
    const status = async (body: string) => (await db.query<{ status: string; error_reason: string | null }>(
      "select status, error_reason from of_chat_outbound where body = $1", [body])).rows[0];

    const ppv = await sendChatMessageView("chatter-a",
      { creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "ppv cortado", priceCents: 4000, vaultItemIds: ["501"] },
      { ...base, postPpv: (p) => deliverPpvPost({ ...p, dryRun: false, request: cut }) });
    assert.equal(ppv.sent, false);
    assert.equal(ppv.reason, "Pendiente de confirmar");
    assert.deepEqual(await status("ppv cortado"), { status: "pending", error_reason: "Pendiente de confirmar" });

    const text = await sendChatMessageView("chatter-a",
      { creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "texto cortado", priceCents: null },
      { ...base, postSigned: (p) => deliverTextReplyPost({ ...p, dryRun: false, request: cut }) });
    assert.equal(text.sent, false);
    assert.equal(text.reason, "Pendiente de confirmar");
    assert.deepEqual(await status("texto cortado"), { status: "pending", error_reason: "Pendiente de confirmar" });

    assert.equal(posts, 2, "un POST por envío, ninguno reintentado");
    assert.equal(opened, 0, "no vuelve al navegador");
  } finally {
    await db.close();
  }
});

test("dos pestañas no abren el navegador dos veces", async () => {
  const db = new PGlite();
  try {
    await apply(db, SEND_FILES);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')`);
    await db.exec(`insert into of_vault_item (creator_id, item_key, title, folder) values ('9ikis52', 'libre', 'playa', 'Playa')`);
    const sql = asSql(db);
    let opened = 0;
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const input = { creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "a la vez", priceCents: null as number | null, vaultItemIds: ["libre"] };
    const first = sendChatMessageView("chatter-a", input, hooks(sql, async () => {
      opened += 1;
      await hold;
      return { messageId: "1", reason: null, attachedIds: ["libre"] };
    }));
    for (let i = 0; i < 50 && opened === 0; i += 1) await delay(20);
    assert.equal(opened, 1);
    const second = await sendChatMessageView("chatter-a", input, hooks(sql, async () => {
      opened += 1;
      return { messageId: "2", reason: null, attachedIds: ["libre"] };
    }));
    assert.equal(second.sent, false);
    assert.equal(second.reason, DUPLICATE_IN_FLIGHT_REASON);
    assert.notEqual(second.reason, "Pendiente de confirmar");
    assert.equal(second.rejected, true);
    assert.equal(second.httpStatus, 409);
    assert.equal(opened, 1);
    release();
    const done = await first;
    assert.equal(done.sent, true);
    assert.equal(await count(db, "of_chat_outbound"), 1);
    assert.equal(await count(db, "of_vault_fan_send"), 1);
  } finally {
    await db.close();
  }
});

test("el compositor comprueba el adjunto antes de pulsar Send", async () => {
  const fixture = await startFixture();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.addCookies([
      { name: "sess", value: "ok-1", url: fixture.origin },
      { name: "auth_id", value: "42", url: fixture.origin },
    ]);
    const base = {
      chatsUrl: `${fixture.origin}/my/chats`,
      siteId: "onlyfans",
      threadKey: "9",
      fanKey: "9",
      accountUserId: "42",
      body: "con pieza",
      priceCents: null,
      typeDelayMs: 0,
      confirmMs: 2_000,
      settleMs: 400,
    };
    const missing = await composeChat(context, { ...base, vaultPieces: [{ id: "ausente", title: "playa", folder: "Playa" }] });
    assert.equal(missing.messageId, null);
    assert.match(missing.reason ?? "", /adjuntar/);
    assert.equal(fixture.composed.length, 0);
    const broken = await composeChat(context, { ...base, vaultPieces: [{ id: "roto", title: "roto", folder: "Playa" }] });
    assert.equal(broken.messageId, null);
    assert.equal(fixture.composed.length, 0);
    const sent = await composeChat(context, { ...base, vaultPieces: [{ id: "playa-1", title: "playa", folder: "Playa" }] });
    assert.equal(sent.messageId, "300");
    assert.deepEqual(sent.attachedIds, ["playa-1"]);
    assert.equal(fixture.composed.length, 1);
    const byFolder = await composeChat(context, { ...base, body: "norte", vaultPieces: [{ id: "norte-id", title: "norte", folder: "Norte" }] });
    assert.match(byFolder.messageId ?? "", /^30\d$/);
    assert.deepEqual(byFolder.attachedIds, ["norte-id"]);
    assert.equal(fixture.composed.length, 2);
    const priced = await composeChat(context, {
      ...base,
      body: "ppv",
      priceCents: 500,
      vaultPieces: [
        { id: "playa-1", title: "playa", folder: "Playa", free: true },
        { id: "gemela", title: "playa", folder: "Ciudad", free: false },
      ],
    });
    assert.equal(priced.reason, null);
    assert.deepEqual(priced.attachedIds, ["playa-1", "gemela"]);
    assert.equal(fixture.composed.at(-1)?.price, "5.00");
    assert.deepEqual(fixture.composed.at(-1)?.previews, ["playa-1"]);
  } finally {
    await browser.close();
    await fixture.close();
  }
});

function hooks(sql: ReadSql, open: SendChatHooks["open"]): SendChatHooks {
  return { sql, access, account, env, open };
}

function asSql(db: PGlite): ReadSql {
  return {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
}

async function apply(db: PGlite, files: readonly string[]): Promise<void> {
  for (const file of files) await db.exec(await readFile(path.join(root, "migrations", file), "utf8"));
}

async function count(db: PGlite, table: string): Promise<number> {
  const result = await db.query<{ n: number }>(`select count(*)::int as n from ${table}`);
  return Number(result.rows[0]?.n ?? 0);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
