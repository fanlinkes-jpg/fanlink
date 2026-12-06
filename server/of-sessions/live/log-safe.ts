import { createHash } from "node:crypto";

export { errorLogText, logSafeText, urlLogShape } from "../../../src/lib/log-safe-text.ts";

/** Marca corta y estable de un identificador para el log: sirve para comparar entre líneas, no para recuperar el valor. */
export function logMark(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}
