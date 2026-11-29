import assert from "node:assert/strict";
import { test } from "node:test";
import { messageMenuItems, replyBarTitle, replyQuoteText, replyQuoteWhen } from "./message-actions.ts";

test("el menú del fan tiene las opciones de OnlyFans y deja desactivadas las sin ruta confirmada", () => {
  const items = messageMenuItems({ fromFan: true, liked: false });
  assert.deepEqual(items.map((item) => item.action), ["copy", "like", "reply", "bookmark", "pin", "hide", "report"]);
  assert.equal(items.find((item) => item.action === "copy")?.enabled, true);
  assert.equal(items.find((item) => item.action === "like")?.label, "Me gusta");
  assert.equal(items.find((item) => item.action === "reply")?.enabled, true);
  assert.equal(items.find((item) => item.action === "hide")?.enabled, true);
  assert.equal(items.find((item) => item.action === "hide")?.separatorBefore, true);
  for (const action of ["bookmark", "pin", "report"] as const) {
    const item = items.find((row) => row.action === action);
    assert.equal(item?.enabled, false);
    assert.equal(item?.hint, "Próximamente");
  }
  assert.equal(items.some((item) => item.action === "unsend"), false);
});

test("en un mensaje propio aparece Cancelar envío desactivado y Me gusta se puede quitar", () => {
  const items = messageMenuItems({ fromFan: false, liked: true });
  assert.equal(items.find((item) => item.action === "unlike")?.label, "Quitar me gusta");
  const unsend = items.find((item) => item.action === "unsend");
  assert.equal(unsend?.enabled, false);
  assert.equal(unsend?.hint, "Próximamente");
  assert.equal(unsend?.danger, true);
});

test("la barra de respuesta usa el nombre, Hoy y la hora de Madrid", () => {
  const now = Date.parse("2026-11-29T16:00:00+01:00");
  const iso = "2026-11-29T15:39:00.000+01:00";
  assert.equal(replyQuoteWhen(iso, now), "Hoy 15:39");
  assert.equal(replyBarTitle("Alex 🔥", iso, now), "Alex 🔥, Hoy 15:39");
  assert.equal(replyQuoteText("  hola  mundo  "), "“hola mundo");
  const yesterday = "2026-11-28T09:01:00.000+01:00";
  assert.equal(replyQuoteWhen(yesterday, now), "Ayer 09:01");
});
