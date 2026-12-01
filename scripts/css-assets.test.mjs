import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alignCssAssets, outputLayout, runCssAlign } from "./css-assets.mjs";

function fixture(serverText) {
  const root = mkdtempSync(join(tmpdir(), "css-assets-"));
  mkdirSync(join(root, ".output", "public", "assets"), { recursive: true });
  mkdirSync(join(root, ".output", "server", "_ssr"), { recursive: true });
  writeFileSync(join(root, ".output", "public", "assets", "styles-B40cyiRo.css"), "a{}");
  writeFileSync(join(root, ".output", "server", "_ssr", "router.mjs"), serverText);
  return root;
}

test("el HTML del SSR enlaza el CSS del cliente aunque el SSR lo construyera con otro hash", () => {
  const root = fixture('const appCss = "/assets/styles-D0UbBVdl.css"; const ok = "/assets/styles-B40cyiRo.css";');
  const logs = [];
  assert.equal(runCssAlign(root, (line) => logs.push(line)), 0);
  const text = readFileSync(join(root, ".output", "server", "_ssr", "router.mjs"), "utf8");
  assert.ok(!text.includes("D0UbBVdl"));
  assert.equal(text.match(/styles-B40cyiRo\.css/g)?.length, 2);
  assert.ok(logs.some((line) => line.includes("styles-D0UbBVdl.css -> styles-B40cyiRo.css")));
});

test("si el servidor enlaza un CSS sin equivalente en el cliente, el paso falla", () => {
  const root = fixture('const x = "/assets/otro-ABCDEFGH.css";');
  const logs = [];
  assert.equal(runCssAlign(root, (line) => logs.push(line)), 1);
  assert.ok(logs.some((line) => line.includes("otro-ABCDEFGH.css")));
  assert.deepEqual(alignCssAssets(outputLayout(root)).rewritten, []);
});

test("sin salida de build falla con un mensaje claro", () => {
  assert.equal(runCssAlign(mkdtempSync(join(tmpdir(), "css-assets-")), () => undefined), 1);
});
