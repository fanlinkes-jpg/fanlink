import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Causa del 404 de /assets/styles-<hash>.css: Vite construye el CSS dos veces,
 * una en el entorno client (la copia que se sirve) y otra en el ssr (que no se
 * sirve). El HTML del SSR enlaza `styles.css?url`, o sea el nombre de la copia
 * SSR, cuyo hash es otro (en 97b8fa6: SSR styles-D0UbBVdl, cliente styles-B40cyiRo).
 * Este paso corre tras `vite build`: cambia en el servidor cada referencia a un
 * CSS que no existe por el del cliente con el mismo nombre, y falla si no puede.
 */
const REF = /\/assets\/([A-Za-z0-9_.-]+?)-([A-Za-z0-9_-]{8})\.css/g;

export function outputLayout(root) {
  const nodeServer = { assets: join(root, ".output", "public", "assets"), server: join(root, ".output", "server") };
  const vercel = { assets: join(root, ".vercel", "output", "static", "assets"), server: join(root, ".vercel", "output", "functions") };
  for (const layout of [nodeServer, vercel]) if (existsSync(layout.assets) && existsSync(layout.server)) return layout;
  return null;
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, files);
    else if (/\.(mjs|js|cjs|json)$/.test(name)) files.push(full);
  }
  return files;
}

export function alignCssAssets(layout) {
  const served = new Set(readdirSync(layout.assets).filter((name) => name.endsWith(".css")));
  const rewritten = [];
  const missing = new Set();
  for (const file of walk(layout.server)) {
    const text = readFileSync(file, "utf8");
    let changed = false;
    const next = text.replace(REF, (whole, prefix, hash) => {
      const name = `${prefix}-${hash}.css`;
      if (served.has(name)) return whole;
      const same = [...served].filter((candidate) => candidate.startsWith(`${prefix}-`) && /^[A-Za-z0-9_-]{8}\.css$/.test(candidate.slice(prefix.length + 1)));
      if (same.length !== 1) {
        missing.add(name);
        return whole;
      }
      changed = true;
      rewritten.push({ from: name, to: same[0], file });
      return `/assets/${same[0]}`;
    });
    if (changed) writeFileSync(file, next);
  }
  return { rewritten, missing: [...missing] };
}

export function runCssAlign(root = process.cwd(), log = console.log) {
  const layout = outputLayout(root);
  if (!layout) {
    log("[css-assets] no hay salida de build (.output o .vercel/output)");
    return 1;
  }
  const { rewritten, missing } = alignCssAssets(layout);
  const pairs = new Set(rewritten.map((item) => `${item.from} -> ${item.to}`));
  for (const pair of pairs) log(`[css-assets] ${pair} en ${rewritten.filter((item) => `${item.from} -> ${item.to}` === pair).length} fichero(s)`);
  if (missing.length) {
    log(`[css-assets] ERROR: el servidor enlaza CSS que no se sirve y no hay uno equivalente: ${missing.join(", ")}`);
    return 1;
  }
  log("[css-assets] ok: todo CSS enlazado por el servidor existe en el cliente");
  return 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exit(runCssAlign());
}
