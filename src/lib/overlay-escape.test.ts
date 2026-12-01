import assert from "node:assert/strict";
import test from "node:test";
import { handleOverlayEscape, pushOverlayEscape } from "./overlay-escape.ts";

function escapeEvent() {
  let prevented = false;
  let stopped = false;
  return {
    key: "Escape",
    preventDefault() { prevented = true; },
    stopImmediatePropagation() { stopped = true; },
    get prevented() { return prevented; },
    get stopped() { return stopped; },
  };
}

test("Esc cierra el visor antes que el modal y no deja pasar el evento", () => {
  const log: string[] = [];
  const dropModal = pushOverlayEscape(() => log.push("modal"));
  const dropPreview = pushOverlayEscape(() => log.push("preview"));
  const first = escapeEvent();
  assert.equal(handleOverlayEscape(first), true);
  assert.equal(first.prevented, true);
  assert.equal(first.stopped, true);
  assert.deepEqual(log, ["preview"]);
  const second = escapeEvent();
  assert.equal(handleOverlayEscape(second), true);
  assert.deepEqual(log, ["preview", "modal"]);
  const third = escapeEvent();
  assert.equal(handleOverlayEscape(third), false);
  assert.equal(third.prevented, false);
  dropPreview();
  dropModal();
});

test("Esc no hace nada si no hay overlay y ignora otras teclas", () => {
  const other = { key: "Enter", preventDefault() {}, stopImmediatePropagation() {} };
  assert.equal(handleOverlayEscape(other), false);
  const empty = escapeEvent();
  assert.equal(handleOverlayEscape(empty), false);
  assert.equal(empty.prevented, false);
});
