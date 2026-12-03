import assert from "node:assert/strict";
import test from "node:test";
import {
  isJsonColumnType,
  isPgArrayColumnType,
  serializeCell,
  serializeRow,
  typesByColumn,
} from "../deploy/pglite-to-postgres.mjs";

const json = { data_type: "json", udt_name: "json" };
const jsonb = { data_type: "jsonb", udt_name: "jsonb" };
const textArray = { data_type: "ARRAY", udt_name: "_text" };
const intArray = { data_type: "ARRAY", udt_name: "_int4" };
const text = { data_type: "text", udt_name: "text" };

test("el esquema distingue json/jsonb de arrays nativos de Postgres", () => {
  assert.equal(isJsonColumnType("jsonb", "jsonb"), true);
  assert.equal(isJsonColumnType("json", "json"), true);
  assert.equal(isJsonColumnType("ARRAY", "_jsonb"), false);
  assert.equal(isPgArrayColumnType("ARRAY", "_text"), true);
  assert.equal(isPgArrayColumnType("ARRAY", "_int4"), true);
  assert.equal(isPgArrayColumnType("jsonb", "jsonb"), false);
  assert.equal(isPgArrayColumnType("text", "text"), false);
});

test("una columna json/jsonb serializa arrays y objetos JS; una text[] no", () => {
  assert.equal(serializeCell(["photo", "video"], jsonb), '["photo","video"]');
  assert.equal(serializeCell({ a: 1, b: [2] }, json), '{"a":1,"b":[2]}');
  assert.equal(serializeCell(true, jsonb), "true");
  assert.equal(serializeCell(0, jsonb), "0");
  const tags = ["photo", "video"];
  assert.equal(serializeCell(tags, textArray), tags);
  assert.deepEqual(serializeCell(["x"], intArray), ["x"]);
  const native = ["a", "b"];
  assert.equal(serializeCell(native, textArray), native);
  assert.equal(serializeCell("hola", text), "hola");
});

test("un json ya serializado o un null no se vuelven a envolver", () => {
  assert.equal(serializeCell('["photo"]', jsonb), '["photo"]');
  assert.equal(serializeCell('{"a":1}', json), '{"a":1}');
  assert.equal(serializeCell(null, jsonb), null);
  assert.equal(serializeCell(undefined, jsonb), null);
  assert.equal(serializeCell(null, textArray), null);
});

test("of_vault_item: tags y list_ids (jsonb) se serializan; un text[] imaginario no", () => {
  const typeMap = typesByColumn([
    { column_name: "creator_id", data_type: "text", udt_name: "text" },
    { column_name: "item_key", data_type: "text", udt_name: "text" },
    { column_name: "tags", data_type: "jsonb", udt_name: "jsonb" },
    { column_name: "list_ids", data_type: "jsonb", udt_name: "jsonb" },
    { column_name: "aliases", data_type: "ARRAY", udt_name: "_text" },
  ]);
  const aliases = ["uno", "dos"];
  const values = serializeRow(
    {
      creator_id: "u1",
      item_key: "media-1",
      tags: ["photo", "ppv"],
      list_ids: [10, 20],
      aliases,
    },
    ["creator_id", "item_key", "tags", "list_ids", "aliases"],
    typeMap,
  );
  assert.deepEqual(values, ["u1", "media-1", '["photo","ppv"]', "[10,20]", aliases]);
  assert.equal(values[2].startsWith("{"), false);
  assert.equal(values[4], aliases);
});
