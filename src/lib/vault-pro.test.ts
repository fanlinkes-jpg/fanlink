import assert from "node:assert/strict";
import test from "node:test";
import {
  categoryRows,
  checkCategoryName,
  checkMessage,
  checkUpload,
  duplicateMessage,
  durationLabel,
  formatBytes,
  GB,
  matchesTag,
  MB,
  moneyLabel,
  ofMediaIds,
  parsePriceInput,
  pctLabel,
  sortItems,
  systemListName,
  toggleSelection,
  unassignedFiles,
  unlockPct,
  uploadKindOf,
} from "./vault-pro.ts";

test("el tipo sale del MIME y, si no, de la extensión; el GIF va aparte", () => {
  assert.equal(uploadKindOf("a.mp4", "video/mp4"), "video");
  assert.equal(uploadKindOf("a.gif", "image/gif"), "gif");
  assert.equal(uploadKindOf("A.MOV", ""), "video");
  assert.equal(uploadKindOf("voz.m4a", null), "audio");
  assert.equal(uploadKindOf("foto.heic", ""), "foto");
  assert.equal(uploadKindOf("doc.pdf", "application/pdf"), null);
});

test("los límites de OnlyFans: vídeo y audio 14 GB, imagen 100 MB, de 16 a 10.000 px", () => {
  assert.deepEqual(checkUpload({ name: "v.mp4", type: "video/mp4", size: 14 * GB }), { ok: true, kind: "video" });
  assert.deepEqual(checkUpload({ name: "v.mp4", type: "video/mp4", size: 14 * GB + 1 }), { ok: false, reason: "Supera 14 GB" });
  assert.deepEqual(checkUpload({ name: "a.mp3", type: "audio/mpeg", size: 15 * GB }), { ok: false, reason: "Supera 14 GB" });
  assert.deepEqual(checkUpload({ name: "f.jpg", type: "image/jpeg", size: 100 * MB }), { ok: true, kind: "foto" });
  assert.deepEqual(checkUpload({ name: "f.jpg", type: "image/jpeg", size: 100 * MB + 1 }), { ok: false, reason: "Supera 100 MB" });
  assert.deepEqual(checkUpload({ name: "g.gif", type: "image/gif", size: 101 * MB }), { ok: false, reason: "Supera 100 MB" });
  assert.deepEqual(checkUpload({ name: "f.png", type: "image/png", size: 10, width: 15, height: 400 }), { ok: false, reason: "Menos de 16 px" });
  assert.deepEqual(checkUpload({ name: "f.png", type: "image/png", size: 10, width: 10_001, height: 400 }), { ok: false, reason: "Más de 10.000 px" });
  assert.deepEqual(checkUpload({ name: "f.png", type: "image/png", size: 10, width: 16, height: 10_000 }), { ok: true, kind: "foto" });
  assert.deepEqual(checkUpload({ name: "a.mp3", type: "audio/mpeg", size: 10, width: 1, height: 1 }), { ok: true, kind: "audio" });
  assert.deepEqual(checkUpload({ name: "x.pdf", type: "application/pdf", size: 10 }), { ok: false, reason: "Tipo no admitido: solo foto, vídeo, GIF o audio" });
  assert.deepEqual(checkUpload({ name: "v.mp4", type: "video/mp4", size: 0 }), { ok: false, reason: "El archivo está vacío" });
});

test("precio: vacío o 0 es gratis; mínimo 3 $ y máximo 200 $", () => {
  assert.deepEqual(parsePriceInput(""), { ok: true, cents: null });
  assert.deepEqual(parsePriceInput("0"), { ok: true, cents: null });
  assert.deepEqual(parsePriceInput("2,99"), { ok: false, reason: "Mínimo 3 $ o gratis" });
  assert.deepEqual(parsePriceInput("3"), { ok: true, cents: 300 });
  assert.deepEqual(parsePriceInput("$12.50"), { ok: true, cents: 1250 });
  assert.deepEqual(parsePriceInput("201"), { ok: false, reason: "Máximo 200 $" });
  assert.deepEqual(parsePriceInput("abc"), { ok: false, reason: "Precio no válido" });
});

test("las etiquetas sin dato dicen «Sin datos», nunca cero", () => {
  assert.equal(moneyLabel(null), "Sin datos");
  assert.equal(pctLabel(null), "Sin datos");
  assert.equal(unlockPct({ ppvSent: null, bought: 3 }), null);
  assert.equal(unlockPct({ ppvSent: 0, bought: 0 }), null);
  assert.equal(unlockPct({ ppvSent: 8, bought: 2 }), 25);
  assert.equal(durationLabel(65), "1:05");
  assert.equal(durationLabel(3725), "1:02:05");
  assert.equal(durationLabel(null), null);
  assert.equal(formatBytes(1.5 * GB), "1,5 GB");
});

test("las listas de OnlyFans van arriba en español; las propias debajo, buscables y ordenables", () => {
  assert.equal(systemListName("Stories"), "Historias");
  assert.equal(systemListName("Mi lista"), null);
  const lists = [
    { id: "all", name: "All", photos: 1, videos: 1, gifs: 0, audios: 0 },
    { id: "1", name: "Stories", photos: 2, videos: 0, gifs: 0, audios: 0 },
    { id: "2", name: "Uploads", photos: 1, videos: 1, gifs: 0, audios: 0 },
    { id: "3", name: "Zeta", photos: 1, videos: 0, gifs: 0, audios: 0 },
    { id: "4", name: "alfa", photos: null, videos: null, gifs: null, audios: null },
  ];
  const stats = new Map([["3", { sent: 9, ppvSent: 4, bought: 1, earnedCents: 500 }]]);
  const rows = categoryRows(lists, stats, { search: "", sort: "nombre" });
  assert.deepEqual(rows.system.map((row) => row.label), ["Subidas", "Historias"]);
  assert.deepEqual(rows.custom.map((row) => row.label), ["alfa", "Zeta"]);
  assert.equal(rows.custom[0]?.total, null);
  assert.deepEqual(categoryRows(lists, stats, { search: "", sort: "enviados" }).custom.map((row) => row.id), ["3", "4"]);
  assert.deepEqual(categoryRows(lists, stats, { search: "zet", sort: "nombre" }).custom.map((row) => row.id), ["3"]);
  assert.deepEqual(categoryRows(lists, stats, { search: "histo", sort: "nombre" }).system.map((row) => row.id), ["1"]);
});

test("nombre de categoría: obligatorio, 64 caracteres, sin repetir ni pisar las de OnlyFans", () => {
  assert.deepEqual(checkCategoryName("  Mis   vídeos ", []), { ok: true, name: "Mis vídeos" });
  assert.deepEqual(checkCategoryName("", []), { ok: false, reason: "Escribe un nombre" });
  assert.deepEqual(checkCategoryName("x".repeat(65), []), { ok: false, reason: "Máximo 64 caracteres" });
  assert.deepEqual(checkCategoryName("PROMO", ["promo"]), { ok: false, reason: "Ya existe" });
  assert.deepEqual(checkCategoryName("Stories", []), { ok: false, reason: "Ese nombre es de OnlyFans" });
});

test("selección en orden y solo ids numéricos hacia api2", () => {
  assert.deepEqual(toggleSelection(["1", "2"], "3"), ["1", "2", "3"]);
  assert.deepEqual(toggleSelection(["1", "2"], "1"), ["2"]);
  assert.deepEqual(ofMediaIds(["12", "12", "abc", " 7 ", "1;drop"]), [12, 7]);
});

test("orden de la cuadrícula por estadísticas sin perder el orden del servidor en empates", () => {
  const items = [
    { id: "a", title: "a", kind: "foto" as const, seconds: 10, tags: [], priceLabel: "$5.00" },
    { id: "b", title: "b", kind: "video" as const, seconds: 90, tags: ["Cosplay"], priceLabel: "Free" },
    { id: "c", title: "c", kind: "video" as const, seconds: null, tags: [], priceLabel: "$20.00" },
  ];
  const stats = new Map([
    ["a", { sent: 3, ppvSent: 3, bought: 3, earnedCents: 1500 }],
    ["b", { sent: 10, ppvSent: 10, bought: 1, earnedCents: 900 }],
  ]);
  assert.deepEqual(sortItems(items, "recientes", stats).map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(sortItems(items, "antiguos", stats).map((item) => item.id), ["c", "b", "a"]);
  assert.deepEqual(sortItems(items, "mas-enviados", stats).map((item) => item.id), ["b", "a", "c"]);
  assert.deepEqual(sortItems(items, "mas-ganado", stats).map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(sortItems(items, "mejor-desbloqueo", stats).map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(sortItems(items, "precio", stats).map((item) => item.id), ["c", "a", "b"]);
  assert.deepEqual(sortItems(items, "duracion", stats).map((item) => item.id), ["b", "a", "c"]);
  assert.equal(matchesTag(items[1] ?? { tags: [] }, "#cos"), true);
  assert.equal(matchesTag(items[0] ?? { tags: [] }, "cos"), false);
});

test("cada mensaje necesita texto, archivos y precio válido; todos los archivos salen y no se repite", () => {
  const base = { id: "m1", text: "Hola", priceRaw: "10", tagHandle: "", fileIds: ["f1"] };
  assert.deepEqual(checkMessage(base), { ok: true, priceCents: 1000 });
  assert.deepEqual(checkMessage({ ...base, text: " " }), { ok: false, reason: "Escribe el texto del mensaje" });
  assert.deepEqual(checkMessage({ ...base, fileIds: [] }), { ok: false, reason: "Añade al menos un archivo" });
  assert.deepEqual(checkMessage({ ...base, priceRaw: "1" }), { ok: false, reason: "Mínimo 3 $ o gratis" });
  assert.deepEqual(checkMessage({ ...base, tagHandle: "@a b" }), { ok: false, reason: "Etiqueta no válida" });
  assert.deepEqual(checkMessage({ ...base, tagHandle: "@ana.model" }), { ok: true, priceCents: 1000 });
  assert.deepEqual(unassignedFiles(["f1", "f2"], [base]), ["f2"]);
  assert.equal(duplicateMessage([base, { ...base, id: "m2", fileIds: ["f2"] }]), "Dos mensajes iguales: cambia el texto o el precio");
  assert.equal(duplicateMessage([base, { ...base, id: "m2", priceRaw: "12" }]), null);
});
