import assert from "node:assert/strict";
import { test } from "node:test";
import { Pool } from "pg";
import {
  attachPoolErrorHandler,
  formatPoolError,
} from "../../scripts/pg-pool-error.mjs";

test("el log del pool no incluye la URL ni la contraseña", () => {
  const err = Object.assign(
    new Error("connect postgres://fanlink:supersecreta@db.example:5432/fanlink failed"),
    { code: "57P01" },
  );
  const line = formatPoolError(err);
  assert.match(line, /code=57P01/);
  assert.doesNotMatch(line, /supersecreta/);
  assert.doesNotMatch(line, /db\.example/);
  assert.match(line, /\[omitido\]/);
});

test("un error del pool se registra y no lanza uncaughtException", async () => {
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => {
    uncaught.push(err);
  };
  process.on("uncaughtException", onUncaught);
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };

  const pool = new Pool({
    connectionString: "postgres://fanlink:supersecreta@127.0.0.1:1/fanlink",
    idleTimeoutMillis: 1,
    connectionTimeoutMillis: 1,
  });
  try {
    attachPoolErrorHandler(pool);
    const err = Object.assign(new Error("terminating connection due to administrator command"), {
      code: "57P01",
    });
    pool.emit("error", err);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(uncaught.length, 0);
    assert.match(logged.join("\n"), /\[db\] pool error/);
    assert.match(logged.join("\n"), /57P01/);
    assert.doesNotMatch(logged.join("\n"), /supersecreta/);
  } finally {
    process.removeListener("uncaughtException", onUncaught);
    console.error = originalError;
    await pool.end();
  }
});
