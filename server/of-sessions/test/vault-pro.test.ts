import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { aggregateListStats, aggregateVaultStats, hideMoney, membersOf } from "../sync/vault-pro-stats.ts";
import { createdListId, parseVaultWriteAction, runVaultWrite, vaultWriteRequest, type VaultWriteDeps } from "../send/vault-pro-write.ts";
import { removeUploads, resolveUploads, safeUploadName, saveUpload, sweepUploads } from "../send/vault-upload-store.ts";

function use(itemKey: string, fanKey: string, priceCents: number | null, purchased: boolean | null) {
  return { itemKey, fanKey, sentAt: "2026-11-30T10:00:00.000Z", priceCents, purchased, authorId: null };
}

test("estadística por medio: OnlyFans manda si da más; sin nada es null, no cero", () => {
  const stats = aggregateVaultStats(
    [
      { id: "1", sentCount: 20, salesCount: 5, listId: null },
      { id: "2", sentCount: null, salesCount: null, listId: "9" },
      { id: "3", sentCount: null, salesCount: null, listId: null },
    ],
    [use("1", "a", 1000, true), use("2", "a", 1500, true), use("2", "b", 1500, false), use("2", "c", null, null)],
  );
  assert.deepEqual(stats.get("1"), { sent: 20, ppvSent: 20, bought: 5, earnedCents: 1000 });
  assert.deepEqual(stats.get("2"), { sent: 3, ppvSent: 2, bought: 1, earnedCents: 1500 });
  assert.deepEqual(stats.get("3"), { sent: null, ppvSent: null, bought: null, earnedCents: null });
});

test("estadística por categoría suma sus medios y el chatter no ve importes", () => {
  const items = [
    { id: "1", sentCount: null, salesCount: null, listId: "9", listIds: ["9", "8"] },
    { id: "2", sentCount: null, salesCount: null, listId: null },
  ];
  const stats = aggregateVaultStats(items, [use("1", "a", 500, true), use("2", "a", 700, true)]);
  const members = membersOf(items, [{ listKey: "8", itemKey: "2" }]);
  const lists = aggregateListStats([{ id: "9" }, { id: "8" }, { id: "7" }], members, stats);
  assert.deepEqual(lists, [
    { listId: "9", items: 1, sent: 1, ppvSent: 1, bought: 1, earnedCents: 500 },
    { listId: "8", items: 2, sent: 2, ppvSent: 2, bought: 2, earnedCents: 1200 },
    { listId: "7", items: 0, sent: null, ppvSent: null, bought: null, earnedCents: null },
  ]);
  const hidden = hideMoney({ items: [{ itemId: "1", sent: 1, ppvSent: 1, bought: 1, earnedCents: 500 }], lists, total: { sent: 2, ppvSent: 2, bought: 2, earnedCents: 1200 }, moneyHidden: false, lastSentAt: null });
  assert.equal(hidden.moneyHidden, true);
  assert.equal(hidden.total.earnedCents, null);
  assert.ok(hidden.items.every((row) => row.earnedCents === null));
  assert.ok(hidden.lists.every((row) => row.earnedCents === null));
});

test("las peticiones de la bóveda son las de api2 y rechazan datos raros", () => {
  assert.deepEqual(vaultWriteRequest({ kind: "crear-lista", name: "  Promo  nov " }), { method: "POST", path: "/api2/v2/vault/lists", body: { name: "Promo nov" } });
  assert.deepEqual(vaultWriteRequest({ kind: "renombrar-lista", listId: "55", name: "X" }), { method: "PATCH", path: "/api2/v2/vault/lists/55", body: { name: "X" } });
  assert.deepEqual(vaultWriteRequest({ kind: "borrar-lista", listId: "55" }), { method: "DELETE", path: "/api2/v2/vault/lists/55", body: null });
  assert.deepEqual(vaultWriteRequest({ kind: "meter-en-lista", listId: "55", mediaIds: ["1", "2", "x"] }), { method: "POST", path: "/api2/v2/vault/lists/55/media", body: { mediaIds: [1, 2] } });
  assert.deepEqual(vaultWriteRequest({ kind: "borrar-medios", mediaIds: ["3"] }), { method: "PUT", path: "/api2/v2/vault/media/hidden", body: { mediaIds: [3] } });
  assert.equal(vaultWriteRequest({ kind: "borrar-lista", listId: "../me" }), null);
  assert.equal(vaultWriteRequest({ kind: "crear-lista", name: "" }), null);
  assert.equal(vaultWriteRequest({ kind: "borrar-medios", mediaIds: ["a"] }), null);
  assert.equal(parseVaultWriteAction({ kind: "otra" }), null);
  assert.deepEqual(parseVaultWriteAction({ kind: "meter-en-lista", listId: "5", mediaIds: ["1", 2] }), { kind: "meter-en-lista", listId: "5", mediaIds: ["1"] });
  assert.equal(createdListId({ id: 123, name: "x" }), "123");
  assert.equal(createdListId({ data: { id: "77" } }), "77");
  assert.equal(createdListId(null), null);
});

function deps(env: VaultWriteDeps["env"], calls: Array<{ url: string; init?: RequestInit }>, status = 200, body: unknown = { id: 99 }): VaultWriteDeps {
  return {
    accountId: `acc-${Math.random()}`,
    creatorId: "c1",
    account: { creatorId: "c1", accountId: "acc", handle: "bunny", userId: "1", label: "Bunny" },
    env,
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch,
    now: () => 1_700_000_000_000,
    sleep: async () => undefined,
    signing: async () => ({
      rules: { staticParam: "s", format: "{}:{:x}:{}:x", checksumIndexes: [0, 1], checksumConstants: [], checksumConstant: 0, appToken: "t", removeHeaders: [] },
      auth: { cookie: "c", userId: "1", xBc: "b" },
    }),
    sql: null,
  };
}

test("con el envío apagado no sale ninguna petición a OnlyFans", async () => {
  const calls: Array<{ url: string }> = [];
  const off = await runVaultWrite(deps({}, calls), { kind: "crear-lista", name: "Promo" });
  assert.equal(off.ok, false);
  assert.equal(off.reason, "Envío real desactivado");
  const notListed = await runVaultWrite(deps({ FANLINK_ENABLE_SEND: "false" }, calls), { kind: "borrar-medios", mediaIds: ["1"] });
  assert.equal(notListed.ok, false);
  assert.equal(calls.length, 0);
  assert.equal(off.untested, true);
});

test("con el candado abierto sale firmada a la ruta de api2 y devuelve el id de la lista", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const result = await runVaultWrite(deps({ FANLINK_ENABLE_SEND: "true" }, calls), { kind: "crear-lista", name: "Promo" });
  assert.equal(result.ok, true);
  assert.equal(result.listId, "99");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://onlyfans.com/api2/v2/vault/lists");
  assert.equal(calls[0]?.init?.method, "POST");
  assert.equal(calls[0]?.init?.body, JSON.stringify({ name: "Promo" }));
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers["content-type"], "application/json");
  assert.ok(headers.sign);
  const rejected = await runVaultWrite(deps({ FANLINK_ENABLE_SEND: "true" }, [], 401), { kind: "borrar-lista", listId: "5" });
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason ?? "", /Reconectar/);
});

test("los archivos se guardan en privado, solo los ve su dueño y caducan a las 24 h", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vault-pro-"));
  try {
    const bytes = new Uint8Array(2048).fill(7);
    const saved = await saveUpload({ root, userId: "u1", creatorId: "c1", name: "../../etc/passwd.jpg", type: "image/jpeg", declaredSize: bytes.length, body: new Response(bytes).body });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.equal(saved.upload.size, 2048);
    assert.equal(saved.upload.name, "passwd.jpg");
    const mine = await resolveUploads(root, "u1", "c1", [saved.upload.id]);
    assert.equal(mine.ok, true);
    const other = await resolveUploads(root, "u2", "c1", [saved.upload.id]);
    assert.equal(other.ok, false);
    const otherCreator = await resolveUploads(root, "u1", "c2", [saved.upload.id]);
    assert.equal(otherCreator.ok, false);
    const late = await resolveUploads(root, "u1", "c1", [saved.upload.id], Date.now() + 25 * 60 * 60_000);
    assert.equal(late.ok, false);
    const tooBig = await saveUpload({ root, userId: "u1", creatorId: "c1", name: "f.jpg", type: "image/jpeg", declaredSize: 200 * 1024 * 1024, body: new Response(bytes).body });
    assert.deepEqual(tooBig, { ok: false, reason: "Supera 100 MB" });
    const pdf = await saveUpload({ root, userId: "u1", creatorId: "c1", name: "f.pdf", type: "application/pdf", declaredSize: 10, body: new Response(bytes).body });
    assert.equal(pdf.ok, false);
    const dirs = await readdir(root);
    const owner = path.join(root, dirs[0] ?? "");
    const old = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    for (const name of await readdir(owner)) await utimes(path.join(owner, name), old, old);
    assert.equal(await sweepUploads(root), 2);
    await removeUploads(root, "u1", [saved.upload.id]);
    assert.equal(safeUploadName("a/b\\c<>.mp4"), "c_.mp4");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
