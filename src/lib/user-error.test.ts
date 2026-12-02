import assert from "node:assert/strict";
import { test } from "node:test";
import { invariant } from "@tanstack/router-core";
import { canAutoRetryError, clearErrorRetries, consumeErrorRetry, ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS, errorRetryCount, friendlyError, isTransientError, logSafeError, MAX_ERROR_RETRIES, retryDelayMs, SERVER_RESTART_MESSAGE, WORKSPACE_POLL_BASE_MS, workspacePollMs } from "./user-error.ts";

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

test("un «502» o un «content-type» en un mensaje de negocio no se tratan como reinicio", () => {
  for (const raw of ["factura 502 del mes", "Campaña 502 enviada", "content-type no permitido", "Unexpected token in expression", "la invariante del contrato"]) {
    assert.equal(isTransientError(new Error(raw)), false, raw);
    assert.equal(friendlyError(new Error(raw), "x"), raw, raw);
  }
  assert.equal(isTransientError(new Error("status code 503")), true);
  assert.equal(isTransientError(new Error("Error: 504")), true);
});

test("la espera de reintento crece y tiene tope; el sondeo del workspace también", () => {
  assert.equal(retryDelayMs(0, ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS), 3_000);
  assert.equal(retryDelayMs(1, ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS), 6_000);
  assert.equal(retryDelayMs(2, ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS), 9_000);
  assert.equal(retryDelayMs(20, ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS), ERROR_RETRY_CAP_MS);
  assert.equal(MAX_ERROR_RETRIES, 5);
  assert.equal(workspacePollMs(0), WORKSPACE_POLL_BASE_MS);
  assert.equal(workspacePollMs(1), 8_000);
  assert.equal(workspacePollMs(2), 12_000);
  assert.equal(workspacePollMs(20), 30_000);
});

test("el registro seguro del error quita URLs, tokens y secretos y conserva el nombre", () => {
  const text = logSafeError(new Error("Invariant failed at https://crm.example/api?token=super-secret-value-1234567890 cookie=abc"));
  assert.match(text, /^Error: Invariant failed/);
  assert.doesNotMatch(text, /crm\.example|super-secret|cookie=abc/i);
  assert.match(text, /<url>/);
});

test("logSafeError del cliente también oculta sessionid, apiKey, user-id, x-bc y auth_id", () => {
  const text = logSafeError(new Error("fallo sessionid=s1 apiKey: k1 user-id: 4242 x-bc=abc99 auth_id: 777"));
  assert.match(text, /^Error: fallo /);
  assert.doesNotMatch(text, /s1|k1|4242|abc99|\b777\b/);
});

test("el tope de reintentos sobrevive a un reset() que desmonta el componente; se pone a 0 al cargar bien", () => {
  clearErrorRetries();
  assert.equal(errorRetryCount(), 0);
  // Simula 5 auto-reintentos, cada uno con remonte (el recuento vive en el módulo / sessionStorage).
  for (let i = 0; i < MAX_ERROR_RETRIES; i += 1) {
    assert.equal(canAutoRetryError(), true, `intento ${i}`);
    assert.equal(retryDelayMs(errorRetryCount(), ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS) >= ERROR_RETRY_BASE_MS, true);
    assert.equal(consumeErrorRetry(), true, `consume ${i}`);
  }
  assert.equal(errorRetryCount(), MAX_ERROR_RETRIES);
  assert.equal(canAutoRetryError(), false);
  assert.equal(consumeErrorRetry(), false, "un 6.º reintento (o un remonte) no arranca otro ciclo");
  // Tras un remonte el recuento sigue en el tope: no vuelve a 0.
  assert.equal(errorRetryCount(), MAX_ERROR_RETRIES);
  clearErrorRetries();
  assert.equal(errorRetryCount(), 0);
  assert.equal(canAutoRetryError(), true);
  assert.equal(consumeErrorRetry(), true);
  clearErrorRetries();
});
