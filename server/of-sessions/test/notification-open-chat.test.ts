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

test("«Abrir chat» desde una notificación abre el hilo correcto y cambia de creadora si hace falta", { timeout: 120_000 }, async () => {
  const dir = path.join(tmpdir(), `fanlink-open-chat-${Date.now()}`);
  await seed(dir);
  const port = await freePort();
  const server = await startDev(dir, port);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
      localStorage.setItem("fanlink:alert-prefs", JSON.stringify({
        kinds: { mensaje: true, compra: true, suscripcion: true, propina: true, whale: true },
        sound: false,
        system: false,
      }));
    });
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    const column = page.getByRole("complementary", { name: "Creadoras" });
    await column.getByRole("button", { name: "Allison Miller" }).waitFor();
    await column.getByRole("button", { name: "Allison Miller" }).click();
    await column.locator("[aria-current='true']").waitFor();
    assert.equal(await column.locator("[aria-current='true']").getAttribute("data-creator-row"), "allison");

    await page.getByTestId("live-alerts-button").waitFor();
    // La primera lectura es la línea base (no avisa). El aviso de Nora tiene first_seen_at en el futuro, así que sale en el siguiente ciclo (20 s).
    await page.getByTestId("live-alerts-unread").waitFor({ timeout: 45_000 });
    await page.getByTestId("live-alerts-button").click();
    const panel = page.getByTestId("live-alerts-panel");
    await panel.getByText("Nora se ha suscrito").waitFor();
    await panel.getByText("Jose").waitFor();
    await panel.getByRole("button", { name: "Abrir chat" }).click();

    await page.waitForURL(/\/mensajes/);
    await column.locator("[aria-current='true'][data-creator-row='jose']").waitFor({ timeout: 15_000 });
    assert.equal(await column.locator("[aria-current='true']").getAttribute("data-creator-row"), "jose");
    const fanHeader = page.getByRole("button", { name: "Opciones del fan" });
    await fanHeader.waitFor({ timeout: 15_000 });
    assert.match((await fanHeader.innerText()).trim(), /^Nora$/);
    await page.getByText("@nora").first().waitFor();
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
    { id: "allison", name: "Allison Miller", handle: "@allison", platform: "onlyfans", city: "España", subscribers: 0, revenue30: null, growth: 0, split: 25, status: "activa", hue: 40, proxy: "", staff: [] },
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
  // Ana quedaría la primera si «Abrir chat» no eligiera el hilo de la notificación.
  await pg.exec(`insert into of_chat_thread (
    creator_id, thread_key, fan_key, fan_name, fan_handle, last_message_at, excerpt, unread, synced_at, origin
  ) values
    ('jose', 'fan-ana', 'fan-ana', 'Ana', 'ana', now() - interval '1 hour', 'hola ana', 1, now(), 'onlyfans'),
    ('jose', 'fan-nora', 'fan-nora', 'Nora', 'nora', now(), 'hola nora', 0, now(), 'onlyfans'),
    ('allison', 'fan-mia', 'fan-mia', 'Mia', 'mia', now(), 'hola mia', 0, now(), 'onlyfans')`);
  await pg.exec(`insert into of_notification_sync (creator_id, last_status, consecutive_failures, last_attempt_at, unread_counts)
    values
      ('jose', 'ok', 0, now(), '{"all":1}'::jsonb),
      ('allison', 'ok', 0, now(), '{"all":0}'::jsonb)`);
  // first_seen_at en el futuro: la primera lectura del feed no lo incluye como aviso (es la línea base),
  // y el ciclo de 20 s sí lo ve porque sigue siendo posterior a `since`.
  await pg.exec(`insert into of_notification (
      creator_id, notification_key, kind, body, fan_key, fan_name, fan_handle, thread_key,
      synced_at, origin, first_seen_at, occurred_at
    ) values (
      'jose', 'sub-nora', 'subscription', 'Nueva suscripción', 'fan-nora', 'Nora', 'nora', 'fan-nora',
      now(), 'onlyfans', now() + interval '1 hour', now() + interval '1 hour'
    )`);
  await pg.close();
  const store = new AccountStore(path.join(dir, "accounts.json"));
  await store.init();
  await store.create("Jose", "jose");
  await store.create("Allison", "allison");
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
  const deadline = Date.now() + 30_000;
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
