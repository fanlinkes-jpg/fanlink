import assert from "node:assert/strict";
import { mkdtemp, readlink, rm, stat, symlink, unlink, utimes } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { chromeMainPids, headedEnvironment, HEADED, waitUntil } from "./chrome-real.ts";
import { createPlaywrightFactory } from "../sessions/browser-factory.ts";
import { messages } from "../messages.ts";
import {
  OWNER_FILE,
  profileOwnerFresh,
  readProfileOwner,
  releaseStaleProfileLock,
  waitForProfileLock,
  writeProfileOwner,
} from "../sessions/profile-lock.ts";

test("un cerrojo de otro host con .fanlink-owner fresco no se limpia; sin owner o con owner viejo, sí", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-owner-"));
  const linux = { hostname: "contenedor-nuevo", platform: "linux" as const, alive: () => false, cmdline: () => null };
  try {
    const lock = path.join(dir, "SingletonLock");
    // --force-recreate normal: sin fichero de propietario → se limpia.
    await symlink("contenedor-viejo-123", lock);
    assert.equal(await releaseStaleProfileLock(dir, { ...linux, ownerAgeMs: async () => null }), "pid-muerto");
    await assert.rejects(() => readlink(lock));
    // Owner viejo (sin refresco hace 31 s) → se limpia.
    await symlink("contenedor-viejo-123", lock);
    assert.equal(await releaseStaleProfileLock(dir, { ...linux, ownerAgeMs: async () => 31_000 }), "pid-muerto");
    await assert.rejects(() => readlink(lock));
    // Owner fresco (otro contenedor aún vivo) → vivo, y la vista lo da por ajeno.
    await symlink("contenedor-viejo-123", lock);
    assert.equal(await releaseStaleProfileLock(dir, { ...linux, ownerAgeMs: async () => 5_000 }), "vivo");
    assert.equal(await readlink(lock), "contenedor-viejo-123");
    assert.equal(await waitForProfileLock(dir, () => false, 0, { ...linux, ownerAgeMs: async () => 5_000 }), "ajeno");
    // Mismo hostname: el pid manda aunque el owner sea fresco.
    await unlink(lock);
    await symlink("contenedor-nuevo-123", lock);
    assert.equal(await releaseStaleProfileLock(dir, { ...linux, ownerAgeMs: async () => 5_000 }), "pid-muerto");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("el fichero de propietario: un owner del mismo host con pid muerto no cuenta como fresco", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-owner-"));
  try {
    assert.equal(await profileOwnerFresh(dir), false);
    await writeProfileOwner(dir);
    assert.equal(await profileOwnerFresh(dir), true);
    assert.deepEqual((await readProfileOwner(dir))?.pid, process.pid);
    assert.equal((await stat(path.join(dir, OWNER_FILE))).mode & 0o777, 0o600);
    await writeProfileOwner(dir, hostname(), 2 ** 22 + 7);
    assert.equal(await profileOwnerFresh(dir, { alive: () => false }), false);
    await writeProfileOwner(dir, "otro-contenedor", 99_999);
    assert.equal(await profileOwnerFresh(dir, { alive: () => false }), true, "otro host: su pid no se ve");
    const old = new Date(Date.now() - 31_000);
    await utimes(path.join(dir, OWNER_FILE), old, old);
    assert.equal(await profileOwnerFresh(dir), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// SingletonLock solo lo crea Chrome con ventana (el headless shell no): estos van con Xvfb.
const headed = await headedEnvironment();
after(() => headed?.stop());
const headedSkip = headed ? false : HEADED ? "sin Xvfb" : "FANLINK_FP_HEADED=1 (Chrome con ventana sobre Xvfb); se ejecutó en el box";

test(
  "Chrome vivo y su cerrojo reescrito a otro host: el segundo lanzamiento por la fábrica falla con profileInUse y queda un solo Chrome",
  { timeout: 90_000, skip: headedSkip },
  async () => {
    const base = await mkdtemp(path.join(tmpdir(), "fanlink-owner-e2e-"));
    const dir = path.join(base, "profiles", "acc1");
    const factory = createPlaywrightFactory();
    const first = await factory.launchPersistentContext(dir, { headless: false });
    try {
      await waitUntil(async () => (await readProfileOwner(dir)) !== null);
      assert.equal(chromeMainPids(dir).length, 1);
      const lock = path.join(dir, "SingletonLock");
      await unlink(lock).catch(() => undefined);
      await symlink("otrohost-99999", lock);
      await assert.rejects(() => factory.launchPersistentContext(dir, { headless: false }), (error: unknown) => error instanceof Error && error.message === messages.profileInUse);
      assert.equal(chromeMainPids(dir).length, 1, "un solo proceso principal con ese --user-data-dir");
      assert.equal(await readlink(lock), "otrohost-99999", "el cerrojo no se ha tocado");
      // --force-recreate normal: el contenedor viejo ya no está; su cerrojo y su
      // .fanlink-owner quedan sin refresco desde hace más de 30 s. Se limpia y abre.
      await first.close();
      await unlink(lock).catch(() => undefined);
      await symlink("contenedor-viejo-99999", lock);
      await writeProfileOwner(dir, "contenedor-viejo", 99_999);
      const old = new Date(Date.now() - 31_000);
      await utimes(path.join(dir, OWNER_FILE), old, old);
      const reopened = await factory.launchPersistentContext(dir, { headless: false });
      assert.equal(chromeMainPids(dir).length, 1);
      await waitUntil(async () => (await readProfileOwner(dir))?.pid === process.pid);
      await reopened.close();
    } finally {
      await first.close().catch(() => undefined);
      await rm(base, { recursive: true, force: true });
    }
  },
);

test(
  "tras un cierre ordenado no queda .fanlink-owner y el perfil se vuelve a abrir",
  { timeout: 90_000 },
  async () => {
    const base = await mkdtemp(path.join(tmpdir(), "fanlink-owner-e2e-"));
    const dir = path.join(base, "p");
    const factory = createPlaywrightFactory();
    try {
      const first = await factory.launchPersistentContext(dir, { headless: true });
      await waitUntil(async () => (await readProfileOwner(dir)) !== null);
      await first.close();
      await waitUntil(async () => (await readProfileOwner(dir)) === null);
      const again = await factory.launchPersistentContext(dir, { headless: true });
      await again.close();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  },
);

