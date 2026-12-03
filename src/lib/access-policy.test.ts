import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertOwnerForce,
  assertWorkspaceChange,
  archivedBillingInScope,
  canManageOfSessions,
  canOperateCreator,
  emptyWorkspace,
  WorkspaceAccessError,
  type TeamAccess,
  type WorkspaceSlice,
} from "./access-policy.ts";
import { isLoopbackHost } from "./loopback.ts";

const owner: TeamAccess = { userId: "owner", role: "owner", perms: [], creatorIds: [] };
const chatter: TeamAccess = { userId: "chatter", role: "member", perms: ["mensajes"], creatorIds: ["c-alba"] };

function withCreator(base: WorkspaceSlice, id: string): WorkspaceSlice {
  return { ...base, creators: [...base.creators, { id, creatorId: id }] };
}

test("el modo local solo reconoce el loopback", () => {
  assert.equal(isLoopbackHost("localhost:8081"), true);
  assert.equal(isLoopbackHost("[::1]:8081"), true);
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("fanlink.example:8081"), false);
});

test("la dueña puede cambiar el workspace y un miembro no añade creadoras", () => {
  const prev = emptyWorkspace();
  const next = withCreator(prev, "c-alba");
  assert.doesNotThrow(() => assertWorkspaceChange(owner, prev, next));
  assert.throws(() => assertWorkspaceChange(chatter, prev, next), WorkspaceAccessError);
});

test("un miembro solo toca fans de las creadoras asignadas", () => {
  const prev = withCreator(emptyWorkspace(), "c-alba");
  const ownFan = { ...prev, fans: [{ id: "f1", creatorId: "c-alba", notes: "" }] };
  const edited = { ...ownFan, fans: [{ id: "f1", creatorId: "c-alba", notes: "hola" }] };
  assert.doesNotThrow(() => assertWorkspaceChange(chatter, ownFan, edited));
  const other = { ...prev, fans: [{ id: "f2", creatorId: "c-otra", notes: "" }] };
  assert.throws(() => assertWorkspaceChange(chatter, prev, other), /fans de esa creadora/);
  assert.equal(canOperateCreator(chatter, "c-alba", "mensajes"), true);
  assert.equal(canOperateCreator(chatter, "c-otra", "mensajes"), false);
  assert.equal(canOperateCreator(chatter, "c-alba", "equipo"), false);
  assert.equal(canOperateCreator(owner, "c-otra", "equipo"), true);
});

test("solo la dueña puede forzar la sincronización", () => {
  assert.doesNotThrow(() => assertOwnerForce(owner));
  assert.throws(() => assertOwnerForce(chatter), /dueña/);
  assert.throws(() => assertOwnerForce(null), /dueña/);
});

test("un miembro no cambia el equipo", () => {
  const prev = emptyWorkspace();
  const next = { ...prev, employees: [{ id: "e-1" }] };
  assert.throws(() => assertWorkspaceChange(chatter, prev, next), /dueña/);
});

test("solo la dueña o un admin gestionan la sesión de OnlyFans", () => {
  assert.equal(canManageOfSessions({ role: "owner" }), true);
  assert.equal(canManageOfSessions({ role: "member", level: "admin", roles: ["admin"] }), true);
  assert.equal(canManageOfSessions({ role: "member", level: "supervisor", roles: ["supervisor"] }), false);
  assert.equal(canManageOfSessions({ role: "member", level: "team_manager", roles: ["team_manager"] }), false);
  assert.equal(canManageOfSessions({ role: "member", level: "chatter", roles: ["chatter"] }), false);
  assert.equal(canManageOfSessions(null), false);
});

test("los ingresos de creadoras borradas exigen el permiso de ingresos; seesAllCreators no basta", () => {
  const rows = [
    { creatorId: "c-alba", name: "Alba" },
    { creatorId: "c-nora", name: "Nora" },
  ];
  const todasSinIngresos: TeamAccess = { userId: "u-todas", role: "member", perms: ["todas"], creatorIds: [] };
  const conIngresos: TeamAccess = { userId: "u-admin", role: "member", perms: ["estadisticas", "todas"], creatorIds: [] };
  assert.deepEqual(archivedBillingInScope(todasSinIngresos, rows), []);
  assert.deepEqual(archivedBillingInScope(conIngresos, rows), rows);
  assert.deepEqual(archivedBillingInScope(owner, rows), rows);
});
