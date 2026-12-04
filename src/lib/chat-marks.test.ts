import assert from "node:assert/strict";
import { test } from "node:test";
import { LEGACY_CHAT_MARKS_KEY, chatMarksKey, readChatMarks, writeChatMarks } from "./chat-marks.ts";

function storage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

test("los chats ocultos y silenciados son de cada persona, no del navegador", () => {
  const box = storage();
  writeChatMarks(box, "ana", { hidden: ["c1:t1"], muted: [] });
  writeChatMarks(box, "luis", { hidden: [], muted: ["c2:t9"] });
  assert.deepEqual(readChatMarks(box, "ana"), { hidden: ["c1:t1"], muted: [] });
  assert.deepEqual(readChatMarks(box, "luis"), { hidden: [], muted: ["c2:t9"] });
  assert.ok(box.map.has(chatMarksKey("ana")));
});

test("sin usuario resuelto no se lee ni se escribe nada", () => {
  const box = storage();
  box.setItem(LEGACY_CHAT_MARKS_KEY, JSON.stringify({ hidden: ["x"], muted: [] }));
  assert.deepEqual(readChatMarks(box, null), { hidden: [], muted: [] });
  writeChatMarks(box, "", { hidden: ["y"], muted: [] });
  assert.equal(box.map.size, 1);
});

test("la lista antigua sin usuario pasa a la primera persona y desaparece", () => {
  const box = storage();
  box.setItem(LEGACY_CHAT_MARKS_KEY, JSON.stringify({ hidden: ["c1:t1"], muted: ["c1:t2", 3] }));
  assert.deepEqual(readChatMarks(box, "ana"), { hidden: ["c1:t1"], muted: ["c1:t2"] });
  assert.equal(box.getItem(LEGACY_CHAT_MARKS_KEY), null);
  assert.deepEqual(readChatMarks(box, "luis"), { hidden: [], muted: [] }, "la segunda persona no la hereda");
});
