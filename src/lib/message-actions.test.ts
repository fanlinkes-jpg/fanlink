import assert from "node:assert/strict";
import { test } from "node:test";
import { messageMenuItems, replyBarTitle, replyQuoteText, replyQuoteWhen } from "./message-actions.ts";

test("el menú del fan tiene las opciones de OnlyFans y deja activas las rutas del bundle", () => {
  const items = messageMenuItems({ fromFan: true, liked: false, pinned: false, bookmarked: false });
  assert.deepEqual(items.map((item) => item.action), ["copy", "like", "reply", "bookmark", "pin", "hide", "report"]);
  assert.equal(items.find((item) => item.action === "copy")?.enabled, true);
  assert.equal(items.find((item) => item.action === "like")?.label, "Me gusta");
  assert.equal(items.find((item) => item.action === "reply")?.enabled, true);
  assert.equal(items.find((item) => item.action === "bookmark")?.enabled, true);
  assert.equal(items.find((item) => item.action === "pin")?.enabled, true);
  assert.equal(items.find((item) => item.action === "hide")?.enabled, true);
  assert.equal(items.find((item) => item.action === "hide")?.separatorBefore, true);
  assert.equal(items.find((item) => item.action === "report")?.enabled, true);
  assert.equal(items.find((item) => item.action === "report")?.danger, true);
  assert.equal(items.some((item) => item.action === "unsend"), false);
});

test("en un mensaje propio aparece Cancelar envío y se puede quitar el marcador, el pin y el me gusta", () => {
  const items = messageMenuItems({ fromFan: false, liked: true, pinned: true, bookmarked: true });
  assert.equal(items.find((item) => item.action === "unlike")?.label, "Quitar me gusta");
  assert.equal(items.find((item) => item.action === "unbookmark")?.label, "Eliminar marcador");
  assert.equal(items.find((item) => item.action === "unpin")?.label, "Desanclar");
  const unsend = items.find((item) => item.action === "unsend");
  assert.equal(unsend?.enabled, true);
  assert.equal(unsend?.danger, true);
  assert.equal(items.some((item) => item.action === "hide" || item.action === "report"), false);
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

test("un mensaje anulado no deja volver a anular ni escribir en OnlyFans", () => {
  const items = messageMenuItems({ fromFan: false, liked: false, unsended: true });
  const unsend = items.find((item) => item.action === "unsend");
  const like = items.find((item) => item.action === "like");
  if (!unsend || !like) throw new Error("faltan acciones");
  assert.equal(unsend.enabled, false);
  assert.equal(like.enabled, false);
});
