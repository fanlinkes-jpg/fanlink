import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const helper = path.join(root, "deploy/clear-display-locks.sh");

async function withRuntime(run) {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-xlock-"));
  await mkdir(path.join(dir, ".X11-unix"), { recursive: true });
  const children = [];
  try {
    await run({
      dir,
      lock: path.join(dir, ".X99-lock"),
      sock: path.join(dir, ".X11-unix", "X99"),
      spawn: (cmd, args) => {
        const child = spawn(cmd, args, { stdio: "ignore" });
        children.push(child);
        return child;
      },
      sh: (args, extra = {}) =>
        spawnSync("sh", [helper, ...args], {
          encoding: "utf8",
          env: { ...process.env, X_RUNTIME_DIR: dir, ...extra.env },
        }),
    });
  } finally {
    for (const child of children) {
      try {
        process.kill(child.pid, "SIGTERM");
      } catch {
        /* ya no está */
      }
    }
    await rm(dir, { recursive: true, force: true });
  }
}

function waitStarted(child) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      child.removeListener("error", onError);
      child.removeListener("exit", onExit);
      fn(value);
    };
    const onError = (err) => finish(reject, err);
    const onExit = (code, signal) =>
      finish(reject, new Error(`el proceso salió antes de tiempo code=${code} signal=${signal}`));
    child.once("error", onError);
    child.once("exit", onExit);
    if (child.pid) {
      finish(resolve, child.pid);
      return;
    }
    child.once("spawn", () => finish(resolve, child.pid));
  });
}

async function startNamedSleep(dir, start, name) {
  const bin = path.join(dir, name);
  // Un script, no una copia de sleep: en algunos Ubuntu sleep es un binario
  // multicall y al renombrarlo se sale al instante.
  await writeFile(bin, "#!/bin/sh\nsleep 30\n");
  await chmod(bin, 0o755);
  const child = start(bin, []);
  const pid = await waitStarted(child);
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
      return { child, pid, bin };
    } catch {
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  throw new Error(`no arrancó ${name}`);
}

test("un lock de Xvfb con un PID muerto se borra junto al socket", async () => {
  await withRuntime(async ({ lock, sock, sh }) => {
    await writeFile(lock, "      999999\n");
    await writeFile(sock, "socket-huérfano");
    const result = sh(["x-locks", "99"]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /quito lock huérfano de X99/);
    assert.equal(existsSync(lock), false);
    assert.equal(existsSync(sock), false);
  });
});

test("un lock cuyo proceso no es Xvfb se borra y no mata ese proceso", async () => {
  await withRuntime(async ({ lock, sock, sh, spawn: start }) => {
    const child = start("sleep", ["30"]);
    const pid = await waitStarted(child);
    await writeFile(lock, `      ${pid}\n`);
    await writeFile(sock, "socket-ajeno");
    const result = sh(["x-locks", "99"]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /quito lock huérfano/);
    assert.equal(existsSync(lock), false);
    assert.equal(existsSync(sock), false);
    assert.doesNotThrow(() => process.kill(pid, 0));
  });
});

test("un lock de un Xvfb vivo se deja en paz", async () => {
  await withRuntime(async ({ dir, lock, sock, sh, spawn: start }) => {
    const { pid } = await startNamedSleep(dir, start, "Xvfb");
    await writeFile(lock, `      ${pid}\n`);
    await writeFile(sock, "socket-vivo");
    const result = sh(["x-locks", "99"]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(
      result.stdout.includes("quito lock huérfano"),
      false,
      result.stdout || result.stderr,
    );
    assert.equal(existsSync(lock), true);
    assert.equal(existsSync(sock), true);
    assert.doesNotThrow(() => process.kill(pid, 0));
  });
});

test("un pidfile huérfano de x11vnc o noVNC se borra; uno vivo se conserva", async () => {
  await withRuntime(async ({ dir, sh, spawn: start }) => {
    const stale = path.join(dir, "x11vnc.pid");
    const novnc = path.join(dir, "novnc.pid");
    await writeFile(stale, "888888\n");
    await writeFile(novnc, "not-a-pid\n");
    const gone = sh(["clear", "99"]);
    assert.equal(gone.status, 0, gone.stderr || gone.stdout);
    assert.equal(existsSync(stale), false);
    assert.equal(existsSync(novnc), false);

    const { pid } = await startNamedSleep(dir, start, "x11vnc");
    const live = path.join(dir, "x11vnc.pid");
    await writeFile(live, `${pid}\n`);
    const kept = sh(["pidfile", live, "x11vnc"]);
    assert.equal(kept.status, 0, kept.stderr || kept.stdout);
    assert.equal(existsSync(live), true);
  });
});

test("wait_for_x_display espera el socket y caduca si no aparece", async () => {
  await withRuntime(async ({ sock, sh }) => {
    const missing = sh(["wait", "99", "1"]);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /Xvfb no respondió/);
    await writeFile(sock, "listo");
    const ready = sh(["wait", "99", "1"]);
    assert.equal(ready.status, 0, ready.stderr || ready.stdout);
  });
});
