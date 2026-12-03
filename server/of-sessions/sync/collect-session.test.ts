import assert from "node:assert/strict";
import test from "node:test";
import { applyLoginChallenge, applyUsersMe } from "./collect.ts";
import { shouldPersistStorageState } from "../sessions/storage-state.ts";

test("un users/me de invitado no caduca una sesión ya confirmada", () => {
  const notes = { sawLoggedIn: false, loginRequired: false };
  applyUsersMe(notes, true);
  assert.deepEqual(notes, { sawLoggedIn: true, loginRequired: false });
  applyLoginChallenge(notes);
  applyUsersMe(notes, false);
  assert.equal(notes.sawLoggedIn, true);
  assert.equal(notes.loginRequired, false);
});

test("si nunca hubo usuario logueado, el invitado sí pide login", () => {
  const notes = { sawLoggedIn: false, loginRequired: false };
  applyLoginChallenge(notes);
  assert.equal(notes.loginRequired, true);
  const other = { sawLoggedIn: false, loginRequired: false };
  applyUsersMe(other, false);
  assert.equal(other.loginRequired, true);
  assert.equal(other.sawLoggedIn, false);
});

test("no se guarda la sesión si el navegador está en el login o las cookies no sirven", () => {
  assert.equal(shouldPersistStorageState({ showsLogin: false, verdict: "valid" }), true);
  assert.equal(shouldPersistStorageState({ showsLogin: true, verdict: "valid" }), false);
  assert.equal(shouldPersistStorageState({ showsLogin: false, verdict: "expired" }), false);
  assert.equal(shouldPersistStorageState({ showsLogin: false, verdict: "missing" }), false);
  assert.equal(shouldPersistStorageState({ showsLogin: true, verdict: "expired" }), false);
});
