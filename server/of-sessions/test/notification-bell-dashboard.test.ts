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

test("La campana del dashboard usa las no vistas del CRM, pide 10 y no marca al abrir", { timeout: 180_000 }, async () => {
  const dir = path.join(tmpdir(), `fanlink-notif-bell-${Date.now()}`);
  await seed(dir);
  const port = await freePort();
  const server = await startDev(dir, port);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
    await page.getByTestId("insights-header").waitFor({ timeout: 90_000 });
    const creator = page.getByTestId("insights-filters").getByLabel("Creadora");
    // La opción de un <select> nativo queda hidden mientras el desplegable está cerrado.
    await creator.locator("option[value='jose']").waitFor({ state: "attached", timeout: 60_000 });
    await creator.selectOption("jose");

    const bell = page.getByRole("button", { name: "Notificaciones de Fanlink, 2 sin leer" });
    await bell.waitFor({ timeout: 30_000 });
    assert.equal(await page.getByRole("button", { name: /Notificaciones de OnlyFans, 99/ }).count(), 0);

    await bell.click();
    const panel = page.getByRole("heading", { name: "Notificaciones" });
    await panel.waitFor();
    const aside = page.locator("aside").filter({ has: panel });
    assert.equal(await aside.getByRole("button", { name: "Más" }).count(), 0);
    assert.equal(await aside.locator("ul").first().locator("li").count(), 10);
    assert.equal((await aside.getByRole("button", { name: /^Todo / }).innerText()).replace(/\s+/g, " ").trim(), "Todo 2");
    assert.equal((await aside.getByRole("button", { name: /^Propinas / }).innerText()).replace(/\s+/g, " ").trim(), "Propinas 2");
    assert.equal((await aside.getByRole("button", { name: /^OnlyFans / }).innerText()).replace(/\s+/g, " ").trim(), "OnlyFans 0");
    assert.equal(await aside.getByRole("button", { name: "Marcar leídas" }).isDisabled(), false);
    assert.equal(await aside.getByRole("button", { name: "Marcar leída", exact: true }).count(), 2);
    // Abrir no marca: tras un respiro siguen sin ver.
    await page.waitForTimeout(750);
    assert.equal(await aside.getByRole("button", { name: "Marcar leídas" }).isDisabled(), false);
    assert.equal(await page.getByRole("button", { name: "Notificaciones de Fanlink, 2 sin leer" }).count(), 1);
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
  // 15 propinas: las 13 más antiguas ya vistas. El panel debe mostrar las últimas 10 (8 vistas y 2 no).
  await pg.exec(`insert into of_notification (
      creator_id, notification_key, kind, body, fan_key, fan_name, fan_handle,
      synced_at, origin, first_seen_at, occurred_at
    )
    select 'jose', 'tip-' || n, 'tip', 'Propina ' || n, 'fan-' || n, 'Fan ' || n, 'fan' || n,
      now(), 'onlyfans', now(), now() - ((16 - n) * interval '1 hour')
    from generate_series(1, 15) n`);
  await pg.exec(`insert into of_notification_seen (creator_id, notification_key, user_id, seen_at)
    select 'jose', 'tip-' || n, 'seed', now()
    from generate_series(1, 13) n`);
  await pg.exec(`insert into of_notification_sync (creator_id, last_status, consecutive_failures, last_attempt_at, unread_counts)
    values ('jose', 'ok', 0, now(), '{"all":99,"tips":99,"onlyfans":99}'::jsonb)`);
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
    FANLINK_NOTIF_MARK_READ: "true",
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
