import assert from "node:assert/strict";
import test from "node:test";
import { acceptedVaultPieces, chatVaultCanAttach, chatVaultCreator, chatVaultOnThreadChange, folderGridCap, folderGridItems, ignoreStaleVaultView, mergeVaultPage, nextVaultLibrary, sameVaultId, vaultEmptyGridCopy, vaultFolderOnAccountChange, vaultLoadAllowed, vaultQueryFolderOnCreatorChange, vaultReadApplies } from "./vault-load.ts";

test("una carpeta entra aunque Todos siga ocupado", () => {
  const busyAll = { busy: true, listId: "all" };
  assert.equal(vaultLoadAllowed(busyAll, { listId: "nocturno", offset: 0 }), true);
  assert.equal(vaultLoadAllowed(busyAll, { listId: "all", offset: 40 }), false);
  assert.equal(vaultLoadAllowed({ busy: false, listId: "all" }, { listId: "all", offset: 40 }), true);
  assert.equal(vaultLoadAllowed({ busy: true, listId: "nocturno" }, { listId: "nocturno", offset: 40 }), false);
  assert.equal(vaultLoadAllowed(busyAll, { listId: "nocturno", offset: -1 }), false);
  // El refresco en vivo de la primera página no impide pedir la siguiente.
  assert.equal(vaultLoadAllowed({ busy: true, listId: "all", offset: 0, refreshing: true }, { listId: "all", offset: 40 }), true);
  assert.equal(vaultLoadAllowed({ busy: true, listId: "all", offset: 0, refreshing: true }, { listId: "all", offset: 0 }), false);
});

test("al cambiar de cuenta la carpeta no se arrastra", () => {
  const left = vaultFolderOnAccountChange({}, "jose", "allison", "30436423");
  assert.equal(left.listId, "all");
  assert.equal(left.memory.jose, "30436423");
  const back = vaultFolderOnAccountChange(left.memory, "allison", "jose", "all");
  assert.equal(back.listId, "30436423");
  assert.equal(back.memory.allison, "all");
  assert.equal(vaultFolderOnAccountChange(back.memory, "jose", "jose", "30436423").listId, "30436423");
});

test("la respuesta tardía de A no se pinta después de cambiar a B", () => {
  const late = { id: "medio-de-jose", title: "Mensajes" };
  assert.equal(vaultReadApplies({
    generation: 1,
    currentGeneration: 2,
    requestCreatorId: "jose",
    activeCreatorId: "allison",
  }), false);
  assert.equal(vaultReadApplies({
    generation: 2,
    currentGeneration: 2,
    requestCreatorId: "jose",
    activeCreatorId: "allison",
  }), false);
  assert.equal(vaultReadApplies({
    generation: 2,
    currentGeneration: 2,
    requestCreatorId: "allison",
    activeCreatorId: "allison",
  }), true);
  assert.equal(late.id === "medio-de-jose" && vaultReadApplies({
    generation: 1,
    currentGeneration: 2,
    requestCreatorId: "jose",
    activeCreatorId: "allison",
  }), false);
});

test("la bóveda del hilo queda fijada a su creadora y se reinicia si el hilo cambia", () => {
  assert.equal(chatVaultCreator({ creatorId: "allison" }), "allison");
  assert.equal(chatVaultCreator({ creatorId: "all" }), null);
  assert.equal(chatVaultCreator(null), null);
  assert.equal(chatVaultCreator(null, "allison"), "allison");
  assert.equal(chatVaultCreator(null, "all"), null);
  assert.equal(chatVaultCreator({ creatorId: "jose" }, "allison"), "jose");
  const jose = "jose:hilo-1";
  const allison = "allison:hilo-2";
  const moved = chatVaultOnThreadChange({ previousThreadId: jose, nextThreadId: allison, generation: 4 });
  assert.equal(moved.reset, true);
  assert.equal(moved.generation, 5);
  assert.equal(chatVaultOnThreadChange({ previousThreadId: allison, nextThreadId: allison, generation: 5 }).reset, false);
  assert.equal(chatVaultCanAttach("allison", "allison"), true);
  assert.equal(chatVaultCanAttach("allison", "jose"), false);
  assert.equal(chatVaultCanAttach(null, "allison"), false);
  const kept = acceptedVaultPieces("allison", [
    { id: "propia", creatorId: "allison" },
    { id: "ajena", creatorId: "jose" },
    { id: "sin", creatorId: null },
  ]);
  assert.deepEqual(kept.map((item) => item.id), ["propia"]);
  assert.equal(vaultReadApplies({
    generation: 4,
    currentGeneration: moved.generation,
    requestCreatorId: "jose",
    activeCreatorId: "allison",
  }), false);
});

test("la página de bóveda suelta la carpeta al cambiar de creadora", () => {
  assert.equal(vaultQueryFolderOnCreatorChange("jose", "allison", "mensajes"), null);
  assert.equal(vaultQueryFolderOnCreatorChange("allison", "allison", "mensajes"), "mensajes");
});

test("la página siguiente de una carpeta se añade sin repetir", () => {
  const page = mergeVaultPage([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }]);
  assert.deepEqual(page.map((item) => item.id), ["a", "b", "c"]);
});

test("un id numérico de la lista casa con el string de la UI y no hereda Todos", () => {
  assert.equal(sameVaultId(28619188, "28619188"), true);
  const mirror = [
    { id: "todos-1", listId: null },
    { id: "todos-2", listId: null },
    { id: "todos-3", listId: null },
    { id: "todos-4", listId: null },
    { id: "ducha", listId: "29012649" },
  ];
  const page = [{ id: "clip", listId: "29012649" }];
  assert.deepEqual(folderGridItems(mirror, page, 29012649, "29012649").map((item) => item.id), ["clip"]);
  assert.deepEqual(folderGridItems(mirror, [], "29012649", "all").map((item) => item.id), ["ducha"]);
  assert.deepEqual(folderGridItems(mirror, [], 28619188, "28619188"), []);
  const cap = folderGridCap({ photos: 0, videos: 2, gifs: 0, audios: 0 });
  assert.equal(cap, 6);
  const swollen = Array.from({ length: 40 }, (_, index) => ({ id: `todo-${index}`, listId: "2901" as string | null, listIds: [] as string[] }));
  const own = [{ id: "clip-a", listId: null as string | null, listIds: ["2901"] }, { id: "clip-b", listId: null as string | null, listIds: ["2901"] }];
  assert.deepEqual(folderGridItems(own, swollen, "2901", "2901", cap).map((item) => item.id), ["clip-a", "clip-b"]);
  assert.deepEqual(folderGridItems(swollen, [], "2901", "2901", cap), []);
  assert.deepEqual(folderGridItems(own, [{ id: "clip-a", listId: "2901", listIds: [] }], "2901", "2901", cap).map((item) => item.id), ["clip-a"]);
  assert.equal(ignoreStaleVaultView("2901", null), true);
  assert.equal(ignoreStaleVaultView("2901", "2901"), false);
  assert.deepEqual(nextVaultLibrary("2901", [{ id: "todos" }], [{ id: "clip-a" }]), [{ id: "todos" }]);
  assert.deepEqual(nextVaultLibrary(null, [], [{ id: "todos" }]), [{ id: "todos" }]);
});

test("vaultNeedsMore: una rejilla que no desborda pide la página siguiente sin scroll", async () => {
  const { vaultNeedsMore } = await import("./vault-load.ts");
  const base = { scrollTop: 0, clientHeight: 600, scrollHeight: 600, hasMore: true, reading: false };
  assert.equal(vaultNeedsMore(base), true);
  assert.equal(vaultNeedsMore({ ...base, hasMore: false }), false);
  assert.equal(vaultNeedsMore({ ...base, reading: true }), false);
  assert.equal(vaultNeedsMore({ ...base, clientHeight: 0, scrollHeight: 0 }), false);
  assert.equal(vaultNeedsMore({ ...base, scrollHeight: 4_000 }), false);
  assert.equal(vaultNeedsMore({ ...base, scrollHeight: 4_000, scrollTop: 3_300 }), true);
});

test("la rejilla vacía dice «Cargando…» mientras haya más páginas y «Vacía» solo cuando ya no hay más", () => {
  assert.equal(vaultEmptyGridCopy({ reading: true, canMore: false, folderOpen: true, notice: null }), "Cargando…");
  assert.equal(vaultEmptyGridCopy({ reading: false, canMore: true, folderOpen: true, notice: null }), "Cargando…");
  assert.equal(vaultEmptyGridCopy({ reading: false, canMore: false, folderOpen: true, notice: null }), "Vacía");
  assert.equal(vaultEmptyGridCopy({ reading: false, canMore: false, folderOpen: false, notice: "Sin datos" }), "Sin datos");
  assert.equal(vaultEmptyGridCopy({ reading: false, canMore: false, folderOpen: true, notice: "No se ha podido leer la carpeta." }), "No se ha podido leer la carpeta.");
});
