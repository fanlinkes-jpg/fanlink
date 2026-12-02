import assert from "node:assert/strict";
import { test } from "node:test";
import { invariant } from "@tanstack/router-core";
import { friendlyError, isTransientError, SERVER_RESTART_MESSAGE } from "./user-error.ts";

test("el «Invariant failed» del cliente de server functions (502 sin content-type) no se enseña", () => {
  // Es exactamente lo que lanza serverFnFetcher.getResponse en producción sin Content-Type.
  let caught: unknown;
  try {
    invariant();
  } catch (error) {
    caught = error;
  }
  assert.equal((caught as Error).message, "Invariant failed");
  assert.equal(isTransientError(caught), true);
  assert.equal(friendlyError(caught, "No se ha podido leer."), SERVER_RESTART_MESSAGE);
  assert.doesNotMatch(SERVER_RESTART_MESSAGE, /invariant/i);
});

test("errores de red, proxy y JSON roto se tratan como reinicio; los mensajes en español pasan", () => {
  for (const raw of ["Failed to fetch", "Load failed", "502 Bad Gateway", "<html>502</html>", "Unexpected token '<'", "Invariant failed: expected content-type header to be set"]) {
    assert.equal(friendlyError(new Error(raw), "x"), SERVER_RESTART_MESSAGE, raw);
  }
  assert.equal(friendlyError(new Error("No tienes permiso para esto."), "x"), "No tienes permiso para esto.");
  assert.equal(friendlyError(new Error("Cannot read properties of undefined (reading 'id')"), "No se ha podido guardar."), "No se ha podido guardar.");
  assert.equal(friendlyError(new TypeError("x"), "No se ha podido guardar."), "No se ha podido guardar.");
  assert.equal(friendlyError(undefined, "No se ha podido guardar."), "No se ha podido guardar.");
});
