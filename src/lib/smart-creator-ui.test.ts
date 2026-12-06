import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolveInboxCreator, showsCreatorRail } from "./inbox-scope.ts";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const creators = [{ id: "jose" }, { id: "allison" }];

test("Mensajes inteligentes mantiene la columna izquierda de Creadoras y no la de Informes u otras secciones", () => {
  assert.equal(showsCreatorRail("/funciones"), true);
  assert.equal(showsCreatorRail("/mensajes"), true);
  assert.equal(showsCreatorRail("/notificaciones"), true);
  assert.equal(showsCreatorRail("/"), false);
  assert.equal(showsCreatorRail("/administrar"), false);
});

test("la creadora de la columna izquierda sigue mandando en Mensajes inteligentes", () => {
  const chosen = resolveInboxCreator({ requested: "allison", creators, remembered: "jose" });
  assert.equal(chosen, "allison");
  assert.equal(resolveInboxCreator({ requested: "all", creators, remembered: chosen }), "allison");
  const hook = read("../features/smart-lists-panel.tsx");
  assert.ok(hook.includes("resolveInboxCreator("));
  assert.ok(hook.includes("readInboxCreator("));
  assert.ok(hook.includes("writeInboxCreator("));
  assert.equal(hook.includes('aria-label="Creadora"'), false);
});

test("Listas, automáticos y enlaces ya no tienen desplegable de modelos", () => {
  const lists = read("../features/smart-lists-panel.tsx");
  const autos = read("../features/auto-messages-tab.tsx");
  const links = read("../features/trial-links-page.tsx");
  assert.equal(lists.includes('aria-label="Creadora"'), false);
  assert.equal(autos.includes('aria-label="Creadora"'), false);
  assert.equal(links.includes('aria-label="Creadora"'), false);
  assert.equal(/<select[\s\S]*aria-label="Creadora"/i.test(links), false);
  assert.match(lists, /Creadora:/);
  assert.match(autos, /Creadora:/);
});

test("Vault Pro recupera su selector y, con «Todas», avisa antes de abrir la primera creadora", () => {
  const vault = read("../features/vault-pro/vault-pro-page.tsx");
  assert.equal(vault.includes("function CreatorPicker"), true);
  assert.equal(vault.includes("<CreatorPicker"), true);
  assert.equal(vault.includes("options[0]"), false);
  assert.match(vault, /La columna izquierda está en «Todas»\. Elige una creadora antes de abrir su bóveda\./);
});

test("Promoción ya no duplica la columna de creadoras; la selección de la izquierda manda", () => {
  const promo = read("../features/profile-promotions-page.tsx");
  assert.equal(promo.includes("<aside"), false);
  assert.equal(promo.includes('aria-label="Buscar creadora"'), false);
  assert.equal(promo.includes("useCreatorNoticeBadges"), false);
  assert.ok(promo.includes("sharedId"));
  assert.match(promo, /Creadora:/);
});
