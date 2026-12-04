import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheKeys } from "./cache-keys.ts";
import {
  DESKTOP_LIMITS,
  MOBILE_LIMITS,
  cacheLimitsFor,
  findSensitive,
  planEviction,
  scrubSensitive,
  slimForPersist,
  slimWorkspace,
  type IndexRow,
} from "./cache-policy.ts";

const limits = MOBILE_LIMITS;
const on = { saveChats: true, limits };
const off = { saveChats: false, limits };

function session(extra: Record<string, unknown> = {}) {
  return {
    creatorId: "c1", accountId: "a1", label: "Alba", status: "ok", loginInProgress: false, sessionRejected: false,
    hasStorageState: true, connection: "ok", identityState: "ok", identityLabel: "Alba", identityHandle: "@alba",
    identityName: "Alba", identityUserId: "of-123", avatarUrl: "https://cdn.example/a.jpg?Policy=x&Signature=y&Key-Pair-Id=z",
    identityCheckedAt: null, identityReason: "x", readsBlocked: false, lastCheckedAt: null, lastError: "boom",
    proxyLabel: "user:pass@10.0.0.1:8080", ...extra,
  };
}

function thread(creatorId: string, i: number) {
  return {
    creatorId, threadKey: `t${i}`, fanKey: `f${i}`, fanHandle: null, fanName: null,
    lastMessageAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), excerpt: "hola", unread: 1, lastFromFan: true,
    spentCents: 0, subscribesCents: 0, tipsCents: 0, postsCents: 0, messagesCents: 0,
    avatarUrl: "https://cdn.example/x.jpg", online: null, lastSeenAt: null, subPriceCents: null, subExpiresAt: null,
  };
}

function message(i: number) {
  return {
    creatorId: "c1", threadKey: "t1", messageKey: `m${i}`, sentAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    body: `msg ${i}`, fromFan: i % 2 === 0, mediaPreview: "https://cdn.example/p.jpg",
    media: [{ id: "x", preview: "https://cdn.example/p.jpg", full: "https://cdn.example/f.mp4" }],
  };
}

test("nunca se guarda: lecturas con la lista de fans, avisos, lotes de fichas ni claves desconocidas", () => {
  for (const key of [cacheKeys.creatorReads("dashboard"), cacheKeys.noticeBadges(["c1"]), cacheKeys.fanCardsBatch("c1\u001ff1"), ["search", "c1", "hola"], ["pending"], ["send", "gate"]]) {
    assert.equal(slimForPersist(key, { anything: true }, on), undefined, JSON.stringify(key));
  }
});

test("con «Guardar chats» apagado no se guarda bandeja, hilo ni ficha; la sesión y la bóveda sí", () => {
  assert.equal(slimForPersist(cacheKeys.chatsInbox(), { threads: [] }, off), undefined);
  assert.equal(slimForPersist(cacheKeys.chatThread("c1", "t1"), { done: true, messages: [] }, off), undefined);
  assert.equal(slimForPersist(cacheKeys.fanCard("c1", "f1"), { tips: [], purchases: [] }, off), undefined);
  assert.ok(slimForPersist(cacheKeys.creatorSessions(), [session()], off));
  assert.ok(slimForPersist(cacheKeys.vaultMirror("c1", null, null, "full"), { items: [] }, off));
});

test("la sesión de OnlyFans va sin proxy, sin id interno, sin error ni URL firmada", () => {
  const [slim] = slimForPersist(cacheKeys.creatorSessions(), [session()], on) as Array<Record<string, unknown>>;
  assert.equal(slim.proxyLabel, null);
  assert.equal(slim.identityUserId, null);
  assert.equal(slim.avatarUrl, null);
  assert.equal(slim.lastError, null);
  assert.equal(slim.identityHandle, "@alba");
  assert.deepEqual(findSensitive(slim), []);
});

test("bandeja: últimos N hilos por creadora, sin mensajes, pendientes, notas ni avatares", () => {
  const threads = [...Array.from({ length: 60 }, (_, i) => thread("c1", i)), ...Array.from({ length: 5 }, (_, i) => thread("c2", i))];
  const list = {
    threads, messages: [message(1)], pending: [{ id: "p1", body: "secreto" }], notes: [{ body: "nota" }], runningCreatorIds: ["c1"],
    flags: [{ creatorId: "c1", fanKey: "f59" }, { creatorId: "c1", fanKey: "f0" }],
    profiles: [{ creatorId: "c1", fanKey: "f59", nickname: "Pepe", birthday: "1990-01-01", salaryCents: 100 }],
    meta: [], accounts: [], sessionNotices: [], ofChatUnread: [],
  };
  const slim = slimForPersist(cacheKeys.chatsInbox(), list, on) as Record<string, any>;
  const c1 = slim.threads.filter((row: { creatorId: string }) => row.creatorId === "c1");
  assert.equal(c1.length, limits.inboxThreadsPerCreator);
  assert.equal(c1[0].threadKey, "t59", "se quedan los más recientes");
  assert.equal(slim.threads.filter((row: { creatorId: string }) => row.creatorId === "c2").length, 5);
  assert.ok(slim.threads.every((row: { avatarUrl: unknown }) => row.avatarUrl === null));
  assert.deepEqual(slim.messages, []);
  assert.deepEqual(slim.pending, []);
  assert.deepEqual(slim.notes, []);
  assert.deepEqual(slim.runningCreatorIds, []);
  assert.deepEqual(slim.flags, [{ creatorId: "c1", fanKey: "f59" }], "flags solo de hilos guardados");
  assert.equal(slim.profiles[0].nickname, "Pepe");
  assert.equal(slim.profiles[0].birthday, null);
  assert.equal(slim.profiles[0].salaryCents, null);
  assert.equal(slim.cacheRestored, true);
});

test("hilo: últimos M mensajes, sin URLs de medios; incompleto si se recortó", () => {
  const page = { done: true, messages: Array.from({ length: 50 }, (_, i) => message(i)) };
  const slim = slimForPersist(cacheKeys.chatThread("c1", "t1"), page, on) as Record<string, any>;
  assert.equal(slim.messages.length, limits.threadMessages);
  assert.equal(slim.messages.at(-1).messageKey, "m49");
  assert.equal(slim.done, false);
  assert.ok(slim.messages.every((m: any) => m.mediaPreview === null && m.media.every((x: any) => x.preview === null && x.full === null)));
  const short = slimForPersist(cacheKeys.chatThread("c1", "t1"), { done: true, messages: [message(1)] }, on) as Record<string, any>;
  assert.equal(short.done, true);
});

test("ficha de fan: propinas y compras recortadas a las últimas", () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ occurredAt: new Date(Date.UTC(2026, 0, 1, i)).toISOString(), amountCents: i }));
  const slim = slimForPersist(cacheKeys.fanCard("c1", "f1"), { creatorId: "c1", fanKey: "f1", status: "active", subscribedAt: null, expiresAt: null, renewAuto: null, spentCents: 10, tips: rows, purchases: rows.map((row) => ({ ...row, kind: "post" })) }, on) as Record<string, any>;
  assert.equal(slim.tips.length, limits.fanCardEvents);
  assert.equal(slim.tips[0].amountCents, 49);
  assert.equal(slim.purchases.length, limits.fanCardEvents);
});

test("bóveda: solo metadatos, sin historial por fan ni chatter, con tope de medios y carpetas", () => {
  const items = Array.from({ length: 500 }, (_, i) => ({ id: `v${i}`, title: `t${i}`, history: [{ sentAt: "x" }] }));
  const lists = Array.from({ length: 400 }, (_, i) => ({ id: `l${i}`, name: `n${i}`, covers: [1, 2, 3, 4, 5, 6] }));
  const slim = slimForPersist(cacheKeys.vaultMirror("c1", "f1", null, "of"), { chatterId: "u1", items, lists }, on) as Record<string, any>;
  assert.equal(slim.items.length, limits.vaultItems);
  assert.ok(slim.items.every((item: any) => item.history.length === 0));
  assert.equal(slim.lists.length, limits.vaultLists);
  assert.equal(slim.lists[0].covers.length, 4);
  assert.equal(slim.chatterId, "");
});

test("findSensitive caza cookies, tokens, contraseñas, proxys y URLs firmadas; deja pasar vacíos", () => {
  assert.deepEqual(findSensitive({ a: { cookie: "x=1" } }), ["$.a.cookie"]);
  assert.deepEqual(findSensitive({ authToken: "abc" }), ["$.authToken"]);
  assert.deepEqual(findSensitive({ password: "abc" }), ["$.password"]);
  assert.deepEqual(findSensitive({ proxy: "http://u:p@h" }), ["$.proxy"]);
  assert.deepEqual(findSensitive({ list: ["https://cdn/x.jpg?Policy=a&Signature=b&Key-Pair-Id=c"] }), ["$.list[0]"]);
  assert.deepEqual(findSensitive({ h: "Bearer abcdefghijklmnop" }), ["$.h"]);
  assert.deepEqual(findSensitive({ proxyLabel: null, hasStorageState: true, proxy: "" }), []);
});

test("copia del espacio: sin proxys ni URLs firmadas; sin fans ni mensajes si no se guardan chats; recorta si no cabe", () => {
  const state = {
    creators: [{ id: "c1", name: "Alba", proxy: "http://u:p@1.2.3.4", photoUrl: "https://cdn/x?Signature=a" }],
    fans: [{ id: "f1" }], messages: [{ id: "m1" }], history: Array.from({ length: 2000 }, (_, i) => ({ id: i, text: "x".repeat(50) })),
  };
  const full = slimWorkspace(state, { saveChats: true, maxBytes: 10_000_000 }) as Record<string, any>;
  assert.equal(full.creators[0].proxy, "");
  assert.equal(full.creators[0].photoUrl, "");
  assert.equal(full.fans.length, 1);
  assert.equal(full.history.length, 2000);
  assert.deepEqual(findSensitive(full), []);
  assert.equal(state.creators[0].proxy, "http://u:p@1.2.3.4", "no muta el original");
  const noChats = slimWorkspace(state, { saveChats: false, maxBytes: 10_000_000 }) as Record<string, any>;
  assert.deepEqual(noChats.fans, []);
  assert.deepEqual(noChats.messages, []);
  const small = slimWorkspace(state, { saveChats: true, maxBytes: 2_000 }) as Record<string, any>;
  assert.deepEqual(small.history, [], "primero se suelta el historial");
  assert.equal(small.fans.length, 1);
  assert.equal(slimWorkspace(state, { saveChats: true, maxBytes: 10 }), null);
  assert.deepEqual(scrubSensitive({ token: 5, ok: true, nested: [{ secret: "s" }] }), { token: null, ok: true, nested: [{ secret: "" }] });
});

test("expulsión: tope por dominio (se quedan los recientes) y total LRU; la copia del espacio no cuenta", () => {
  const rows: IndexRow[] = [
    ...Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, domain: "thread" as const, bytes: 10, usedAt: i })),
    { id: "ws", domain: "workspace", bytes: 10_000_000, usedAt: 0 },
  ];
  const drop = new Set(planEviction(rows, limits));
  assert.equal(drop.size, 5);
  for (let i = 0; i < 5; i += 1) assert.ok(drop.has(`t${i}`));
  assert.ok(!drop.has("ws"));
  const big: IndexRow[] = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, domain: "fanCard" as const, bytes: 100, usedAt: i }));
  const total = new Set(planEviction(big, { ...limits, totalMaxBytes: 500 }));
  // Baja al 80 % del total (400 bytes): se quedan los 4 más recientes.
  assert.deepEqual([...total].sort(), ["v0", "v1", "v2", "v3", "v4", "v5"]);
});

test("topes: móvil por defecto más pequeño; con poca cuota libre, la mitad", () => {
  assert.equal(cacheLimitsFor({ mobile: true }), MOBILE_LIMITS);
  assert.equal(cacheLimitsFor({ mobile: false }), DESKTOP_LIMITS);
  assert.ok(MOBILE_LIMITS.totalMaxBytes < DESKTOP_LIMITS.totalMaxBytes);
  const low = cacheLimitsFor({ mobile: true, quotaBytes: 10 * 1024 * 1024, usageBytes: 9 * 1024 * 1024 });
  assert.equal(low.totalMaxBytes, MOBILE_LIMITS.totalMaxBytes / 2);
});
