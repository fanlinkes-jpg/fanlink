# Medición de la caché del navegador (fase 1)

Medido el 5 de diciembre de 2026 (Europe/Madrid). «Antes» = `origin/main` (`9003a54`); «después» = `feat/client-cache`.

## Qué es y qué no es

- Entorno **sintético y local**: Vite en modo desarrollo (sin minificar), Chromium sin pantalla, una creadora de prueba con 30 hilos de 20 mensajes en PGlite, sin sincronización con OnlyFans (`FANLINK_SYNC_ENABLED=false`), autenticación apagada (`VITE_AUTH_ENABLED=false`). Sin red móvil ni latencia real.
- El box estaba compartido y a ratos muy cargado: **los tiempos en ms son ruidosos**; el **número de peticiones es fiable** (se cuenta cada llamada a `/_serverFn`).
- Pestaña oculta simulada forzando `document.visibilityState = "hidden"` y emitiendo `visibilitychange`; no es una pestaña realmente en segundo plano.
- Repeticiones: antes n=2 (una con una versión anterior del guion sin cambio de pantalla válido, por eso el cambio de pantalla antes es n=1), después n=2. Un tercer «antes» falló al arrancar (PGlite / servidor de desarrollo) y no se cuenta.
- **No medido:** bytes transferidos, tiempo hasta quitar el Splash con sesión real, latencia de un mensaje nuevo, tamaño de IndexedDB, memoria, móvil, producción. Hay que medirlos en un entorno con sesión real antes de dar cifras de ahorro.

## Resultados

Peticiones a funciones de servidor, ventana de 60 s con la pestaña **visible** en `/mensajes`:

| Función | Antes | Después |
|---|---|---|
| `listCreatorChats` | 15 / 15 | 11 / 12 |
| `listCreatorSessions` | 28 / 29 | 29 / 30 |
| `loadWorkspace` | 14 / 15 | 14 / 15 |
| `saveWorkspace` | 14 / 15 | 14 / 15 |
| `listChatFanCards` | 4 / 4 | 4 / 4 |
| notificaciones (`listCreatorNotifications` + `loadAlertFeedFn`) | 6 / 6 | 6 / 6 |
| **Total** | 81 / 84 | 78 / 82 |

Ventana de 60 s con la pestaña **oculta**:

| Función | Antes | Después |
|---|---|---|
| `listCreatorChats` | 15 / 15 | 0 / 0 |
| `loadWorkspace` + `saveWorkspace` | 28 / 29 | 0 / 0 |
| `listChatFanCards` | 4 / 4 | 0 / 0 |
| `listCreatorNotifications` | 3 / 3 | 0 / 0 |
| `listCreatorSessions` + `loadAlertFeedFn` | 2 / 2 | 1 / 1 (`loadAlertFeedFn`) |
| **Total** | 52 / 53 | 1 / 1 |

Cambio de pantalla `/mensajes` → `/notificaciones` → `/mensajes` (ventana de ~9 s, navegación del router):

| | Antes (n=1) | Después (n=2) |
|---|---|---|
| Peticiones en la ventana | 28 | 19 / 19 |
| `listCreatorChats` | 7 | 2 / 2 |
| `listCreatorSessions` | 6 | 3 / 3 |
| Tiempo hasta ver el primer hilo al volver a `/mensajes` | 510 ms | 15 / 19 ms |

Reapertura (pestaña nueva en el mismo perfil, hasta ver el primer hilo): antes 1550 / 1080 ms, después 784 / 1100 ms. **Sin diferencia concluyente**: el ruido es mayor que el efecto, y en modo local sin autenticación la ganancia esperada (quitar el Splash con el espacio guardado) no se ejercita igual que en producción.

## Observaciones

- La bandeja baja de 15 a 11-12 peticiones por minuto porque el sondeo de 20 s del menú ya no existe aparte del de 5 s. El resto de funciones con la pestaña visible no cambia.
- `saveWorkspace` sale 14-15 veces por minuto **también en main** con este entorno. No lo he investigado; conviene mirarlo aparte (parece que cada lectura provoca un guardado en el modo local).
- `listCreatorSessions` sale ~29/min en ambos: la cuenta de prueba queda en «login pendiente» y el sondeo ocupado es de unos 2 s. No es un efecto de la caché.

## Guion

`node --experimental-strip-types measure.ts <ruta del repo> <puerto> <etiqueta>` (necesita `playwright` y `@electric-sql/pglite` del repo; en un repo recién clonado, `npm ci`).

```ts
// Medición local: peticiones a funciones de servidor por ventana de tiempo. Uso: node --experimental-strip-types measure.ts <repo> <port> <label>
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const [repo, portText, label] = process.argv.slice(2);
const port = Number(portText);
const require = createRequire(path.join(repo, "package.json"));
const { PGlite } = require("@electric-sql/pglite");
const { chromium } = require("playwright");
const { AccountStore } = await import(path.join(repo, "server/of-sessions/store/account-store.ts"));

const dir = path.join(process.env.TMPDIR ?? "/tmp", `fanlink-measure-${label}-${Date.now()}`);
await mkdir(path.join(dir, "pglite"), { recursive: true });
const pg = new PGlite(path.join(dir, "pglite"));
await pg.waitReady;
await pg.exec("create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())");
for (const name of (await readdir(path.join(repo, "migrations"))).filter((n: string) => n.endsWith(".sql")).sort()) {
  await pg.exec(await readFile(path.join(repo, "migrations", name), "utf8"));
  await pg.query("insert into _migrations (name) values ($1) on conflict do nothing", [name]);
}
for (let t = 0; t < 30; t += 1) {
  await pg.query(`insert into of_chat_thread (creator_id, thread_key, fan_key, fan_name, fan_handle, last_message_at, excerpt, unread, synced_at, origin, last_from_fan)
    values ('cpreview', $1, $1, $2, $3, $4, 'hola', 1, now(), 'onlyfans', true)`, [String(t + 1), `Fan ${t + 1}`, `fan${t + 1}`, new Date(Date.UTC(2026, 10, 20, 12, t)).toISOString()]);
  for (let m = 0; m < 20; m += 1) {
    await pg.query(`insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, origin, seen)
      values ('cpreview', $1, $2, $2, $3, $4, $5, now(), 'onlyfans', true)`, [`m${t}-${m}`, String(t + 1), m % 2 === 0, `mensaje ${m} del hilo ${t}`, new Date(Date.UTC(2026, 10, 20, 10, m)).toISOString()]);
  }
}
await pg.close();
const store = new AccountStore(path.join(dir, "accounts.json"));
await store.init();
await store.create("Preview", "cpreview");

const env: NodeJS.ProcessEnv = { ...process.env, VITE_AUTH_ENABLED: "false", FANLINK_DATA_DIR: dir, FANLINK_PGLITE_DIR: path.join(dir, "pglite"), FANLINK_SYNC_ENABLED: "false", FANLINK_HISTORY_ENABLED: "false" };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: repo, env, stdio: "ignore" });
const base = `http://127.0.0.1:${port}`;
const results: Record<string, unknown> = { label };
try {
  const deadline = Date.now() + 120_000;
  for (;;) {
    try { const r = await fetch(`${base}/`); if (r.status < 500) break; } catch { /* aún no */ }
    if (Date.now() > deadline) throw new Error("no arranca");
    await new Promise((r) => setTimeout(r, 500));
  }
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const log: Array<{ at: number; fn: string }> = [];
  context.on("request", (req: { url(): string }) => {
    const url = req.url();
    if (!url.startsWith(`${base}/_serverFn`)) return;
    const id = decodeURIComponent(url.slice(`${base}/_serverFn/`.length).split("?")[0]);
    let fn = id;
    try { fn = JSON.parse(Buffer.from(id, "base64url").toString("utf8")).export ?? id; } catch { /* id opaco */ }
    log.push({ at: Date.now(), fn: String(fn).replace(/_createServerFn_handler$/, "") });
  });
  const count = (from: number, to: number) => {
    const out: Record<string, number> = {};
    for (const row of log) if (row.at >= from && row.at < to) out[row.fn] = (out[row.fn] ?? 0) + 1;
    return out;
  };
  // Calentar Vite (primera compilación) para no medir el bundler.
  await page.goto(`${base}/mensajes`, { waitUntil: "domcontentloaded" });
  await page.getByText("Fan 30").first().waitFor({ timeout: 240_000 });
  await page.waitForTimeout(5_000);

  // 1) Reapertura: pestaña nueva en el mismo perfil, hasta ver el primer hilo.
  await page.close();
  const reopen = await context.newPage();
  const t0 = Date.now();
  await reopen.goto(`${base}/mensajes`, { waitUntil: "domcontentloaded" });
  await reopen.getByText("Fan 30").first().waitFor({ timeout: 120_000 });
  results.reopenToFirstThreadMs = Date.now() - t0;

  // 2) 60 s visible en /mensajes.
  await reopen.waitForTimeout(3_000);
  let from = Date.now();
  await reopen.waitForTimeout(60_000);
  results.visible60s = count(from, Date.now());

  // 3) Cambio de pantalla dentro de la app (navegación del router, sin recargar): /mensajes → otra → /mensajes.
  const hrefs: string[] = await reopen.evaluate(() => [...document.querySelectorAll("a[href^='/']")].map((a) => (a as HTMLAnchorElement).getAttribute("href") ?? ""));
  results.navHrefs = [...new Set(hrefs)].slice(0, 20);
  const other = ["/conectar", "/creadoras", "/guiones", "/notificaciones", "/listas", "/enlaces"].find((h) => hrefs.some((x) => x === h || x.startsWith(h + "?")));
  results.switchedVia = other ?? null;
  if (other) {
    from = Date.now();
    await reopen.locator(`a[href^='${other}']`).first().click();
    await reopen.waitForURL((u: URL) => u.pathname.startsWith(other), { timeout: 30_000 });
    await reopen.waitForTimeout(4_000);
    await reopen.locator("a[href^='/mensajes']").first().click();
    await reopen.waitForURL((u: URL) => u.pathname.startsWith("/mensajes"), { timeout: 30_000 });
    const tSwitch = Date.now();
    await reopen.getByText("Fan 30").first().waitFor({ timeout: 60_000 });
    results.switchBackToFirstThreadMs = Date.now() - tSwitch;
    await reopen.waitForTimeout(4_000);
    results.tabSwitch_total_window = count(from, Date.now());
    results.tabSwitch_window_ms = Date.now() - from;
  }

  // 4) 60 s con la pestaña oculta (se fuerza visibilityState=hidden y se emite el evento).
  await reopen.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  from = Date.now();
  await reopen.waitForTimeout(60_000);
  results.hidden60s = count(from, Date.now());
  await browser.close();
} finally {
  server.kill("SIGTERM");
}
await writeFile(path.join(path.dirname(new URL(import.meta.url).pathname), `result-${label}.json`), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
```
