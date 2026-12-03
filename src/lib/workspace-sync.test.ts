import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyWorkspace, type WorkspaceSlice } from "./access-policy.ts";
import { conflictNotice, createWorkspaceSaver, mergeWorkspaceFields, type WorkspaceSaveOutcome } from "./workspace-sync.ts";

function slice(patch: Record<string, unknown>): WorkspaceSlice {
  return { ...emptyWorkspace(), ...patch } as WorkspaceSlice;
}

test("dos campos distintos se quedan los dos y el mismo usuario no ve el aviso", () => {
  const base = slice({ agency: "Uno", copilot: true });
  const local = slice({ agency: "Dos", copilot: true });
  const remote = slice({ agency: "Uno", copilot: false });
  const merged = mergeWorkspaceFields(base, local, remote, true);
  assert.equal(merged.agency, "Dos");
  assert.equal(merged.copilot, false);
  assert.equal(conflictNotice("ana", "ana"), null);
  // CDF-48: sin aviso amarillo también con otro usuario.
  assert.equal(conflictNotice("otro", "ana"), null);
  const kept = mergeWorkspaceFields(base, local, remote, false);
  assert.equal(kept.agency, "Dos");
  assert.equal(kept.copilot, false);
  const both = mergeWorkspaceFields(base, local, slice({ agency: "Tres", copilot: false }), false);
  assert.equal(both.agency, "Tres");
  assert.equal(both.copilot, false);
});

test("un solo guardado vuela y el siguiente usa la versión que devolvió", async () => {
  const calls: number[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: string[] = [];
  const saver = createWorkspaceSaver({
    save: async (input): Promise<WorkspaceSaveOutcome> => {
      calls.push(input.expectedVersion);
      if (calls.length === 1) await gate;
      if (input.expectedVersion === 0 && calls.length > 1) {
        return { ok: false, reason: "conflict", version: 1, state: slice({ agency: "servidor" }), updatedBy: "ana" };
      }
      seen.push(input.state.agency);
      return { ok: true, version: input.expectedVersion + 1 };
    },
    userId: () => "ana",
    apply: () => undefined,
    notice: () => undefined,
    forbid: () => undefined,
  });
  saver.push(slice({ agency: "primera" }));
  saver.push(slice({ agency: "segunda" }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls, [0]);
  release();
  await saver.idle();
  assert.deepEqual(calls, [0, 1]);
  assert.deepEqual(seen, ["primera", "segunda"]);
});

test("CDF-48: dos personas cambian fichas distintas de la misma lista y se quedan las dos", () => {
  const ana = { id: "f1", name: "Ana", note: "" };
  const bea = { id: "f2", name: "Bea", note: "" };
  const base = slice({ fans: [ana, bea] });
  const local = slice({ fans: [{ ...ana, note: "vip" }, bea, { id: "f3", name: "Nueva" }] });
  const remote = slice({ fans: [ana, { ...bea, name: "Beatriz" }] });
  const merged = mergeWorkspaceFields(base, local, remote, false);
  assert.deepEqual(merged.fans, [{ ...ana, note: "vip" }, { ...bea, name: "Beatriz" }, { id: "f3", name: "Nueva" }]);
});

test("CDF-48: misma ficha, campos distintos se mezclan; mismo campo gana el servidor si es otro usuario", () => {
  const base = slice({ creators: [{ id: "c1", name: "Liz", price: 10 }] });
  const local = slice({ creators: [{ id: "c1", name: "Liz M", price: 12 }] });
  const remote = slice({ creators: [{ id: "c1", name: "Liz", price: 15 }] });
  assert.deepEqual(mergeWorkspaceFields(base, local, remote, false).creators, [{ id: "c1", name: "Liz M", price: 15 }]);
  assert.deepEqual(mergeWorkspaceFields(base, local, remote, true).creators, [{ id: "c1", name: "Liz M", price: 12 }]);
});

test("CDF-48: borrar una ficha que el otro editó la conserva; borrar una intacta la quita", () => {
  const a = { id: "a", v: 1 };
  const b = { id: "b", v: 1 };
  const base = slice({ links: [a, b] });
  const local = slice({ links: [] });
  const remote = slice({ links: [{ ...a, v: 2 }, b] });
  assert.deepEqual(mergeWorkspaceFields(base, local, remote, false).links, [{ ...a, v: 2 }]);
});

test("CDF-48: listas de palabras suman altas y aplican bajas de los dos lados", () => {
  const base = slice({ stopWords: ["a", "b"] });
  const local = slice({ stopWords: ["a", "c"] });
  const remote = slice({ stopWords: ["a", "b", "d"] });
  assert.deepEqual(mergeWorkspaceFields(base, local, remote, false).stopWords, ["a", "d", "c"]);
});

test("CDF-48: un cambio local en cola durante el conflicto se mezcla y no pisa al otro usuario", async () => {
  const fanA = { id: "a", note: "" };
  const fanB = { id: "b", note: "" };
  const server = { version: 1, state: slice({ fans: [fanA, fanB] }) };
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  const applied: WorkspaceSlice[] = [];
  const saver = createWorkspaceSaver({
    save: async (input): Promise<WorkspaceSaveOutcome> => {
      if (first) {
        first = false;
        await gate;
        // Mientras tanto, Lilibeth guardó una nota en el fan b.
        server.state = slice({ fans: [fanA, { ...fanB, note: "de Lilibeth" }] });
        server.version = 2;
      }
      if (input.expectedVersion !== server.version) {
        return { ok: false, reason: "conflict", version: server.version, state: server.state, updatedBy: "lili" };
      }
      server.state = input.state;
      server.version += 1;
      return { ok: true, version: server.version };
    },
    userId: () => "ana",
    apply: (state) => { applied.push(state); },
    notice: () => assert.fail("no debe haber aviso"),
    forbid: () => undefined,
  });
  saver.reset(1, slice({ fans: [fanA, fanB] }));
  saver.push(slice({ fans: [{ ...fanA, note: "uno" }, fanB] }));
  saver.push(slice({ fans: [{ ...fanA, note: "dos" }, fanB] }));
  release();
  await saver.idle();
  await saver.idle();
  assert.deepEqual(server.state.fans, [{ ...fanA, note: "dos" }, { ...fanB, note: "de Lilibeth" }]);
  assert.equal(applied.length > 0, true);
});

test("CDF-48: lo escrito en pantalla durante el apply de un conflicto queda en cola y se guarda", async () => {
  const fanA = { id: "a", note: "" };
  const fanB = { id: "b", note: "" };
  const server = { version: 2, state: slice({ fans: [fanA, { ...fanB, note: "de Lilibeth" }] }) };
  const saves: WorkspaceSlice[] = [];
  let pushedInApply = false;
  const saver: ReturnType<typeof createWorkspaceSaver> = createWorkspaceSaver({
    save: async (input): Promise<WorkspaceSaveOutcome> => {
      saves.push(input.state);
      if (input.expectedVersion !== server.version) {
        return { ok: false, reason: "conflict", version: server.version, state: server.state, updatedBy: "lili" };
      }
      server.state = input.state;
      server.version += 1;
      return { ok: true, version: server.version };
    },
    userId: () => "ana",
    // Igual que session-sync.tsx: la pantalla ya tiene una edición más reciente y se vuelve a empujar durante apply.
    apply: (state) => {
      if (pushedInApply) return;
      pushedInApply = true;
      const shown = slice({ ...state, fans: [{ ...fanA, note: "escrito durante el guardado" }, ...(state.fans as unknown[]).slice(1)] });
      saver.push(shown);
    },
    notice: () => assert.fail("no debe haber aviso"),
    forbid: () => undefined,
  });
  saver.reset(1, slice({ fans: [fanA, fanB] }));
  saver.push(slice({ fans: [{ ...fanA, note: "uno" }, fanB] }));
  await saver.idle();
  await saver.idle();
  assert.equal(pushedInApply, true);
  assert.deepEqual(server.state.fans, [{ ...fanA, note: "escrito durante el guardado" }, { ...fanB, note: "de Lilibeth" }]);
});
