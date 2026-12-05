import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { chromium } from "playwright";
import { AccountStore } from "../store/account-store.ts";
import { assertDevPortFree } from "../../../src/lib/dev-test-server.ts";

const root = path.resolve(import.meta.dirname, "../../..");

test("una suscripción solo con el @usuario muestra la burbuja y abre el chat correcto", { timeout: 180_000 }, async () => {
  const dir = path.join(tmpdir(), `fanlink-chat-notif-handle-${Date.now()}`);
  await seed(dir);
  const port = await freePort();
  const server = await startDev(dir, port);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    const button = page.getByRole("button", { name: /^Notificaciones/ });
    await button.waitFor({ timeout: 60_000 });
    await button.click();
    const panel = page.getByRole("heading", { name: "Notificaciones", exact: true });
    await panel.waitFor();
    await page.getByText("acaba de reiniciar su suscripción").waitFor({ timeout: 15_000 });
    const bubble = page.getByRole("button", { name: "Abrir chat" });
    await bubble.waitFor();
    assert.equal(await bubble.count(), 1);
    await bubble.click();
    const fanHeader = page.getByRole("button", { name: "Opciones del fan" });
    await fanHeader.waitFor({ timeout: 15_000 });
    assert.match((await fanHeader.innerText()).trim(), /^Alex$/);
    await page.getByText("@u453632410").first().waitFor();
  } finally {
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
    await rm(dir, { recursive: true, force: true });
  }
});

async function seed(dir: string): Promise<void> {
  const pgDir = path.join(dir, "pglite");
  await mkdir(pgDir, { recursive: true });
  const pg = new PGlite(pgDir);
  await pg.waitReady;
  await pg.exec("create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())");
  const folder = path.join(root, "migrations");
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    await pg.exec(await readFile(path.join(folder, name), "utf8"));
    await pg.query("insert into _migrations (name) values ($1) on conflict do nothing", [name]);
  }
  const creators = [
    { id: "jose", name: "Jose", handle: "@jose", platform: "onlyfans", city: "España", subscribers: 0, revenue30: null, growth: 0, split: 25, status: "activa", hue: 0, proxy: "", staff: [] },
  ];
  await pg.query(
    "insert into workspace_state (id, state, version, updated_by) values (1, $1::jsonb, 1, 'dev-user')",
    [JSON.stringify({
      agency: "Fanlink",
      creators,
      fans: [],
      messages: [],
      vault: [],
      scripts: [],
      lists: [],
      campaigns: [],
      employees: [],
      links: [],
      automations: [],
      history: [],
      stopWords: [],
      copilot: true,
      translate: true,
      adaptPrices: true,
      notifyShifts: true,
    })],
  );
  // Ana quedaría la primera si la burbuja no resolviera el @usuario del aviso.
  await pg.exec(`insert into of_chat_thread (
    creator_id, thread_key, fan_key, fan_name, fan_handle, last_message_at, excerpt, unread, synced_at, origin
  ) values
    ('jose', 'fan-ana', 'fan-ana', 'Ana', 'ana', now() - interval '1 hour', 'hola ana', 1, now(), 'onlyfans'),
    ('jose', '453632410', '453632410', 'Alex', 'u453632410', now(), 'hola alex', 0, now(), 'onlyfans')`);
  await pg.exec(`insert into of_notification_sync (creator_id, last_status, consecutive_failures, last_attempt_at, unread_counts)
    values ('jose', 'ok', 0, now(), '{"all":1,"subscriptions":1}'::jsonb)`);
  await pg.exec(`insert into of_notification (
      creator_id, notification_key, kind, body, fan_key, fan_name, fan_handle, thread_key,
      synced_at, origin, first_seen_at, occurred_at
    ) values (
      'jose', 'sub-alex', 'subscription', 'acaba de reiniciar su suscripción', null, null, 'u453632410', null,
      now(), 'onlyfans', now(), now()
    )`);
  await pg.close();
  const store = new AccountStore(path.join(dir, "accounts.json"));
  await store.init();
  await store.create("Jose", "jose");
}

async function startDev(dir: string, port: number): Promise<ChildProcess> {
  await assertDevPortFree();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VITE_AUTH_ENABLED: "false",
    FANLINK_DATA_DIR: dir,
    FANLINK_PGLITE_DIR: path.join(dir, "pglite"),
    FANLINK_SYNC_ENABLED: "false",
    FANLINK_HISTORY_ENABLED: "false",
  };
  delete env.DATABASE_URL;
  return spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: root,
    env,
    stdio: "ignore",
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const chosen = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(chosen));
    });
  });
}

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  let last = "sin respuesta";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok || response.status < 500) return;
      last = String(response.status);
    } catch (err) {
      last = err instanceof Error ? err.message : "error";
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`el servidor no arrancó: ${last}`);
}
