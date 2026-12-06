import { test } from "node:test";
import assert from "node:assert/strict";
import { syncBrowserCookies } from "../sessions/cookie-sync.ts";
import type { StorageCookie, StorageStateFile } from "../sessions/storage-state.ts";

const cookie = (name: string, value: string, domain = ".onlyfans.com"): StorageCookie => ({ name, value, domain, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" });
const stored: StorageStateFile = {
  cookies: [cookie("auth_id", "42"), cookie("sess", "vieja"), cookie("fp", "f1"), cookie("otra", "x", ".example.com")],
  origins: [{ origin: "https://onlyfans.com", localStorage: [{ name: "bcTokenSha", value: "bc" }] }],
};

test("la sess rotada en la pestaña pasa a las lecturas api2", () => {
  const result = syncBrowserCookies(stored, [cookie("auth_id", "42"), cookie("sess", "nueva"), cookie("fp", "f1")], 0);
  assert.equal(result.kind, "cambiadas");
  if (result.kind !== "cambiadas") return;
  assert.deepEqual(result.names, ["sess"]);
  assert.equal(result.state.cookies.find((item) => item.name === "sess")?.value, "nueva");
  assert.equal(result.state.cookies.find((item) => item.name === "otra")?.value, "x");
  assert.deepEqual(result.state.origins, stored.origins, "x-bc (bcTokenSha) no cambia");
});

test("sin cambios, una pestaña sin sesión o de otra cuenta no tocan el JSON", () => {
  assert.equal(syncBrowserCookies(stored, [cookie("auth_id", "42"), cookie("sess", "vieja")], 0).kind, "igual");
  assert.equal(syncBrowserCookies(stored, [cookie("sess", "invitado")], 0).kind, "pestana-sin-sesion");
  assert.equal(syncBrowserCookies(stored, [cookie("auth_id", "42")], 0).kind, "pestana-sin-sesion");
  assert.equal(syncBrowserCookies(stored, [cookie("auth_id", "7"), cookie("sess", "z")], 0).kind, "otra-cuenta");
});
