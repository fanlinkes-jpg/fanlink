import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CHANGE_CREATOR_CONFIRM,
  lockedMassCreator,
  massAudienceOrVaultDirty,
  massCreatorRailHint,
  massFanListsQueryKey,
  resetMassForCreatorChange,
  resolveMassCreator,
} from "./creator.ts";
import { emptyWizard } from "./wizard.ts";

const creators = [{ id: "a" }, { id: "b" }, { id: "c" }];

test("la creadora del masivo es la seleccionada en la columna izquierda", () => {
  assert.equal(resolveMassCreator({ sharedId: "b", creators }), "b");
  assert.equal(resolveMassCreator({ sharedId: "c", creators }), "c");
});

test("con «Todas», sin selección o una creadora desconocida, usa la primera", () => {
  assert.equal(resolveMassCreator({ sharedId: "all", creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: "", creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: null, creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: "zzz", creators }), "a");
  assert.equal(resolveMassCreator({ sharedId: "b", creators: [] }), "");
});

test("un masivo duplicado o con atajo conserva su creadora; si ya no existe, la de la columna", () => {
  assert.equal(resolveMassCreator({ sharedId: "a", creators, forcedId: "c" }), "c");
  assert.equal(resolveMassCreator({ sharedId: "b", creators, forcedId: "ya-no-existe" }), "b");
});

test("el editor tiene el chip de creadora estilo Vault Pro en la cabecera", () => {
  const source = readFileSync(new URL("../../features/mass-editor.tsx", import.meta.url), "utf8");
  const picker = readFileSync(new URL("../../components/creator-chip-picker.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("CreatorChipPicker"));
  assert.ok(source.includes("chooseCreator"));
  assert.ok(source.includes("setSharedCreator"));
  assert.ok(source.includes("dismissCreatorChange"));
  assert.ok(picker.includes('aria-label="Creadora"'));
  assert.ok(picker.includes("rounded-full"));
  assert.ok(source.includes("resolveMassCreator("));
});

test("al abrir se fija la creadora inicial; lockedMassCreator conserva la ya fijada", () => {
  const opened = lockedMassCreator({ sharedId: "a", creators });
  assert.equal(opened, "a");
  assert.equal(lockedMassCreator({ sharedId: "b", creators, alreadyLocked: opened }), "a");
  assert.equal(lockedMassCreator({ sharedId: "b", creators, forcedId: "c", alreadyLocked: null }), "c");
});

test("el aviso de la columna izquierda no aparece si ya hay creadora fijada", () => {
  assert.equal(massCreatorRailHint(null), "(la de la columna izquierda)");
  assert.equal(massCreatorRailHint(undefined), "(la de la columna izquierda)");
  assert.equal(massCreatorRailHint(""), "(la de la columna izquierda)");
  assert.equal(massCreatorRailHint("a"), null);
});

test("el editor muestra Creadora en Revisar y pide confirmación si hay audiencia o medios", () => {
  const source = readFileSync(new URL("../../features/mass-editor.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("lockedMassCreator("));
  assert.ok(source.includes("CHANGE_CREATOR_CONFIRM"));
  assert.ok(source.includes("resetMassForCreatorChange"));
  assert.ok(source.includes('data-testid="mass-review-creator"'));
  const page = readFileSync(new URL("../../features/mass-messages-page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes('data-testid="mass-confirm-creator"'));
  assert.match(page, /Creadora:/);
});

test("las listas van con una query key que incluye el creatorId", () => {
  assert.deepEqual(massFanListsQueryKey("abc"), ["mass-fan-lists", "abc"]);
});

test("un borrador a medias se considera sucio y al resetear se quitan listas, todos y medios", () => {
  const clean = emptyWizard();
  assert.equal(massAudienceOrVaultDirty(clean), false);
  assert.equal(massAudienceOrVaultDirty({ ...clean, audience: { ...clean.audience, all: true } }), true);
  assert.equal(massAudienceOrVaultDirty({ ...clean, audience: { ...clean.audience, include: ["of:fans"] } }), true);
  assert.equal(massAudienceOrVaultDirty({ ...clean, audience: { ...clean.audience, exclude: ["of:following"] } }), true);
  const withMedia = { ...clean, messages: [{ ...clean.messages[0]!, vaultIds: ["v1"], ppvVaultIds: ["v1"], prices: { low: 500 } }] };
  assert.equal(massAudienceOrVaultDirty(withMedia), true);
  assert.equal(massAudienceOrVaultDirty({ ...clean, messages: [{ ...clean.messages[0]!, prices: { whale: 900 } }] }), true);
  assert.equal(massAudienceOrVaultDirty({ ...clean, messages: [{ ...clean.messages[0]!, ppvVaultIds: ["v2"] }] }), true);
  const reset = resetMassForCreatorChange({
    ...withMedia,
    audience: { ...clean.audience, all: true, include: ["of:fans"], exclude: ["of:following"] },
  });
  assert.equal(reset.audience.all, false);
  assert.deepEqual(reset.audience.include, []);
  assert.deepEqual(reset.audience.exclude, []);
  assert.deepEqual(reset.messages[0]?.vaultIds, []);
  assert.deepEqual(reset.messages[0]?.ppvVaultIds, []);
  assert.deepEqual(reset.messages[0]?.prices, {});
  assert.equal(reset.messages[0]?.body, withMedia.messages[0]?.body);
  assert.equal(CHANGE_CREATOR_CONFIRM.includes("precios"), true);
});

test("las pestañas de Mensajes inteligentes usan el chip compartido y promoción no tiene columna interna", () => {
  const files = [
    "../../features/mass-editor.tsx",
    "../../features/mass-messages-page.tsx",
    "../../features/vault-pro/vault-pro-page.tsx",
    "../../features/profile-promotions-page.tsx",
    "../../features/growth-pages.tsx",
    "../../features/trial-links-page.tsx",
    "../../features/auto-follow-page.tsx",
  ];
  for (const rel of files) {
    const source = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.ok(source.includes("CreatorChipPicker"), rel);
  }
  const promo = readFileSync(new URL("../../features/profile-promotions-page.tsx", import.meta.url), "utf8");
  assert.equal(promo.includes("Todas las creadoras"), false);
  const shell = readFileSync(new URL("../../components/app-shell.tsx", import.meta.url), "utf8");
  assert.equal(shell.includes("useMassEditorOpen"), false);
  assert.ok(shell.includes("showsCreatorRail(path)"));
});
