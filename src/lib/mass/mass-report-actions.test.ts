/** Botones del informe de masivos: «Anular envío» aparece en un masivo enviado con ids de OnlyFans. Sin red. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MassReportActions as Actions } from "../../features/mass-report-actions.tsx";

const require = createRequire(import.meta.url);
const ts = require("typescript") as typeof import("typescript");
const root = path.resolve(import.meta.dirname, "../../..");

const noop = () => undefined;

test("«Anular envío» aparece en un masivo enviado con mensajes anulables, junto a Duplicar", async () => {
  const MassReportActions = await loadActions();
  const html = renderToStaticMarkup(createElement(MassReportActions, { row: { source: "masivo", status: "enviado", anulables: 3 }, onCancel: noop, onUnsend: noop, onDuplicate: noop }));
  assert.match(html, />Anular envío</);
  assert.match(html, />Duplicar</);
  assert.doesNotMatch(html, />Cancelar</);
});

test("mientras se envía salen Cancelar y Anular envío; sin enviados con id no sale Anular", async () => {
  const MassReportActions = await loadActions();
  const sending = renderToStaticMarkup(createElement(MassReportActions, { row: { source: "masivo", status: "enviando", anulables: 1 }, onCancel: noop, onUnsend: noop, onDuplicate: noop }));
  assert.match(sending, />Cancelar</);
  assert.match(sending, />Anular envío</);
  const none = renderToStaticMarkup(createElement(MassReportActions, { row: { source: "masivo", status: "enviado", anulables: 0 }, onCancel: noop, onUnsend: noop, onDuplicate: noop }));
  assert.doesNotMatch(none, /Anular envío/);
  const auto = renderToStaticMarkup(createElement(MassReportActions, { row: { source: "automatico", status: "guardado", anulables: 2 }, onCancel: noop, onUnsend: noop, onDuplicate: noop }));
  assert.doesNotMatch(auto, /Anular envío/);
});

// node:test no transforma JSX: se transpila el componente y se renderiza de verdad.
async function loadActions(): Promise<typeof Actions> {
  const sourcePath = path.join(root, "src/features/mass-report-actions.tsx");
  const reportUrl = pathToFileURL(path.join(root, "src/lib/mass/report.ts")).href;
  const transpiled = ts.transpileModule(readFileSync(sourcePath, "utf8"), {
    fileName: sourcePath,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
    .replace(/from\s+["']@\/lib\/mass\/report["']/, `from ${JSON.stringify(reportUrl)}`)
    .replace(/import\s+\{\s*Button\s*\}\s+from\s+["']@\/components\/ui["'];?/, "import { createElement as h } from \"react\"; function Button(props) { return h(\"button\", { type: \"button\" }, props.children); }");
  const cache = path.join(root, "node_modules/.cache");
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(path.join(cache, "mass-report-actions-"));
  const file = path.join(dir, "actions.mjs");
  writeFileSync(file, transpiled);
  try {
    const loaded = await import(pathToFileURL(file).href) as { MassReportActions: typeof Actions };
    return loaded.MassReportActions;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
