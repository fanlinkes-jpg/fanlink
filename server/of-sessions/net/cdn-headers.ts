/**
 * Cabeceras de las peticiones de Node al CDN de OnlyFans, alineadas con las que manda el Chrome real.
 *
 * REGLA DEL DUEÑO: el User-Agent y la huella no se cambian. `sec-ch-ua*` y `accept-language` NO se inventan ni se fijan:
 * solo se copian de lo que el Chrome real ya mandó en una petición de imagen o medio a OnlyFans/CDN
 * (`observeChromeHeaders`, pasivo: no cambia nada del navegador). Mientras no se haya visto ninguna, no se añaden
 * (undici pondrá su `accept-language: *`; no se puede quitar y queda documentado en DEPLOY.md).
 *
 * Lo que sí se fija, porque no es huella sino comportamiento de la petición:
 * - `sec-fetch-dest/mode/site` de recurso (`no-cors`; el `fetch` debe llevar además `mode: "no-cors"`, porque undici
 *   si no lo pisa con `cors`), sin `Origin` (un GET de <img>/<video> no lo manda).
 * - Imagen: `accept-encoding: gzip, deflate, br` y `zstd` solo si este Node lo decodifica (ver imageAcceptEncoding).
 * - Vídeo: `accept` genérico, `accept-encoding: identity` y el Range que ya pone el lector (acotado a 2 MiB: no `bytes=0-`).
 * Sin probar contra OnlyFans.
 */
import { createRequire } from "node:module";
import type { BrowserContext } from "playwright";

const nodeZlib = createRequire(import.meta.url)("node:zlib") as { createZstdDecompress?: unknown };

/**
 * `zstd` solo se anuncia si este Node sabe decodificarlo (zlib.createZstdDecompress: Node >= 22.15 / 23.8). El CI y `engines` parten de
 * Node 22.13, donde no existe: ahí se anuncia solo `gzip, deflate, br`, porque un cuerpo zstd sin decodificar llegaría como bytes basura.
 */
export function imageAcceptEncoding(zstd: boolean = typeof nodeZlib.createZstdDecompress === "function"): string {
  return zstd ? "gzip, deflate, br, zstd" : "gzip, deflate, br";
}

/** Pone una cabecera quitando cualquier otra con el mismo nombre en otra capitalización (si no, undici las junta: «identity, identity»). */
function setHeader(out: Record<string, string>, name: string, value: string): void {
  for (const key of Object.keys(out)) if (key.toLowerCase() === name) delete out[key];
  out[name] = value;
}

/** Lo único que se copia del Chrome real. */
export const COPIED_HEADER_NAMES = ["accept-language", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform"] as const;
export type CopiedHeaderName = (typeof COPIED_HEADER_NAMES)[number];

const copied = new Map<CopiedHeaderName, string>();
const PRINTABLE = /^[\x20-\x7e]{1,300}$/;

/** Guarda, de las cabeceras reales de una petición del Chrome, solo las permitidas y con forma de cabecera. */
export function rememberChromeHeaders(headers: Record<string, string>): number {
  let kept = 0;
  for (const [rawName, value] of Object.entries(headers)) {
    const name = rawName.toLowerCase() as CopiedHeaderName;
    if (!COPIED_HEADER_NAMES.includes(name) || typeof value !== "string" || !PRINTABLE.test(value)) continue;
    if (copied.get(name) !== value) kept += 1;
    copied.set(name, value);
  }
  return kept;
}

export function copiedChromeHeaders(): Record<string, string> {
  return Object.fromEntries(copied);
}

export function clearCopiedChromeHeaders(): void {
  copied.clear();
}

const OF_HOST = /(^|\.)(onlyfans\.com|cloudfront\.net)$/i;

/** Mira (sin tocar nada) la primera petición real de imagen o medio a OnlyFans/CDN y copia sus cabeceras permitidas. */
export function observeChromeHeaders(context: Pick<BrowserContext, "on">): void {
  let done = false;
  context.on("request", (request) => {
    if (done) return;
    try {
      const type = request.resourceType();
      if (type !== "image" && type !== "media") return;
      if (!OF_HOST.test(new URL(request.url()).hostname)) return;
      done = true;
      void request.allHeaders().then((headers) => {
        const kept = rememberChromeHeaders(headers);
        const names = COPIED_HEADER_NAMES.filter((name) => copied.has(name)).join(",") || "ninguna";
        console.info(`[fanlink:cdn] cabeceras copiadas del Chrome real: nuevas=${kept} presentes=${names}`);
      }).catch(() => {
        done = false;
      });
    } catch {
      // Petición sin URL válida: se ignora.
    }
  });
}

/** Cabeceras de recurso de navegador para el CDN. No toca el UA. `extra` son las copiadas del Chrome real. */
export function cdnResourceHeaders(
  headers: Record<string, string>,
  kind: "image" | "video",
  extra: Record<string, string> = copiedChromeHeaders(),
): Record<string, string> {
  const out: Record<string, string> = { ...headers };
  for (const key of Object.keys(out)) if (key.toLowerCase() === "origin") delete out[key];
  setHeader(out, "sec-fetch-dest", kind);
  setHeader(out, "sec-fetch-mode", "no-cors");
  setHeader(out, "sec-fetch-site", "same-site");
  if (kind === "video") {
    setHeader(out, "accept", "*/*");
    setHeader(out, "accept-encoding", "identity");
  } else {
    setHeader(out, "accept-encoding", imageAcceptEncoding());
  }
  for (const name of COPIED_HEADER_NAMES) {
    const value = extra[name];
    if (value) setHeader(out, name, value);
  }
  return out;
}
