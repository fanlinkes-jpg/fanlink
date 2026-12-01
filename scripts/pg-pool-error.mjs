// @ts-check
/**
 * Evita que un error idle del pool (p. ej. 57P01 al recrear Postgres)
 * se convierta en uncaughtException y tire el proceso. El log no lleva secretos.
 */

/**
 * @param {string} text
 * @returns {string}
 */
export function redactPoolErrorText(text) {
  return String(text)
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[omitido]")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
    .replace(/(password|passwd|secret|token)([=: ]\s*)\S+/gi, "$1$2[omitido]");
}

/**
 * @param {unknown} err
 * @returns {string}
 */
export function formatPoolError(err) {
  const code =
    err && typeof err === "object" && "code" in err && err.code != null
      ? String(err.code)
      : "";
  const raw = err instanceof Error ? err.message : String(err);
  const message = redactPoolErrorText(raw).slice(0, 200);
  return code ? `code=${code} message=${message}` : `message=${message}`;
}

/**
 * @template {{ on: (event: "error", fn: (err: Error) => void) => unknown }} T
 * @param {T} pool
 * @returns {T}
 */
export function attachPoolErrorHandler(pool) {
  pool.on("error", (err) => {
    console.error(`[db] pool error ${formatPoolError(err)}`);
  });
  return pool;
}
