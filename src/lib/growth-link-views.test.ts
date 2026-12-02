import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GROWTH_VIEWS, growthViewForTab } from "./growth-link-views.ts";
import { FUNCTION_TABS } from "./nav-config.ts";
import { filterLinks, parseCampaign, parseTrial } from "./trial-links.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const labels = (kind: "trial" | "campaign") => GROWTH_VIEWS[kind].columns.map((column) => column.label);

test("prueba gratuita y seguimiento tienen cada una su título, su botón y su fuente de datos", () => {
  const trial = GROWTH_VIEWS.trial;
  const tracking = GROWTH_VIEWS.campaign;
  assert.equal(trial.title, "Enlaces de prueba gratuita");
  assert.equal(tracking.title, "Enlaces de seguimiento");
  assert.equal(trial.createLabel, "Crear enlace de prueba gratuita");
  assert.equal(tracking.createLabel, "Crear enlace de seguimiento");
  assert.equal(trial.source, "/api2/v2/trials");
  assert.equal(tracking.source, "/api2/v2/campaigns");
  assert.notEqual(trial.title, tracking.title);
  assert.notEqual(trial.createLabel, tracking.createLabel);
  for (const view of [trial, tracking]) assert.match(view.unverified, /sin probar contra OnlyFans/);
});

test("las columnas de cada pantalla son las suyas", () => {
  assert.deepEqual(labels("trial"), ["Enlace", "Fecha creación", "Reclamos", "Gasto/reclamo", "Coste promo", "Ganancias", "Acciones"]);
  assert.deepEqual(labels("campaign"), ["Enlace", "Fecha creación", "Clics", "Suscriptores", "Ganancias", "Acciones"]);
  assert.ok(!labels("campaign").some((label) => /Reclamos|Gasto\/reclamo|Coste promo/.test(label)));
  assert.ok(!labels("trial").some((label) => /Clics|Suscriptores/.test(label)));
});

test("cada pestaña de Funciones inteligentes monta su pantalla y el menú usa el mismo título", () => {
  assert.equal(growthViewForTab("prueba")?.kind, "trial");
  assert.equal(growthViewForTab("enlaces")?.kind, "campaign");
  for (const view of Object.values(GROWTH_VIEWS)) {
    assert.equal(FUNCTION_TABS.find((tab) => tab.id === view.tab)?.label, view.title);
  }
  const page = read("../features/smart-functions-page.tsx");
  assert.match(page, /case "prueba":\s*return <TrialLinksPage kind="trial" \/>/);
  assert.match(page, /case "enlaces":\s*return <TrialLinksPage kind="campaign" \/>/);
});

test("la pantalla pinta el título y las columnas de su configuración, sin mezclar tipos", () => {
  const page = read("../features/trial-links-page.tsx");
  assert.ok(page.includes("{config.title}"));
  assert.ok(page.includes("{config.createLabel}"));
  assert.ok(page.includes("config.columns.map"));
  assert.ok(!page.includes(">Enlaces de prueba gratuita<"), "el título no va fijo");
  assert.ok(!page.includes("Tipo de enlace"), "ya no hay selector que mezcle los dos tipos");
  assert.ok(page.includes("link.kind === kind"));
});

test("cada pantalla solo lista enlaces de su tipo", () => {
  const trial = parseTrial({ id: 1, trialLinkName: "Prueba", subscribeDays: 7 }, "yo");
  const tracking = parseCampaign({ id: 2, campaignName: "Reddit", campaignCode: "ab12" }, "yo");
  assert.ok(trial && tracking);
  const base = { query: "", source: "", tag: "", createdFrom: null, createdTo: null, showDisabled: true };
  assert.deepEqual(filterLinks([trial, tracking], { ...base, kind: "trial" }).map((link) => link.kind), ["trial"]);
  assert.deepEqual(filterLinks([trial, tracking], { ...base, kind: "campaign" }).map((link) => link.kind), ["campaign"]);
});
