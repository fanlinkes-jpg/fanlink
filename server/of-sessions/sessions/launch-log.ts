/** Quita credenciales de URLs y el valor de --proxy-server. */
export function redactLaunchText(text: string): string {
  return text
    .replace(/--proxy-server=\S+/g, "--proxy-server=***")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
    .replace(/(password|passwd|token|cookie|authorization)([=:]\s*)\S+/gi, "$1$2***");
}

/**
 * Lo útil del error de Playwright al lanzar: la primera línea y lo que Chrome
 * escribió en stderr (`[err]`, salida y código). Sin la línea `<launching>`
 * (lleva todos los argumentos) ni credenciales.
 */
export function chromeLaunchErrorSummary(error: unknown, maxLines = 20): string {
  const message = error instanceof Error ? error.message : String(error);
  const lines = [...new Set(message.split("\n").map((line) => line.trim().replace(/^- /, "")).filter(Boolean))];
  const head = lines[0] ?? "error";
  const detail = lines
    .slice(1)
    .filter((line) => !line.includes("<launching>") && /\[err\]|\[out\]|process did exit|<launched>|ProcessSingleton|Timeout/i.test(line))
    .slice(-maxLines)
    .map((line) => (line.length > 400 ? `${line.slice(0, 400)}…` : line));
  return redactLaunchText([head, ...detail].map((line) => `  ${line}`).join("\n"));
}

/** Primera línea del error, sin credenciales, para una línea de log. */
export function launchErrorHeadline(error: unknown, max = 200): string {
  const message = error instanceof Error ? error.message : String(error);
  const head = redactLaunchText((message.split("\n")[0] ?? "error").trim());
  return head.length > max ? `${head.slice(0, max)}…` : head;
}

/**
 * Nombres de los flags de la línea `<launching>`, sin valores
 * (`--proxy-server=…` → `--proxy-server`). Ni rutas ni proxy.
 */
export function launchFlagNames(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const line = message.split("\n").find((entry) => entry.includes("<launching>"));
  if (!line) return "desconocidos";
  const names = line
    .split(/\s+/)
    .filter((token) => token.startsWith("--"))
    .map((token) => token.split("=")[0]);
  return [...new Set(names)].join(" ") || "ninguno";
}
