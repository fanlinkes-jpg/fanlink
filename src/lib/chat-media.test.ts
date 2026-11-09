import assert from "node:assert/strict";
import { test } from "node:test";
import { chatMediaSrc, vaultMediaSrc } from "./chat-media.ts";

test("el reproductor apunta al proxy y no a una URL firmada", () => {
  const src = chatMediaSrc({ creatorId: "c-1", threadKey: "7", messageKey: "m1", index: 0 });
  assert.equal(src.startsWith("/api/chat-media?"), true);
  assert.equal(src.includes("onlyfans.com"), false);
  assert.equal(src.includes("http"), false);
  const thumb = vaultMediaSrc("c-1", "v1");
  assert.equal(thumb.startsWith("/api/vault-media?"), true);
  assert.equal(thumb.includes("cdn"), false);
});

test("un PPV comprado no lleva candado aunque la pieza venga locked", async () => {
  const { messageMediaLocked, slideMediaLocked } = await import("./chat-media.ts");
  const bought = { priceCents: 500, purchased: true };
  assert.equal(messageMediaLocked(bought), false);
  assert.equal(slideMediaLocked(bought, { locked: true }), false);
  const unpaid = { priceCents: 500, purchased: false };
  assert.equal(messageMediaLocked(unpaid), true);
  assert.equal(slideMediaLocked(unpaid, { locked: false }), true);
  const free = { priceCents: null, purchased: null };
  assert.equal(slideMediaLocked(free, { locked: true }), true);
  assert.equal(slideMediaLocked(free, { locked: null }), false);
});
