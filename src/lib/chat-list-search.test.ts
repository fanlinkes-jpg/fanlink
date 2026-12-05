import assert from "node:assert/strict";
import { test } from "node:test";
import { canSearchChatsOnOnlyFans, chatFanMatches, chatSearchPath, encodeChatSearchQuery, filterChatFans, foldFanQuery, mergeChatSearchHits, searchResponseCurrent } from "./chat-list-search.ts";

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


test("la ruta remota es la de la lupa de OnlyFans y exige tres letras", () => {
  assert.equal(chatSearchPath("ju"), null);
  assert.equal(canSearchChatsOnOnlyFans("ju"), false);
  assert.equal(
    chatSearchPath("juan"),
    "/api2/v2/chats?limit=10&offset=0&skip_users=all&order=recent&query=juan",
  );
  assert.equal(
    chatSearchPath("  Juan Pérez  ", 20),
    "/api2/v2/chats?limit=10&offset=20&skip_users=all&order=recent&query=Juan%20P%C3%A9rez",
  );
  assert.equal(encodeChatSearchQuery("a(b)"), "a%28b%29");
  assert.equal(canSearchChatsOnOnlyFans("juan"), true);
});


test("une resultados remotos de esa creadora y no mezcla cuentas", () => {
  const local = [{ creatorId: "jose", threadKey: "1", fanName: "A" }];
  const remote = [
    { creatorId: "jose", threadKey: "1", fanName: "A" },
    { creatorId: "jose", threadKey: "9", fanName: "Nuevo" },
    { creatorId: "allison", threadKey: "9", fanName: "Ajeno" },
  ];
  const all = [...remote];
  assert.deepEqual(mergeChatSearchHits(local, remote, all, "jose").map((row) => row.threadKey), ["1", "9"]);
});

test("CDF-51: un hit de OnlyFans fuera de la bandeja cargada entra con build", () => {
  const local = [{ creatorId: "jose", threadKey: "1", fanName: "Ana" }];
  const remote = [
    { creatorId: "jose", threadKey: "1", fanName: "Ana" },
    { creatorId: "jose", threadKey: "777", fanName: "Antiguo" },
    { creatorId: "otra", threadKey: "888", fanName: "Ajena" },
  ];
  const merged = mergeChatSearchHits(local, remote, local, "jose", () => true, (hit) => ({ creatorId: hit.creatorId, threadKey: hit.threadKey, fanName: hit.fanName }));
  assert.deepEqual(merged.map((row) => row.threadKey), ["1", "777"]);
  // Sin build se mantiene el comportamiento anterior: el antiguo se descarta.
  assert.deepEqual(mergeChatSearchHits(local, remote, local, "jose").map((row) => row.threadKey), ["1"]);
});

test("un hilo guardado sin nombre ni @ no tapa el nombre que devuelve la búsqueda de OnlyFans", () => {
  type Row = { creatorId: string; threadKey: string; fanName: string | null; fanHandle: string | null; spentCents: number | null };
  const stored: Row[] = [{ creatorId: "liz", threadKey: "777", fanName: null, fanHandle: null, spentCents: 462571 }];
  const remote = [{ creatorId: "liz", threadKey: "777", fanName: "Andresy", fanHandle: "andresy_fan" }];
  const merged = mergeChatSearchHits<Row, typeof remote[number]>([], remote, stored, "liz", () => true, (hit) => ({ ...hit, spentCents: null }));
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.fanName, "Andresy");
  assert.equal(merged[0]?.fanHandle, "andresy_fan");
  assert.equal(merged[0]?.spentCents, 462571);
  // Lo que el hilo guardado ya tiene no se pisa.
  const named: Row[] = [{ creatorId: "liz", threadKey: "777", fanName: "Propio", fanHandle: null, spentCents: null }];
  assert.equal(mergeChatSearchHits<Row, typeof remote[number]>([], remote, named, "liz", () => true, (hit) => ({ ...hit, spentCents: null }))[0]?.fanName, "Propio");
});

test("CDF-51: la respuesta de OnlyFans solo vale si la consulta y la creadora siguen siendo las enviadas", () => {
  const sent = { creator: "jose", query: " juan " };
  assert.equal(searchResponseCurrent(sent, { creator: "jose", query: "juan" }), true);
  assert.equal(searchResponseCurrent(sent, { creator: "jose", query: "juana" }), false);
  assert.equal(searchResponseCurrent(sent, { creator: "jose", query: "" }), false);
  assert.equal(searchResponseCurrent(sent, { creator: "allison", query: "juan" }), false);
  assert.equal(searchResponseCurrent(sent, { creator: null, query: "juan" }), false);
});
