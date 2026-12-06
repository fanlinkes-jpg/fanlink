import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode, hostOf, vaultAccountProblem, vaultDiag, clearVaultDiag } from "../sync/vault-diag.ts";

test("el diagnóstico de la bóveda no saca la URL firmada y no repite", () => {
  clearVaultDiag();
  const lines: string[] = [];
  vaultDiag("miniatura x", 0, (line) => lines.push(line));
  vaultDiag("miniatura x", 1000, (line) => lines.push(line));
  assert.equal(lines.length, 1);
  const error = new TypeError("fetch failed https://cdn2.onlyfans.com/a.jpg?Policy=SECRETO&Signature=SECRETO");
  (error as { cause?: unknown }).cause = { code: "ECONNRESET" };
  assert.equal(errorCode(error), "TypeError:ECONNRESET");
  assert.equal(hostOf("https://cdn2.onlyfans.com/a.jpg?Signature=SECRETO"), "cdn2.onlyfans.com");
  assert.equal(vaultAccountProblem({ status: "expired", hasStorageState: true, sessionRejected: true }), "estado=expired session_rejected=si");
  assert.equal(vaultAccountProblem({ status: "active", hasStorageState: true }), null);
  assert.equal(vaultAccountProblem(undefined), "sin-cuenta");
});
