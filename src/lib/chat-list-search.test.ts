import assert from "node:assert/strict";
import { test } from "node:test";
import { chatFanMatches, filterChatFans, foldFanQuery } from "./chat-list-search.ts";

const jose = { creatorId: "jose", fanName: "Juan Pérez", fanHandle: "@juan_p", nickname: "el cliente" };
const other = { creatorId: "allison", fanName: "Juan Pérez", fanHandle: "@juan_p", nickname: "el cliente" };
const rabbit = { creatorId: "jose", fanName: "María", fanHandle: "maria_of", nickname: null };
const unnamed = { creatorId: "jose", fanName: null, fanHandle: null, nickname: null };

test("encuentra por nombre, apodo o usuario, con o sin @, sin mayúsculas ni acentos", () => {
  assert.equal(foldFanQuery(" @Juán "), "juan");
  assert.equal(chatFanMatches(jose, "juan"), true);
  assert.equal(chatFanMatches(jose, "@JUAN_P"), true);
  assert.equal(chatFanMatches(jose, "pérez"), true);
  assert.equal(chatFanMatches(jose, "cliente"), true);
  assert.equal(chatFanMatches(rabbit, "maria_of"), true);
  assert.equal(chatFanMatches(jose, "zzz"), false);
  assert.equal(chatFanMatches(unnamed, "juan"), false);
});

test("solo busca en la creadora elegida y no mezcla cuentas", () => {
  const hits = filterChatFans([jose, other, rabbit], "juan", "jose");
  assert.deepEqual(hits, [jose]);
  assert.deepEqual(filterChatFans([jose, other], "juan", "allison"), [other]);
  assert.deepEqual(filterChatFans([jose, other], "juan", "nadie"), []);
});

test("sin texto devuelve los chats de esa creadora, no los de las demás", () => {
  assert.deepEqual(filterChatFans([jose, other, rabbit], "  ", "jose"), [jose, rabbit]);
});
