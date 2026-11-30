import assert from "node:assert/strict";
import { test } from "node:test";
import { remoteDesktopUrl } from "./remote-desktop.ts";

test("el enlace a noVNC solo sale con una URL http(s) sin credenciales", () => {
  assert.equal(remoteDesktopUrl({}), null);
  assert.equal(remoteDesktopUrl({ FANLINK_REMOTE_DESKTOP_URL: "  " }), null);
  assert.equal(remoteDesktopUrl({ FANLINK_REMOTE_DESKTOP_URL: "javascript:alert(1)" }), null);
  assert.equal(remoteDesktopUrl({ FANLINK_REMOTE_DESKTOP_URL: "http://u:p@localhost:6080/vnc.html" }), null);
  assert.equal(
    remoteDesktopUrl({ FANLINK_REMOTE_DESKTOP_URL: "http://localhost:6080/vnc.html?autoconnect=1&resize=scale" }),
    "http://localhost:6080/vnc.html?autoconnect=1&resize=scale",
  );
});
