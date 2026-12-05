import assert from "node:assert/strict";
import test from "node:test";
import { readFanChoice, writeFanChoice, mediaBlurred, readComposerLanguage, readSfw, readTranslateAuto, readTranslateMode, writeComposerLanguage, writeSfw, writeTranslateAuto, writeTranslateMode } from "./ui-prefs.ts";

function memory() {
  const box = new Map<string, string>();
  return {
    getItem: (key: string) => box.get(key) ?? null,
    setItem: (key: string, value: string) => {
      box.set(key, value);
    },
  };
}

test("SFW difumina y se destapa al revelar", () => {
  assert.equal(mediaBlurred(true, false), true);
  assert.equal(mediaBlurred(true, true), false);
  assert.equal(mediaBlurred(false, false), false);
  assert.equal(mediaBlurred(false, true), false);
});

test("el idioma de arriba y el del compositor es el mismo, y SFW es por usuario", () => {
  const storage = memory();
  writeComposerLanguage(storage, "dev-user", "en");
  const header = readComposerLanguage(storage, "dev-user");
  const composer = readComposerLanguage(storage, "dev-user");
  assert.equal(header, "en");
  assert.equal(composer, header);
  assert.equal(readComposerLanguage(storage, "otra"), "es");
  writeSfw(storage, "dev-user", true);
  assert.equal(readSfw(storage, "dev-user"), true);
  assert.equal(readSfw(storage, "otra"), false);
  writeSfw(storage, "dev-user", false);
  assert.equal(readSfw(storage, "dev-user"), false);
});

test("el idioma admite la lista amplia, y la traducción automática y su modo son por usuario", () => {
  const storage = memory();
  for (const id of ["es", "en", "pt", "de", "fr", "zh-Hant", "ja"] as const) {
    writeComposerLanguage(storage, "u1", id);
    assert.equal(readComposerLanguage(storage, "u1"), id);
  }
  storage.setItem("fanlink.ui.u1.language", "klingon");
  assert.equal(readComposerLanguage(storage, "u1"), "es");
  assert.equal(readTranslateAuto(storage, "u1"), false);
  writeTranslateAuto(storage, "u1", true);
  assert.equal(readTranslateAuto(storage, "u1"), true);
  assert.equal(readTranslateAuto(storage, "u2"), false);
  assert.equal(readTranslateMode(storage, "u1"), "below");
  writeTranslateMode(storage, "u1", "replace");
  assert.equal(readTranslateMode(storage, "u1"), "replace");
  assert.equal(readTranslateMode(storage, "u2"), "below");
});

test("el idioma al que se traduce lo que escribo se define arriba, es por usuario y por defecto es el detectado", () => {
  const storage = memory();
  assert.equal(readFanChoice(storage, "u1"), "auto");
  writeFanChoice(storage, "u1", "en");
  assert.equal(readFanChoice(storage, "u1"), "en");
  assert.equal(readFanChoice(storage, "u2"), "auto");
  writeFanChoice(storage, "u1", "auto");
  assert.equal(readFanChoice(storage, "u1"), "auto");
  storage.setItem("fanlink.ui.u1.translate.fan", "klingon");
  assert.equal(readFanChoice(storage, "u1"), "auto", "un valor raro vuelve a auto");
});
