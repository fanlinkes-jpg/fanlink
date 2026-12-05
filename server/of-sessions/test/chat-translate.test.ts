import assert from "node:assert/strict";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { chromium, type Page } from "playwright";
import { AccountStore } from "../store/account-store.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const port = 18743;

/**
 * Translator y LanguageDetector falsos con la forma de los de Chrome. El paquete en>es hay que descargarlo, y
 * solo se deja crear durante un clic (como exige Chrome); la descarga emite progreso.
 */
const MOCK = `
  window.__packs = new Set(["es>en"]);
  window.__gesture = false;
  window.__created = [];
  const gestureMs = Number(localStorage.getItem("__gestureMs") || 3000);
  window.__detector = false;
  window.__log = [];
  window.addEventListener("pointerdown", () => { window.__gesture = true; setTimeout(() => { window.__gesture = false; }, gestureMs); }, true);
  window.addEventListener("keydown", () => { window.__gesture = true; setTimeout(() => { window.__gesture = false; }, gestureMs); }, true);
  Object.defineProperty(navigator, "userActivation", { get: () => ({ isActive: window.__gesture }) });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  window.Translator = {
    availability: async ({ sourceLanguage, targetLanguage }) => window.__packs.has(sourceLanguage + ">" + targetLanguage) ? "available" : "downloadable",
    create: async ({ sourceLanguage, targetLanguage, monitor }) => {
      const key = sourceLanguage + ">" + targetLanguage;
      window.__log.push("translator:" + key + ":" + window.__gesture);
      if (!window.__packs.has(key)) {
        if (!window.__gesture) { const error = new Error("needs gesture"); error.name = "NotAllowedError"; throw error; }
        const listeners = [];
        monitor && monitor({ addEventListener: (_t, l) => listeners.push(l) });
        for (const loaded of [0.3, 0.7, 1]) { listeners.forEach((l) => l({ loaded })); await wait(250); }
        window.__packs.add(key);
      }
      window.__created.push(key);
      return { translate: async (text) => "[" + targetLanguage + "] " + text };
    },
  };
  window.LanguageDetector = {
    availability: async () => window.__detector ? "available" : "downloadable",
    create: async () => {
      if (!window.__detector) {
        window.__log.push("detector:" + window.__gesture);
        if (!window.__gesture) { const error = new Error("needs gesture"); error.name = "NotAllowedError"; throw error; }
        await wait(100);
        window.__detector = true;
      }
      return { detect: async (text) => [{ detectedLanguage: /\\b(hello|you|miss|the|how)\\b/i.test(text) ? "en" : "es", confidence: 0.95 }] };
    },
  };
`;

test("traductor: automática, icono por mensaje, descarga con clic y compositor sin envío", async () => {
  const dir = path.join(tmpdir(), `fanlink-translate-${Date.now()}`);
  await seed(dir);
  const server = startDev(dir);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(MOCK);
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Fan Uno/ }).click();
    const fanMessage = page.locator("[data-message-id='f1']");
    await fanMessage.waitFor({ timeout: 60_000 });
    assert.equal(await page.locator("[data-translated]").count(), 0, "sin traducción automática no se traduce nada");
    assert.equal(await fanMessage.getByRole("button", { name: "Traducir mensaje" }).count(), 1, "el mensaje del fan lleva el icono");
    assert.equal(await page.locator("[data-message-id='c0']").getByRole("button", { name: "Traducir mensaje" }).count(), 0, "los del equipo no");

    // Un solo control: el icono activa la traducción y la flecha abre el menú. Sin «Auto» ni badge de idioma.
    const header = page.locator("header");
    assert.equal(await header.getByRole("switch", { name: "Traducción automática" }).count(), 1);
    assert.equal(await header.getByRole("button", { name: "Ajustes de traducción" }).count(), 1);
    assert.equal(await header.getByText("Auto", { exact: true }).count(), 0);
    assert.equal(await header.getByText("ES", { exact: true }).count(), 0);
    assert.equal(await header.getByRole("switch", { name: "Traducción automática" }).getAttribute("aria-checked"), "false");

    // Menú: título, desplegable (español por defecto, lista amplia) e interruptor; sin paquetes ni textos de aviso.
    await page.getByRole("button", { name: "Ajustes de traducción" }).click();
    const menu = page.getByRole("dialog", { name: "Traducir mensajes de fans" });
    assert.equal(await page.getByRole("dialog", { name: "Traducir mensajes de fans" }).count(), 1, "un solo popover");
    await menu.getByText("Traducir mensajes de fans a").waitFor();
    assert.equal(await menu.getByRole("combobox", { name: "Idioma de destino" }).inputValue(), "es");
    assert.ok(await menu.getByRole("option").count() >= 30, "lista amplia de idiomas");
    await menu.getByText("Mostrar solo el texto traducido").waitFor();
    assert.equal(await menu.getByRole("button", { name: /Descargar/ }).count(), 0);
    assert.doesNotMatch(await menu.innerText(), /Chrome|gratis|equipo|paquete/i);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });

    // Traducción automática: el clic del icono es el gesto; baja el detector y el paquete en silencio, con un
    // spinner pequeño en el mensaje y sin ningún texto de descarga.
    await page.getByRole("switch", { name: "Traducción automática" }).click();
    assert.equal(await header.getByRole("switch", { name: "Traducción automática" }).getAttribute("aria-checked"), "true");
    await fanMessage.getByRole("status", { name: "Traduciendo" }).waitFor();
    await fanMessage.locator("[data-translated]").waitFor({ timeout: 10_000 });
    assert.doesNotMatch(await fanMessage.innerText(), /descarg|paquete|Chrome/i);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __log: string[] }).__log), ["detector:true", "translator:en>es:true"], "create se llama dentro del gesto");
    assert.match(await fanMessage.locator("[data-translated]").innerText(), /\[es\] Hello, how are you today\?/);
    assert.match(await fanMessage.innerText(), /Hello, how are you today\?/, "el original sigue ahí");
    assert.equal(await page.locator("[data-message-id='f3'] [data-translated]").count(), 1, "los demás mensajes del fan también");

    // El icono oculta y vuelve a mostrar la traducción de un mensaje.
    await page.locator("[data-message-id='f3']").getByRole("button", { name: "Traducir mensaje" }).click();
    assert.equal(await page.locator("[data-message-id='f3'] [data-translated]").count(), 0);
    await page.locator("[data-message-id='f3']").getByRole("button", { name: "Traducir mensaje" }).click();
    await page.locator("[data-message-id='f3'] [data-translated]").waitFor();

    // En lugar del original, con enlace para ver el original.
    await page.getByRole("button", { name: "Ajustes de traducción" }).click();
    await page.getByRole("switch", { name: "Ocultar texto original" }).click();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelectorAll("[data-translated]").length === 0);
    assert.match(await page.locator("[data-message-id='f3']").innerText(), /\[es\] I miss you so much/);
    await page.locator("[data-message-id='f3']").getByRole("button", { name: "Ver original" }).click();
    assert.match(await page.locator("[data-message-id='f3']").innerText(), /^I miss you so much/m);
    assert.equal(await page.locator("[data-message-id='f3']").innerText().then((t) => t.includes("[es]")), false);

    // Compositor: con el traductor activo y texto escrito, sale la traducción en vivo debajo del cuadro, sin enviar.
    const box = page.getByRole("textbox", { name: "Mensaje" });
    assert.equal(await page.locator("[data-composer-translation]").count(), 0, "sin texto no hay traducción");
    await box.fill("Hola guapo, ¿qué tal estás hoy?");
    const live = page.locator("[data-composer-translation]");
    await live.locator("[data-translation-text]").filter({ hasText: "[en] Hola guapo, ¿qué tal estás hoy?" }).waitFor({ timeout: 10_000 });
    assert.equal(await box.innerText(), "Hola guapo, ¿qué tal estás hoy?", "el cuadro sigue con el original");
    assert.equal(await page.locator("[data-message-id]").count(), 4, "no se ha enviado nada: los mensajes son los mismos");
    await live.getByRole("button", { name: "Usar traducción" }).click();
    assert.equal(await box.innerText(), "[en] Hola guapo, ¿qué tal estás hoy?");
    assert.equal(await live.getByRole("button", { name: "Enviar traducción" }).count(), 0, "tras usarla la traducción se oculta");
    await page.getByRole("button", { name: "Volver al original" }).click();
    assert.equal(await box.innerText(), "Hola guapo, ¿qué tal estás hoy?");
    await box.fill("");
    await box.fill("Hola otra vez");
    await live.locator("[data-translation-text]").filter({ hasText: "[en] Hola otra vez" }).waitFor({ timeout: 10_000 });
    await live.getByRole("button", { name: "Ocultar traducción" }).click();
    assert.equal(await page.locator("[data-composer-translation]").count(), 0, "la X oculta la traducción de este mensaje");

    // La preferencia se guarda: tras recargar sigue activa y ocultando el original. Con el gesto ya caducado, la
    // descarga espera al primer pointerdown o keydown de la página y se lanza sola, sin ningún aviso.
    await page.evaluate(() => localStorage.setItem("__gestureMs", "20"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Fan Uno/ }).click();
    const again = page.locator("[data-message-id='f3']");
    await again.waitFor({ timeout: 60_000 });
    await page.waitForTimeout(600);
    assert.doesNotMatch(await again.innerText(), /descarg|paquete|clic|Chrome|\[es\]/i);
    assert.equal(await page.getByRole("switch", { name: "Traducción automática" }).getAttribute("aria-checked"), "true");
    await page.mouse.click(700, 12);
    await again.getByText("[es] I miss you so much").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Ajustes de traducción" }).click();
    assert.equal(await page.getByRole("switch", { name: "Ocultar texto original" }).getAttribute("aria-checked"), "true");
    await page.getByRole("combobox", { name: "Idioma de destino" }).selectOption("en");
    await page.keyboard.press("Escape");
    await again.getByText(/Ya está en inglés/i).waitFor();
    // El icono apaga la traducción automática y los mensajes vuelven al original.
    await page.getByRole("switch", { name: "Traducción automática" }).click();
    await page.waitForFunction(() => !document.body.innerText.includes("Ya está en inglés"));
    await page.close();
  } finally {
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
  }
});

test("traductor: sin la API del navegador el aviso es claro y no dice Sin datos", async () => {
  const dir = path.join(tmpdir(), `fanlink-translate-off-${Date.now()}`);
  await seed(dir);
  const server = startDev(dir);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript("delete window.Translator; delete window.LanguageDetector;");
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Fan Uno/ }).click();
    const fanMessage = page.locator("[data-message-id='f1']");
    await fanMessage.waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Ajustes de traducción" }).click();
    const menu = page.getByRole("dialog", { name: "Traducir mensajes de fans" });
    await menu.waitFor();
    assert.equal(await menu.getByRole("alert").count(), 0, "el menú no lleva avisos");
    await page.keyboard.press("Escape");
    await fanMessage.getByRole("button", { name: "Traducir mensaje" }).click();
    await fanMessage.getByText(/La traducción no está disponible ahora mismo. Avisa a tu responsable./).waitFor();
    await page.getByRole("switch", { name: "Traducción automática" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).fill("Hola");
    const panel = page.locator("[data-composer-translation]");
    await panel.getByText(/La traducción no está disponible/).waitFor();
    assert.equal(await panel.getByText(/Sin datos/).count(), 0);
    await page.close();
  } finally {
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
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
  await pg.exec(`insert into of_chat_thread (
    creator_id, thread_key, fan_key, fan_name, fan_handle, last_message_at, excerpt, unread, synced_at, origin, last_from_fan
  ) values (
    'cpreview', '7', '7', 'Fan Uno', 'fanuno', '2026-11-20T12:00:00Z', 'fin', 0, now(), 'onlyfans', true
  )`);
  const rows: Array<[string, boolean, string]> = [
    ["c0", false, "Hola guapo, ¿cómo estás?"],
    ["f1", true, "Hello, how are you today?\nI really missed you"],
    ["c2", false, "Te echaba de menos"],
    ["f3", true, "I miss you so much"],
  ];
  for (const [index, [key, fromFan, body]] of rows.entries()) {
    await pg.query(
      `insert into of_chat_message (
         creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at, origin, seen
       ) values ('cpreview', $1, '7', '7', $2, $3, $4, now(), 'onlyfans', $5)`,
      [key, fromFan, body, new Date(Date.UTC(2026, 10, 20, 10, index)).toISOString(), fromFan ? null : true],
    );
  }
  await pg.close();
  const store = new AccountStore(path.join(dir, "accounts.json"));
  await store.init();
  await store.create("Preview", "cpreview");
}

function startDev(dir: string): ChildProcess {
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

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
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
