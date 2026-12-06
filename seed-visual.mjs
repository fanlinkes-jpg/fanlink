import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const root = "/workspace/fanlink-cdf-ui-local";
const dir = "/tmp/fanlink-ui-visual/data";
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
  { id: "cpreview", name: "Preview", nick: "Preview", handle: "@preview", platform: "OnlyFans", city: "España", subscribers: 10, revenue30: null, growth: 0, split: 25, status: "activa", hue: 200, proxy: "", tag: "vip", staff: [] },
  { id: "c-alba", name: "Alba", nick: "Alba", handle: "@alba", platform: "OnlyFans", city: "España", subscribers: 10, revenue30: null, growth: 0, split: 25, status: "activa", hue: 40, proxy: "", tag: "general", staff: [] },
];
await pg.query(
  "insert into workspace_state (id, state, version, updated_by) values (1, $1::jsonb, 1, 'dueña') on conflict (id) do update set state = excluded.state",
  [JSON.stringify({
    agency: "Fanlink Management",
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
await pg.exec(`insert into workspace_member (user_id) values ('dev-user') on conflict do nothing`);
await pg.exec(`insert into staff_profile (user_id, display_name, role, perms, level) values ('dev-user', 'Dueña', 'owner', '["mensajes","precios","vault","campanas","analitica","equipo","ajustes"]'::jsonb, 'owner') on conflict do nothing`);
await pg.exec(`insert into of_chat_thread (
  creator_id, thread_key, fan_key, fan_name, fan_handle, last_message_at, excerpt, unread, synced_at, origin, last_from_fan
) values (
  'cpreview', '7', '7', 'Fan Uno', 'fanuno', '2026-11-20T12:00:00Z', 'hola', 0, now(), 'onlyfans', true
) on conflict do nothing`);
for (let index = 0; index < 8; index += 1) {
  const sentAt = new Date(Date.UTC(2026, 10, 1) + index * 3600 * 1000).toISOString();
  await pg.query(
    `insert into of_chat_message (
       creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, origin
     ) values ('cpreview', $1, '7', '7', $2, $3, $4, now(), 'onlyfans')
     on conflict do nothing`,
    [`m${index}`, index % 2 === 1, `Mensaje de prueba número ${index}`, sentAt],
  );
}
await pg.close();
console.log("seeded");
