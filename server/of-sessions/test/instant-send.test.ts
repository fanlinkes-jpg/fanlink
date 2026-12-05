import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { WorkspaceAccessError } from "../../../src/lib/access-policy.ts";
import { DUPLICATE_IN_FLIGHT_REASON } from "../../../src/lib/chat-send-result.ts";
import { discardOutboundView, OutboundClaimError, sendChatMessageView, type SendChatHooks } from "../send/chat-message.ts";
import { sendClaimKey } from "../send/claim.ts";
import { listPendingOutbounds, markOutboundAwaiting, pulseOutboundLease, recordOutbound } from "../sync/chat-store.ts";
import type { ReadSql } from "../sync/store.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const FILES = [
  "0007_of_reads.sql", "0008_sync_schedule.sql", "0009_of_chats.sql", "0013_chat_price.sql",
  "0019_chat_author.sql", "0063_staff_employees.sql", "0065_staff_roles.sql", "0064_outbound_author_name.sql", "0024_outbound_schedule.sql", "0025_outbound_send.sql",
  "0037_vault_mirror.sql", "0038_vault_fan_filter.sql", "0039_outbound_media.sql",
  "0040_vault_full_tags.sql", "0041_send_claim.sql", "0042_vault_paid_with.sql", "0043_outbound_lease.sql",
  "0049_online_broadcast_dedupe.sql",
];

const account = { id: "acc-9", creatorId: "9ikis52", identityHandle: "bigpoppa1111", identityUserId: "42", identityState: "ok", label: "Prueba" };
const access = { userId: "chatter-a", role: "member" as const, perms: ["mensajes"], creatorIds: ["9ikis52", "otra"] };
const env = { FANLINK_ENABLE_SEND: "true", FANLINK_SEND_ALLOW_ACCOUNTS: "9ikis52,@bigpoppa1111" };

test("el clientId del cliente es el id de la fila y no se duplica", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    const clientId = crypto.randomUUID();
    let opened = 0;
    const open: SendChatHooks["open"] = async () => {
      opened += 1;
      return { messageId: "m-1", reason: null };
    };
    const sent = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: 500, vaultItemIds: ["ok"], clientId, authorId: "dueña",
    } as Parameters<typeof sendChatMessageView>[1], hooks(sql, open));
    assert.equal(sent.sent, true);
    assert.equal(sent.messageId, "m-1");
    const rows = await db.query<{ id: string; author_id: string; status: string; body: string }>(
      "select id, author_id, status, body from of_chat_outbound",
    );
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0]?.id, clientId);
    assert.equal(rows.rows[0]?.author_id, "chatter-a");
    assert.equal(rows.rows[0]?.status, "sent");
    assert.equal(rows.rows[0]?.body, "hola");
    const rejected1 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: 500, vaultItemIds: ["ok"], clientId,
      }, hooks(sql, open));
    assert.equal(rejected1.sent, false);
    assert.equal(rejected1.rejected, true);
    assert.equal(rejected1.httpStatus, 409);
    assert.equal(opened, 1);
    assert.equal(await count(db, "of_chat_outbound"), 1);
    assert.equal(await count(db, "of_vault_fan_send"), 0);
  } finally {
    await db.close();
  }
});

test("con los flags apagados no se abre el navegador y ninguna fila queda enviada", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    const sql = asSql(db);
    let opened = false;
    const result = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: null, clientId: crypto.randomUUID(),
    }, hooks(sql, async () => {
      opened = true;
      return { messageId: "no", reason: null };
    }, { FANLINK_ENABLE_SEND: "false" }));
    assert.equal(result.sent, false);
    assert.equal(result.reason, "Envío real desactivado");
    assert.equal(opened, false);
    const sent = await db.query<{ n: number }>("select count(*)::int as n from of_chat_outbound where status = 'sent'");
    assert.equal(Number(sent.rows[0]?.n ?? 0), 0);
  } finally {
    await db.close();
  }
});

test("un clientId inválido se rechaza", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    const sql = asSql(db);
    let opened = false;
    const open: SendChatHooks["open"] = async () => {
      opened = true;
      return { messageId: "1", reason: null };
    };
    for (const clientId of ["no-es-uuid", "ffffffff-ffff-ffff-ffff-ffffffffffff", "123"]) {
      const rejected2 = await sendChatMessageView("chatter-a", {
          creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: null, clientId,
        }, hooks(sql, open));
    assert.equal(rejected2.sent, false);
    assert.equal(rejected2.rejected, true);
    assert.equal(rejected2.httpStatus, 400);
    assert.equal(rejected2.reason, "clientId no válido");
    }
    assert.equal(opened, false);
    assert.equal(await count(db, "of_chat_outbound"), 0);
  } finally {
    await db.close();
  }
});

test("un chatter no reutiliza el clientId de otro, ni de otra creadora u otro hilo", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values
      ('chatter-a', 'Ana', 'member'),
      ('chatter-b', 'Bea', 'member')`);
    const sql = asSql(db);
    const clientId = crypto.randomUUID();
    let opened = 0;
    const open: SendChatHooks["open"] = async () => {
      opened += 1;
      return { messageId: null, reason: "no está el botón Send" };
    };
    const failed = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "secreto del otro", priceCents: null, clientId,
    }, hooks(sql, open));
    assert.equal(failed.reason, "no está el botón Send");
    const intruder = hooks(sql, open);
    intruder.access = { ...access, userId: "chatter-b" };
    const rejected3 = await sendChatMessageView("chatter-b", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "secreto del otro", priceCents: null, clientId,
      }, intruder);
    assert.equal(rejected3.sent, false);
    assert.equal(rejected3.rejected, true);
    assert.equal(rejected3.httpStatus, 403);
    assert.equal((rejected3.reason ?? "").includes("secreto"), false);
    const rejected4 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "otro", body: "secreto del otro", priceCents: null, clientId,
      }, hooks(sql, open));
    assert.equal(rejected4.sent, false);
    assert.equal(rejected4.rejected, true);
    assert.equal(rejected4.httpStatus, 409);
    assert.equal(rejected4.reason, "Este envío no corresponde a este hilo.");
    assert.equal((rejected4.reason ?? "").includes("secreto"), false);
    assert.notEqual(rejected4.reason, "Pendiente de confirmar");
    const rejected5 = await sendChatMessageView("chatter-a", {
        creatorId: "otra", fanKey: "7", threadKey: "7", body: "secreto del otro", priceCents: null, clientId,
      }, hooks(sql, open));
    assert.equal(rejected5.sent, false);
    assert.equal(rejected5.rejected, true);
    assert.equal(rejected5.httpStatus, 409);
    assert.equal(rejected5.reason, "Este envío no corresponde a este hilo.");
    assert.notEqual(rejected5.reason, "Pendiente de confirmar");
    assert.equal(opened, 1);
    const row = await db.query<{ author_id: string; body: string; status: string; creator_id: string; thread_key: string }>(
      "select author_id, body, status, creator_id, thread_key from of_chat_outbound where id = $1",
      [clientId],
    );
    assert.equal(row.rows[0]?.author_id, "chatter-a");
    assert.equal(row.rows[0]?.body, "secreto del otro");
    assert.equal(row.rows[0]?.status, "error");
    assert.equal(row.rows[0]?.creator_id, "9ikis52");
    assert.equal(row.rows[0]?.thread_key, "7");
    assert.equal(await count(db, "of_chat_outbound"), 1);
  } finally {
    await db.close();
  }
});

test("una fila awaiting o enviada no se reintenta aunque hayan pasado 30 s", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    const waitingId = crypto.randomUUID();
    const sentId = crypto.randomUUID();
    let opened = 0;
    const waiting = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "a medias", priceCents: null, clientId: waitingId,
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: null, reason: null, awaitingId: true };
    }));
    assert.equal(waiting.reason, "Pendiente de confirmar");
    const sent = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "ya salió", priceCents: null, clientId: sentId,
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: "m-9", reason: null };
    }));
    assert.equal(sent.sent, true);
    await db.exec("update of_chat_send_claim set created_at = now() - interval '31 seconds'");
    const rejected6 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "a medias", priceCents: null, clientId: waitingId,
      }, hooks(sql, async () => {
        opened += 1;
        return { messageId: "no", reason: null };
      }));
    assert.equal(rejected6.sent, false);
    assert.equal(rejected6.rejected, true);
    assert.equal(rejected6.httpStatus, 409);
    const rejected7 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "ya salió", priceCents: null, clientId: sentId,
      }, hooks(sql, async () => {
        opened += 1;
        return { messageId: "tampoco", reason: null };
      }));
    assert.equal(rejected7.sent, false);
    assert.equal(rejected7.rejected, true);
    assert.equal(rejected7.httpStatus, 409);
    await assert.rejects(
      () => discardOutboundView({ clientId: waitingId }, { sql, access }),
      (error: unknown) => error instanceof OutboundClaimError && error.status === 409,
    );
    await assert.rejects(
      () => discardOutboundView({ clientId: sentId }, { sql, access }),
      (error: unknown) => error instanceof OutboundClaimError && error.status === 409,
    );
    assert.equal(opened, 2);
    const rows = await db.query<{ id: string; status: string; error_reason: string | null; of_message_key: string | null }>(
      "select id, status, error_reason, of_message_key from of_chat_outbound order by body",
    );
    const pending = rows.rows.find((row) => row.id === waitingId);
    const done = rows.rows.find((row) => row.id === sentId);
    assert.equal(pending?.status, "pending");
    assert.equal(pending?.error_reason, "Pendiente de confirmar");
    assert.equal(done?.status, "sent");
    assert.equal(done?.of_message_key, "m-9");
    assert.equal(await count(db, "of_chat_outbound"), 2);
  } finally {
    await db.close();
  }
});

test("reintentar un error reutiliza el clientId y no crea otra fila", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    const clientId = crypto.randomUUID();
    let opened = 0;
    const first = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: 500, vaultItemIds: ["ok"], clientId,
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: null, reason: "no está el botón Send" };
    }));
    assert.equal(first.sent, false);
    assert.equal(first.reason, "no está el botón Send");
    const again = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "texto distinto", priceCents: 100, clientId,
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: "m-2", reason: null };
    }));
    assert.equal(again.sent, true);
    assert.equal(again.messageId, "m-2");
    assert.equal(opened, 2);
    const rows = await db.query<{ id: string; body: string; price_cents: number | string | null; author_id: string; status: string }>(
      "select id, body, price_cents, author_id, status from of_chat_outbound",
    );
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0]?.id, clientId);
    assert.equal(rows.rows[0]?.body, "hola");
    assert.equal(Number(rows.rows[0]?.price_cents), 500);
    assert.equal(rows.rows[0]?.author_id, "chatter-a");
    assert.equal(rows.rows[0]?.status, "sent");
  } finally {
    await db.close();
  }
});

test("NO VENDER y el precio mínimo devuelven el motivo y no abren el navegador", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into of_vault_list (creator_id, list_key, name) values ('9ikis52', 'nv', 'NO VENDER')");
    await db.exec("insert into of_vault_item (creator_id, item_key, title, folder, list_key, list_name) values ('9ikis52', 'v1', 'clip', 'NO VENDER', 'nv', 'NO VENDER')");
    const sql = asSql(db);
    let opened = false;
    const open: SendChatHooks["open"] = async () => {
      opened = true;
      return { messageId: "1", reason: null };
    };
    const cheap = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "barato", priceCents: 100, clientId: crypto.randomUUID(),
    }, hooks(sql, open));
    assert.equal(cheap.sent, false);
    assert.equal(cheap.reason, "Mínimo $3 USD o gratis");
    const blocked = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "mira", priceCents: null, vaultItemIds: ["v1"], clientId: crypto.randomUUID(),
    }, hooks(sql, open));
    assert.equal(blocked.sent, false);
    assert.equal(blocked.reason, "NO VENDER");
    const titled = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "mira", priceCents: null, vaultTitle: "clip",
    } as Parameters<typeof sendChatMessageView>[1], hooks(sql, open));
    assert.equal(titled.reason, "NO VENDER");
    assert.equal(opened, false);
    assert.equal(await count(db, "of_chat_outbound"), 0);
    assert.equal(await count(db, "of_vault_fan_send"), 0);
  } finally {
    await db.close();
  }
});

test("un PPV sin medio se rechaza y no llama a api2 ni abre el navegador, tampoco en una respuesta citada", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    let opened = 0;
    let signed = 0;
    const hooksWithSigned: SendChatHooks = {
      ...hooks(sql, async () => {
        opened += 1;
        return { messageId: "1", reason: null };
      }),
      postSigned: async () => {
        signed += 1;
        return { messageId: "2", reason: null, dryRun: false };
      },
    };
    const bare = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "ppv", priceCents: 500, clientId: crypto.randomUUID(),
    }, hooksWithSigned);
    assert.equal(bare.sent, false);
    assert.equal(bare.reason, "PPV: añade al menos un medio de la bóveda.");
    const quoted = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "ppv", priceCents: 500, replyToMessageId: "9001", clientId: crypto.randomUUID(),
    }, hooksWithSigned);
    assert.equal(quoted.sent, false);
    assert.equal(quoted.reason, "PPV: añade al menos un medio de la bóveda.");
    const withMedia = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "ppv", priceCents: 500, vaultItemIds: ["ok"], clientId: crypto.randomUUID(),
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: "3", reason: null, attachedIds: ["ok"] };
    }));
    assert.equal(withMedia.sent, true);
    assert.equal(opened, 1);
    assert.equal(signed, 0);
    assert.equal(await count(db, "of_chat_outbound"), 1);
  } finally {
    await db.close();
  }
});

test("dos autores con el mismo texto no comparten la clave y salen los dos", async () => {
  const keyA = sendClaimKey({ authorId: "chatter-a", creatorId: "9ikis52", threadKey: "7", fanKey: "7", body: "hola", priceCents: null, vaultItemIds: [] });
  const keyB = sendClaimKey({ authorId: "chatter-b", creatorId: "9ikis52", threadKey: "7", fanKey: "7", body: "hola", priceCents: null, vaultItemIds: [] });
  assert.notEqual(keyA, keyB);
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values
      ('chatter-a', 'Ana', 'member'),
      ('chatter-b', 'Bea', 'member')`);
    const sql = asSql(db);
    let opened = 0;
    const open: SendChatHooks["open"] = async () => {
      opened += 1;
      return { messageId: `m-${opened}`, reason: null };
    };
    const first = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: null, clientId: crypto.randomUUID(),
    }, hooks(sql, open));
    const other = hooks(sql, open);
    other.access = { ...access, userId: "chatter-b" };
    const second = await sendChatMessageView("chatter-b", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: null, clientId: crypto.randomUUID(),
    }, other);
    assert.equal(first.sent, true);
    assert.equal(second.sent, true);
    assert.equal(opened, 2);
    assert.equal(await count(db, "of_chat_outbound"), 2);
  } finally {
    await db.close();
  }
});

test("si el navegador ya se abrió y falla, queda pendiente de confirmar y no se reintenta", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    const clientId = crypto.randomUUID();
    let opened = 0;
    const result = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "a medias", priceCents: null, clientId,
    }, hooks(sql, async () => {
      opened += 1;
      throw new Error("se cayó la pestaña");
    }));
    assert.equal(result.sent, false);
    assert.equal(result.reason, "Pendiente de confirmar");
    await db.exec("update of_chat_send_claim set created_at = now() - interval '31 seconds'");
    const rejected8 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "a medias", priceCents: null, clientId,
      }, hooks(sql, async () => {
        opened += 1;
        return { messageId: "otra", reason: null };
      }));
    assert.equal(rejected8.sent, false);
    assert.equal(rejected8.rejected, true);
    assert.equal(rejected8.httpStatus, 409);
    assert.equal(opened, 1);
    const row = await db.query<{ status: string; error_reason: string | null }>(
      "select status, error_reason from of_chat_outbound where id = $1",
      [clientId],
    );
    assert.equal(row.rows[0]?.status, "pending");
    assert.equal(row.rows[0]?.error_reason, "Pendiente de confirmar");
  } finally {
    await db.close();
  }
});

test("un pending sin lease pasa a Pendiente de confirmar y no se reintenta", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec(`insert into staff_profile (user_id, display_name, role) values
      ('chatter-a', 'Ana', 'member'),
      ('chatter-b', 'Bea', 'member')`);
    const sql = asSql(db);
    const stuckId = crypto.randomUUID();
    const freshId = crypto.randomUUID();
    const waitingId = crypto.randomUUID();
    const scheduledId = crypto.randomUUID();
    await recordOutbound(sql, {
      id: stuckId,
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      creatorId: "9ikis52",
      fanKey: "7",
      threadKey: "7",
      authorId: "chatter-a",
      body: "colgado",
      priceCents: 500,
      ofMessageKey: null,
    });
    await db.exec(`insert into of_vault_item (creator_id, item_key, title) values ('9ikis52', 'v1', 'playa')`);
    await db.query("insert into of_outbound_media (outbound_id, creator_id, media_id, position) values ($1, '9ikis52', 'v1', 0)", [stuckId]);
    await recordOutbound(sql, {
      id: freshId,
      createdAt: new Date().toISOString(),
      creatorId: "9ikis52",
      fanKey: "7",
      threadKey: "7",
      authorId: "chatter-a",
      body: "recién",
      priceCents: null,
      ofMessageKey: null,
    });
    await recordOutbound(sql, {
      id: waitingId,
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      creatorId: "9ikis52",
      fanKey: "7",
      threadKey: "7",
      authorId: "chatter-a",
      body: "esperando",
      priceCents: null,
      ofMessageKey: null,
    });
    await markOutboundAwaiting(sql, waitingId);
    await recordOutbound(sql, {
      id: scheduledId,
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      scheduledAt: "2026-12-01T18:00:00.000Z",
      creatorId: "9ikis52",
      fanKey: "7",
      threadKey: "7",
      authorId: "chatter-a",
      body: "luego",
      priceCents: null,
      ofMessageKey: null,
    });
    const pending = await listPendingOutbounds(sql, ["9ikis52"]);
    const stuck = pending.find((item) => item.id === stuckId);
    assert.equal(stuck?.status, "pending");
    assert.equal(stuck?.errorReason, "Pendiente de confirmar");
    assert.equal(stuck?.priceCents, 500);
    assert.equal(stuck?.authorId, "chatter-a");
    assert.deepEqual(stuck?.vault, [{ id: "v1", name: "playa" }]);
    assert.equal(pending.find((item) => item.id === freshId)?.status, "pending");
    assert.equal(pending.find((item) => item.id === freshId)?.errorReason ?? null, null);
    assert.equal(pending.find((item) => item.id === waitingId)?.errorReason, "Pendiente de confirmar");
    assert.equal(pending.find((item) => item.id === scheduledId)?.status, "pending");
    assert.equal(pending.find((item) => item.id === scheduledId)?.errorReason ?? null, null);
    await assert.rejects(
      () => discardOutboundView({ clientId: freshId }, { sql, access }),
      (error: unknown) => error instanceof OutboundClaimError && error.status === 409,
    );
    await assert.rejects(
      () => discardOutboundView({ clientId: waitingId }, { sql, access }),
      (error: unknown) => error instanceof OutboundClaimError && error.status === 409,
    );
    const intruder = { ...access, userId: "chatter-b" };
    await assert.rejects(
      () => discardOutboundView({ clientId: stuckId }, { sql, access: intruder }),
      (error: unknown) => error instanceof OutboundClaimError && error.status === 403 && error.message === "No es tuyo",
    );
    await assert.rejects(
      () => discardOutboundView({ clientId: stuckId }, { sql, access }),
      (error: unknown) => error instanceof OutboundClaimError && error.status === 409,
    );
    let opened = 0;
    const rejected9 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "colgado", priceCents: 500, clientId: stuckId,
      }, hooks(sql, async () => {
        opened += 1;
        return { messageId: "otra-vez", reason: null };
      }));
    assert.equal(rejected9.sent, false);
    assert.equal(rejected9.rejected, true);
    assert.equal(rejected9.httpStatus, 409);
    assert.equal(rejected9.reason, "Pendiente de confirmar");
    assert.equal(opened, 0);
    const still = await db.query<{ status: string; error_reason: string | null }>(
      "select status, error_reason from of_chat_outbound where id = $1",
      [stuckId],
    );
    assert.equal(still.rows[0]?.status, "pending");
    assert.equal(still.rows[0]?.error_reason, "Pendiente de confirmar");
  } finally {
    await db.close();
  }
});

test("el mismo texto con un clientId nuevo no hace POST y sale como error, no como Pendiente", async () => {
  const db = new PGlite();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first: Promise<unknown> = Promise.resolve();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    const clientId = crypto.randomUUID();
    let opened = 0;
    first = sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "el mismo hola", priceCents: null, clientId,
    }, hooks(sql, async () => {
      opened += 1;
      await hold;
      return { messageId: "m-uno", reason: null };
    }));
    for (let attempt = 0; attempt < 50 && opened === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(opened, 1);
    let other = 0;
    const duplicated = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "el mismo hola", priceCents: null, clientId: crypto.randomUUID(),
    }, hooks(sql, async () => {
      other += 1;
      return { messageId: "m-dos", reason: null };
    }));
    assert.equal(duplicated.sent, false);
    assert.equal(duplicated.rejected, true);
    assert.equal(duplicated.httpStatus, 409);
    assert.equal(duplicated.reason, DUPLICATE_IN_FLIGHT_REASON);
    assert.notEqual(duplicated.reason, "Pendiente de confirmar");
    assert.equal(other, 0);
    const same = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "el mismo hola", priceCents: null, clientId,
    }, hooks(sql, async () => {
      other += 1;
      return { messageId: "m-reintento", reason: null };
    }));
    assert.equal(same.sent, false);
    assert.equal(same.rejected, true);
    assert.equal(same.httpStatus, 409);
    assert.equal(same.reason, "Pendiente de confirmar");
    assert.equal(other, 0);
    release();
    const done = await first;
    assert.equal((done as { sent: boolean; messageId: string | null }).sent, true);
    assert.equal((done as { messageId: string | null }).messageId, "m-uno");
    assert.equal(opened, 1);
    assert.equal(await count(db, "of_chat_outbound"), 1);
  } finally {
    release();
    await first.catch(() => undefined);
    await db.close();
  }
});

test("un envío lento de más de 3 minutos no se manda otra vez", async () => {
  const db = new PGlite();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first: Promise<unknown> = Promise.resolve();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    const clientId = crypto.randomUUID();
    let opened = 0;
    first = sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "mira el set", priceCents: 500, vaultItemIds: ["ok"], clientId,
    }, hooks(sql, async () => {
      opened += 1;
      await hold;
      return { messageId: "m-lento", reason: null };
    }));
    let owner = "";
    for (let attempt = 0; attempt < 50 && !owner; attempt += 1) {
      const rows = await db.query<{ claim_owner: string | null }>(
        "select claim_owner from of_chat_outbound where id = $1",
        [clientId],
      );
      owner = rows.rows[0]?.claim_owner ?? "";
      if (!owner) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(owner);
    await db.query(
      "update of_chat_outbound set created_at = now() - interval '4 minutes', claimed_at = now() - interval '4 minutes' where id = $1",
      [clientId],
    );
    await db.query("update of_chat_send_claim set created_at = now() - interval '31 seconds'");
    const claimKey = sendClaimKey({
      authorId: "chatter-a",
      creatorId: "9ikis52",
      threadKey: "7",
      fanKey: "7",
      body: "mira el set",
      priceCents: 500,
      vaultItemIds: ["ok"],
    });
    await pulseOutboundLease(sql, clientId, owner, claimKey);
    let retried = 0;
    const again = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "mira el set", priceCents: 500, vaultItemIds: ["ok"], clientId,
    }, hooks(sql, async () => {
      retried += 1;
      return { messageId: "m-doble", reason: null };
    }));
    assert.equal(again.sent, false);
    assert.equal(again.reason, "Pendiente de confirmar");
    assert.equal(again.rejected, true);
    assert.equal(again.httpStatus, 409);
    assert.equal(retried, 0);
    let other = 0;
    const duplicated = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "mira el set", priceCents: 500, vaultItemIds: ["ok"], clientId: crypto.randomUUID(),
    }, hooks(sql, async () => {
      other += 1;
      return { messageId: "m-otro", reason: null };
    }));
    assert.equal(duplicated.reason, DUPLICATE_IN_FLIGHT_REASON);
    assert.notEqual(duplicated.reason, "Pendiente de confirmar");
    assert.equal(duplicated.rejected, true);
    assert.equal(duplicated.httpStatus, 409);
    assert.equal(other, 0);
    release();
    const done = await first;
    assert.equal((done as { sent: boolean; messageId: string | null }).sent, true);
    assert.equal((done as { messageId: string | null }).messageId, "m-lento");
    assert.equal(opened, 1);
    assert.equal(await count(db, "of_chat_outbound"), 1);
  } finally {
    release();
    await first.catch(() => undefined);
    await db.close();
  }
});

test("si el navegador ya se abrió y vuelve no enviado, queda pendiente de confirmar", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    const clientId = crypto.randomUUID();
    let opened = 0;
    const first = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: 500, vaultItemIds: ["ok"], clientId,
    }, hooks(sql, async () => {
      opened += 1;
      return { messageId: null, reason: "no enviado" };
    }));
    assert.equal(first.sent, false);
    assert.equal(first.reason, "Pendiente de confirmar");
    await db.exec("update of_chat_send_claim set created_at = now() - interval '31 seconds'");
    const rejected10 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "7", threadKey: "7", body: "hola", priceCents: 500, vaultItemIds: ["ok"], clientId,
      }, hooks(sql, async () => {
        opened += 1;
        return { messageId: "m-2", reason: null };
      }));
    assert.equal(rejected10.sent, false);
    assert.equal(rejected10.rejected, true);
    assert.equal(rejected10.httpStatus, 409);
    assert.equal(opened, 1);
    const row = await db.query<{ status: string; error_reason: string | null }>(
      "select status, error_reason from of_chat_outbound where id = $1",
      [clientId],
    );
    assert.equal(row.rows[0]?.status, "pending");
    assert.equal(row.rows[0]?.error_reason, "Pendiente de confirmar");
  } finally {
    await db.close();
  }
});

test("el texto normal sin cita sale firmado y no abre el navegador; sin id numérico del fan, navegador", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const sql = asSql(db);
    let opened = 0;
    const calls: Array<{ fanId: string; replyToMessageId?: string | null }> = [];
    let answer: { messageId: string | null; reason: string | null; dryRun: boolean } = { messageId: "501", reason: null, dryRun: false };
    const withSigned: SendChatHooks = {
      ...hooks(sql, async () => {
        opened += 1;
        return { messageId: "b-1", reason: null };
      }),
      postSigned: async (posted) => {
        calls.push({ fanId: posted.fanId, replyToMessageId: posted.replyToMessageId });
        return answer;
      },
    };
    const sent = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "602036073", threadKey: "602036073", body: "babe", priceCents: null, clientId: crypto.randomUUID(),
    }, withSigned);
    assert.deepEqual(sent, { sent: true, reason: null, messageId: "501" });
    assert.equal(opened, 0);
    assert.deepEqual(calls, [{ fanId: "602036073", replyToMessageId: null }]);

    answer = { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
    const pending = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "602036073", threadKey: "602036073", body: "Here is for online fun!", priceCents: null, clientId: crypto.randomUUID(),
    }, withSigned);
    assert.equal(pending.reason, "Pendiente de confirmar");
    assert.equal(opened, 0);

    answer = { messageId: null, reason: "OnlyFans respondió 429", dryRun: false };
    const refusedId = crypto.randomUUID();
    const refused = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "602036073", threadKey: "602036073", body: "we can make a videocall", priceCents: null, clientId: refusedId,
    }, withSigned);
    assert.equal(refused.sent, false);
    assert.equal(refused.reason, "OnlyFans respondió 429");
    assert.equal(opened, 0);
    const status = await db.query<{ status: string }>("select status from of_chat_outbound where id = $1", [refusedId]);
    assert.equal(status.rows[0]?.status, "error");

    const browser = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "fan-sin-id", threadKey: "fan-sin-id", body: "hola", priceCents: null, clientId: crypto.randomUUID(),
    }, withSigned);
    assert.equal(browser.messageId, "b-1");
    assert.equal(opened, 1);
    assert.equal(calls.length, 3);

    const tagged = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "602036073", threadKey: "602036073", body: "mira esto", priceCents: null, tagHandle: "otra", clientId: crypto.randomUUID(),
    }, withSigned);
    assert.equal(tagged.messageId, "b-1");
    assert.equal(opened, 2);
    assert.equal(calls.length, 3);
  } finally {
    await db.close();
  }
});

test("si markOutboundSent falla después de un POST aceptado, queda Pendiente y no hay segundo POST", async () => {
  const db = new PGlite();
  try {
    await apply(db);
    await db.exec("insert into staff_profile (user_id, display_name, role) values ('chatter-a', 'Ana', 'member')");
    const base = asSql(db);
    const sql: ReadSql = {
      async query<T>(text: string, params?: unknown[]): Promise<T[]> {
        if (/set status = 'sent'/i.test(text)) throw new Error("fallo al marcar enviado");
        return base.query<T>(text, params);
      },
    };
    let posts = 0;
    const withSigned: SendChatHooks = {
      ...hooks(sql, async () => {
        throw new Error("no debía abrir el navegador");
      }),
      postSigned: async () => {
        posts += 1;
        return { messageId: "of-99", reason: null, dryRun: false };
      },
    };
    const clientId = crypto.randomUUID();
    const first = await sendChatMessageView("chatter-a", {
      creatorId: "9ikis52", fanKey: "602036073", threadKey: "602036073", body: "hola firmado", priceCents: null, clientId,
    }, withSigned);
    assert.equal(first.sent, false);
    assert.equal(first.reason, "Pendiente de confirmar");
    assert.equal(first.messageId, "of-99");
    assert.equal(posts, 1);
    const row = await db.query<{ status: string; error_reason: string | null }>(
      "select status, error_reason from of_chat_outbound where id = $1",
      [clientId],
    );
    assert.equal(row.rows[0]?.status, "pending");
    assert.equal(row.rows[0]?.error_reason, "Pendiente de confirmar");
    const rejected11 = await sendChatMessageView("chatter-a", {
        creatorId: "9ikis52", fanKey: "602036073", threadKey: "602036073", body: "hola firmado", priceCents: null, clientId,
      }, withSigned);
    assert.equal(rejected11.sent, false);
    assert.equal(rejected11.rejected, true);
    assert.equal(rejected11.httpStatus, 409);
    assert.equal(posts, 1, "el reintento no vuelve a hacer POST");
  } finally {
    await db.close();
  }
});

function hooks(sql: ReadSql, open: SendChatHooks["open"], flags: NodeJS.ProcessEnv = env): SendChatHooks {
  return { sql, access: { ...access, perms: [...access.perms], creatorIds: [...access.creatorIds] }, account, env: flags, open };
}

function asSql(db: PGlite): ReadSql {
  return {
    async query<T>(text: string, params?: unknown[]): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
}

async function apply(db: PGlite): Promise<void> {
  for (const file of FILES) await db.exec(await readFile(path.join(root, "migrations", file), "utf8"));
  await db.exec("insert into of_vault_item (creator_id, item_key, title, folder, list_name) values ('9ikis52', 'ok', 'clip', 'Playa', 'Playa')");
}

async function count(db: PGlite, table: string): Promise<number> {
  const result = await db.query<{ n: number }>(`select count(*)::int as n from ${table}`);
  return Number(result.rows[0]?.n ?? 0);
}
