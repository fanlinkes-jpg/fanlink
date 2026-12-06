import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkspaceAccessError } from "../../../src/lib/access-policy.ts";
import { readChatVaultView, vaultReadAccessError, type VaultReadDeps } from "../sync/vault-read.ts";

test("el chat sigue exigiendo el permiso de mensajes", () => {
  assert.equal(vaultReadAccessError({ role: "owner", perms: [] }), null);
  assert.equal(vaultReadAccessError({ role: "member", perms: ["mensajes"] }), null);
  assert.match(vaultReadAccessError({ role: "member", perms: ["vault"] }) ?? "", /permiso para escribir/);
  assert.match(vaultReadAccessError({ role: "member", perms: ["campanas"] }) ?? "", /permiso para escribir/);
});

test("desde el masivo se acepta el permiso de bóveda o el de masivos, con un error claro", () => {
  assert.equal(vaultReadAccessError({ role: "member", perms: ["vault"] }, "masivo"), null);
  assert.equal(vaultReadAccessError({ role: "member", perms: ["campanas"] }, "masivo"), null);
  assert.equal(vaultReadAccessError({ role: "member", perms: ["mensajes"] }, "masivo"), null);
  assert.match(vaultReadAccessError({ role: "member", perms: [] }, "masivo") ?? "", /permiso de bóveda o el de masivos/);
});

// ── L4: readChatVaultView de verdad (sin OnlyFans): el permiso del masivo no salta la asignación de creadoras ──

function vaultDeps(access: VaultReadDeps["access"], seen: { accounts: number }): VaultReadDeps {
  return {
    fetch: (async () => { throw new Error("no debe llamar a OnlyFans"); }) as typeof fetch,
    sql: { async query(): Promise<never> { throw new Error("no debe leer la base"); } },
    sessions: {
      async listAccounts() { seen.accounts += 1; return []; },
      async readStorageState() { throw new Error("no debe leer la sesión"); },
      async borrowProfile() { throw new Error("no debe abrir el navegador"); },
    } as unknown as VaultReadDeps["sessions"],
    access,
  };
}

test("readChatVaultView con purpose masivo rechaza a un chatter de otra creadora antes de tocar la sesión", async () => {
  for (const perms of [["vault"], ["campanas"], ["mensajes", "vault", "campanas"]]) {
    const seen = { accounts: 0 };
    const chatter = { role: "member" as const, perms, creatorIds: ["c-alba"] };
    await assert.rejects(
      () => readChatVaultView({ creatorId: "c-tercera", threadKey: "", purpose: "masivo" }, vaultDeps(chatter, seen)),
      (error: unknown) => error instanceof WorkspaceAccessError && /no está asignada/.test(error.message),
    );
    assert.equal(seen.accounts, 0, `con ${perms.join("+")} no lista cuentas`);
    // Su propia creadora sí pasa el control (aquí sin sesión: «Sin sesión»).
    const own = await readChatVaultView({ creatorId: "c-alba", threadKey: "", purpose: "masivo" }, vaultDeps(chatter, seen));
    assert.equal(own.reason, "Sin sesión");
    assert.equal(seen.accounts, 1);
  }
  // Sin lista de asignadas, un miembro no entra; la dueña sí.
  const seen = { accounts: 0 };
  await assert.rejects(() => readChatVaultView({ creatorId: "c-alba", purpose: "masivo" }, vaultDeps({ role: "member", perms: ["vault"] }, seen)), WorkspaceAccessError);
  assert.equal(seen.accounts, 0);
  const owner = await readChatVaultView({ creatorId: "c-tercera", purpose: "masivo" }, vaultDeps({ role: "owner", perms: [] }, seen));
  assert.equal(owner.reason, "Sin sesión");
  // El chat igual: un chatter con «mensajes» tampoco abre otra creadora.
  await assert.rejects(
    () => readChatVaultView({ creatorId: "c-tercera", threadKey: "t" }, vaultDeps({ role: "member", perms: ["mensajes"], creatorIds: ["c-alba"] }, seen)),
    WorkspaceAccessError,
  );
});
