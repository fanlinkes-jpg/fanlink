import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, chmod, rm, stat, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const helper = path.join(root, "deploy/backup.sh");

async function withDir(run) {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-backup-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function sh(script, env = {}) {
  return spawnSync("sh", ["-c", script], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

async function writeDockerStub(bin, body) {
  await mkdir(bin, { recursive: true });
  const file = path.join(bin, "docker");
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

test("umask 077 y chmod 700 en el directorio de copias", async () => {
  await withDir(async (dir) => {
    const destRoot = path.join(dir, "backups");
    const composeDir = path.join(dir, "compose");
    await mkdir(composeDir);
    const bin = path.join(dir, "bin");
    await writeDockerStub(
      bin,
      `
cmd=$1
shift || true
if [ "$cmd" = "volume" ] && [ "$1" = "inspect" ]; then exit 0; fi
if [ "$cmd" = "compose" ] && [ "$1" = "ps" ]; then exit 0; fi
if [ "$cmd" = "compose" ] && [ "$1" = "exec" ]; then
  echo "pgdump-bytes"
  exit 0
fi
if [ "$cmd" = "inspect" ]; then exit 0; fi
if [ "$cmd" = "run" ]; then
  backup=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "-v" ]; then
      shift
      dest=\${1##*:}
      src=\${1%:*}
      if [ "$dest" = "/backup" ]; then
        backup=$src
      fi
    fi
    shift || true
  done
  if [ -n "$backup" ]; then
    echo data > "$backup/fanlink-data.tgz"
  fi
  exit 0
fi
exit 0
`,
    );
    const result = sh(`PATH="${bin}:$PATH" FANLINK_COMPOSE_DIR="${composeDir}" BACKUP_DIR="${destRoot}" sh "${helper}"`);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const rootStat = await stat(destRoot);
    assert.equal(rootStat.mode & 0o777, 0o700);
    const stamp = (await readdir(destRoot))[0];
    const destStat = await stat(path.join(destRoot, stamp));
    assert.equal(destStat.mode & 0o777, 0o700);
    assert.match(result.stdout, /backup listo:/);
  });
});

test("falla con código 2 si el volumen no existe", async () => {
  await withDir(async (dir) => {
    const composeDir = path.join(dir, "compose");
    const destRoot = path.join(dir, "backups");
    await mkdir(composeDir);
    const bin = path.join(dir, "bin");
    await writeDockerStub(
      bin,
      `
if [ "$1" = "volume" ] && [ "$2" = "inspect" ]; then
  echo "Error: No such volume" >&2
  exit 1
fi
if [ "$1" = "compose" ] && [ "$2" = "ps" ]; then exit 0; fi
exit 0
`,
    );
    const result = sh(`PATH="${bin}:$PATH" FANLINK_COMPOSE_DIR="${composeDir}" BACKUP_DIR="${destRoot}" sh "${helper}"`);
    assert.equal(result.status, 2, result.stderr || result.stdout);
    assert.match(result.stderr, /volumen .* no existe/);
  });
});

test("falla con código 3 si la copia de Postgres sale vacía", async () => {
  await withDir(async (dir) => {
    const composeDir = path.join(dir, "compose");
    const destRoot = path.join(dir, "backups");
    await mkdir(composeDir);
    const bin = path.join(dir, "bin");
    await writeDockerStub(
      bin,
      `
if [ "$1" = "volume" ] && [ "$2" = "inspect" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "ps" ]; then exit 0; fi
if [ "$1" = "compose" ] && [ "$2" = "exec" ]; then
  exit 0
fi
exit 0
`,
    );
    const result = sh(`PATH="${bin}:$PATH" FANLINK_COMPOSE_DIR="${composeDir}" BACKUP_DIR="${destRoot}" sh "${helper}"`);
    assert.equal(result.status, 3, result.stderr || result.stdout);
    assert.match(result.stderr, /copia de Postgres ha salido vacía/);
  });
});

test("el tar del volumen no incluye data/backups", async () => {
  await withDir(async (dir) => {
    const destRoot = path.join(dir, "backups");
    const composeDir = path.join(dir, "compose");
    const logFile = path.join(dir, "docker-run.txt");
    await mkdir(composeDir);
    const bin = path.join(dir, "bin");
    const stub = [
      "cmd=$1",
      "shift || true",
      'if [ "$cmd" = "volume" ] && [ "$1" = "inspect" ]; then exit 0; fi',
      'if [ "$cmd" = "compose" ] && [ "$1" = "ps" ]; then exit 0; fi',
      'if [ "$cmd" = "compose" ] && [ "$1" = "exec" ]; then echo "pgdump-bytes"; exit 0; fi',
      'if [ "$cmd" = "inspect" ]; then exit 0; fi',
      'if [ "$cmd" = "run" ]; then',
      `  printf "%s\\n" "$*" > ${logFile}`,
      "  backup=",
      '  while [ "$#" -gt 0 ]; do',
      '    if [ "$1" = "-v" ]; then',
      "      shift",
      '      dest=${1##*:}',
      '      if [ "$dest" = "/backup" ]; then backup=${1%:*}; fi',
      "    fi",
      "    shift || true",
      "  done",
      '  if [ -n "$backup" ]; then echo data > "$backup/fanlink-data.tgz"; fi',
      "  exit 0",
      "fi",
      "exit 0",
    ].join("\n");
    await writeDockerStub(bin, stub);
    const result = sh(`PATH="${bin}:$PATH" FANLINK_COMPOSE_DIR="${composeDir}" BACKUP_DIR="${destRoot}" sh "${helper}"`);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const { readFile } = await import("node:fs/promises");
    const logged = await readFile(logFile, "utf8");
    assert.match(logged, /--exclude=backups/);
  });
});

test("sin contenedor app, el volumen es fanlink_fanlink-data aunque la carpeta del compose se llame de otra forma", async () => {
  await withDir(async (dir) => {
    const destRoot = path.join(dir, "backups");
    const composeDir = path.join(dir, "otra-carpeta");
    const logFile = path.join(dir, "volumes.txt");
    await mkdir(composeDir);
    const bin = path.join(dir, "bin");
    const stub = [
      "cmd=$1",
      "shift || true",
      `if [ "$cmd" = "volume" ] && [ "$1" = "inspect" ]; then echo "inspect $2" >> ${logFile}; exit 0; fi`,
      'if [ "$cmd" = "compose" ] && [ "$1" = "ps" ]; then exit 0; fi',
      'if [ "$cmd" = "compose" ] && [ "$1" = "exec" ]; then echo "pgdump-bytes"; exit 0; fi',
      'if [ "$cmd" = "run" ]; then',
      `  printf "run %s\\n" "$*" >> ${logFile}`,
      "  backup=",
      '  while [ "$#" -gt 0 ]; do',
      '    if [ "$1" = "-v" ]; then',
      "      shift",
      '      dest=${1##*:}',
      '      if [ "$dest" = "/backup" ]; then backup=${1%:*}; fi',
      "    fi",
      "    shift || true",
      "  done",
      '  if [ -n "$backup" ]; then echo data > "$backup/fanlink-data.tgz"; fi',
      "  exit 0",
      "fi",
      "exit 0",
    ].join("\n");
    await writeDockerStub(bin, stub);
    const result = sh(`PATH="${bin}:$PATH" FANLINK_COMPOSE_DIR="${composeDir}" BACKUP_DIR="${destRoot}" sh "${helper}"`);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const { readFile } = await import("node:fs/promises");
    const logged = await readFile(logFile, "utf8");
    assert.match(logged, /^inspect fanlink_fanlink-data$/m);
    assert.match(logged, /-v fanlink_fanlink-data:\/data:ro/);
    assert.doesNotMatch(logged, /otra-carpeta_fanlink-data/);
  });
});
