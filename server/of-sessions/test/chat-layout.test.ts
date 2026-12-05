import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { chromium, type Page } from "playwright";
import { assertDevPortFree, forgetPgliteDir, privatePgliteDir, shotDir } from "../../../src/lib/dev-test-server.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const shots = shotDir();

const viewports = [
  { width: 1024, height: 630, capture: true },
  { width: 1280, height: 720, capture: false },
  { width: 1440, height: 900, capture: true },
] as const;

test("el botón Enviar se ve entero sin scroll de página", async () => {
  const port = await freePort();
  const server = await startDev(port);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    await mkdir(shots, { recursive: true });
    for (const viewport of viewports) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      await stubInbox(page);
      await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
      await page.getByText("Fan de prueba").first().waitFor();
      await page.locator("main ul button").first().click();
      await page.getByRole("button", { name: "Ficha del fan" }).waitFor();
      const sendButton = page.getByRole("button", { name: "Enviar" });
      try {
        await sendButton.waitFor({ timeout: 60_000 });
      } catch (error) {
        const text = await page.locator("body").innerText().catch(() => "");
        const reason = error instanceof Error ? error.message : "sin botón";
        throw new Error(`${reason}\n${text.slice(0, 400)}`);
      }
      await page.locator("ol").evaluate((list) => {
        for (let index = 0; index < 40; index += 1) {
          const item = document.createElement("li");
          item.textContent = `Mensaje de prueba ${index} `.repeat(6);
          item.style.minHeight = "48px";
          list.appendChild(item);
        }
      });
      const seen = await sendButtonBox(page);
      const label = `${viewport.width}x${viewport.height}`;
      assert.equal(seen.found, true, `${label}: no está el botón`);
      assert.ok(seen.top >= 0, `${label}: el botón sale por arriba`);
      assert.ok(seen.bottom <= viewport.height + 1, `${label}: el botón sale por abajo`);
      assert.ok(seen.left >= 0 && seen.right <= viewport.width + 1, `${label}: el botón sale por un lado`);
      assert.equal(seen.hit, true, `${label}: el botón está tapado`);
      assert.equal(seen.scrollY, 0);
      assert.ok(seen.scrollHeight <= seen.innerHeight + 1, `${label}: la página hace scroll`);
      assert.ok(seen.formTop >= 0 && seen.formBottom <= viewport.height + 1, `${label}: el compositor no cabe`);
      for (const part of seen.parts) {
        assert.ok(part.top >= 0 && part.bottom <= viewport.height + 1, `${label}: ${part.label} queda fuera`);
      }
      const composer = page.locator("form");
      const toolLabels = await page.getByRole("toolbar", { name: "Herramientas del mensaje" }).getByRole("button").evaluateAll((nodes) => (
        nodes.map((node) => node.getAttribute("aria-label"))
      ));
      assert.deepEqual(toolLabels, [
        "Add media",
        "GIF",
        "Add from media vault",
        "Schedule your message",
        "Price",
        "Tag other creator",
        "Format text",
        "Translation",
        "Enviar",
      ]);
      const send = composer.getByRole("button", { name: "Enviar", exact: true });
      assert.equal(await send.isDisabled(), true);
      assert.match(await send.getAttribute("title") ?? "", /^(Elige un hilo|Escribe un mensaje|Envío real desactivado( en esta cuenta)?)$/);
      assert.equal(await composer.getByRole("button", { name: "Dejar pendiente" }).count(), 0);
      await composer.getByText("Pulsa / + palabra para buscar guiones").waitFor();
      const box = composer.getByRole("textbox", { name: "Mensaje" });
      await box.click();
      await page.keyboard.type("hola");
      await page.keyboard.press("Enter");
      assert.equal((await box.innerText()).includes("\n"), false);
      await page.keyboard.down("Shift");
      await page.keyboard.press("Enter");
      await page.keyboard.up("Shift");
      assert.equal((await box.innerText()).includes("\n"), true);
      await box.evaluate((node) => {
        node.textContent = "";
      });
      if (viewport.capture) {
        await page.screenshot({ path: path.join(shots, `mensajes-${viewport.width}x${viewport.height}.png`) });
      }
      const file = composer.locator("input[type=file]");
      assert.equal(await file.getAttribute("accept"), "image/*,video/*");
      assert.notEqual(await file.getAttribute("multiple"), null);
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        composer.getByRole("button", { name: "Add media", exact: true }).click(),
      ]);
      await chooser.setFiles({ name: "foto.png", mimeType: "image/png", buffer: png });
      await composer.getByRole("img", { name: "foto.png" }).waitFor();
      await composer.getByRole("button", { name: "Quitar foto.png" }).click();
      await composer.getByRole("img", { name: "foto.png" }).waitFor({ state: "hidden" });
      for (const name of ["GIF", "Add from media vault", "Tag other creator", "Format text", "Translation", "Guiones"]) {
        const region = page.getByRole("region", { name: `Panel ${name}` });
        await composer.getByRole("button", { name, exact: true }).click();
        await region.waitFor();
        if (name === "Add from media vault" || name === "Tag other creator") await region.getByText("Sin datos").first().waitFor();
        if (name === "GIF") await region.getByText("Sin datos. Hace falta una clave de API para buscar GIF.").waitFor();
        if (name === "Format text") await region.getByRole("button", { name: "Color Gris" }).waitFor();
        if (name === "Translation") await region.getByRole("button", { name: /^Traducir mi mensaje/ }).waitFor();
        // El modal de la bóveda cubre el compositor: se cierra con la X, no pulsando otra vez el icono.
        if (name === "Add from media vault") await page.getByRole("button", { name: "Cerrar bóveda" }).click();
        else await composer.getByRole("button", { name, exact: true }).click();
        await region.waitFor({ state: "hidden" });
      }
      await composer.getByRole("button", { name: "Schedule your message", exact: true }).click();
      const schedule = page.getByRole("dialog", { name: "Programar tu mensaje" });
      await schedule.getByLabel("Fecha programada").waitFor();
      await schedule.getByRole("button", { name: "Cancelar" }).click();
      await schedule.waitFor({ state: "hidden" });
      await composer.getByRole("button", { name: "Price", exact: true }).click();
      const price = page.getByRole("dialog", { name: "Precio del mensaje" });
      await price.getByText("Mínimo $3 USD o gratis").waitFor();
      await price.getByText("Últimos PPV comprados por el fan").waitFor();
      await price.getByText("Sin datos").first().waitFor();
      const amount = price.getByRole("textbox", { name: "Precio" });
      await amount.fill("1");
      assert.equal(await price.getByRole("button", { name: "Guardar" }).isDisabled(), true);
      await amount.fill("5");
      assert.equal(await price.getByRole("button", { name: "Guardar" }).isDisabled(), false);
      await amount.fill("");
      if (viewport.capture) {
        await page.screenshot({ path: path.join(shots, `precio-${viewport.width}x${viewport.height}.png`) });
      }
      await price.getByRole("button", { name: "Cancelar" }).click();
      await price.waitFor({ state: "hidden" });
      const dialog = page.getByRole("dialog", { name: "Ficha del fan" });
      await page.getByRole("button", { name: "Ficha del fan" }).click();
      await dialog.waitFor();
      await dialog.getByText("Comportamiento de gasto").waitFor();
      await dialog.getByText("Métricas").waitFor();
      await dialog.getByText("Suscripción").waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Ficha del fan" }).click();
      await dialog.waitFor();
      await page.getByRole("button", { name: "Cerrar", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      const after = await sendButtonBox(page);
      assert.equal(after.found, true, `${label}: el botón desaparece al cerrar la ficha`);
      assert.ok(after.bottom <= viewport.height + 1, `${label}: el botón sale por abajo al cerrar la ficha`);
      await page.close();
    }
  } finally {
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
  }
});

test("el menú ••• de un envío fallido muestra Reintentar, Descartar y Recuperar", { timeout: 120_000 }, async () => {
  const port = await freePort();
  const server = await startDev(port);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await stubInbox(page, {
      id: "out-menu-1",
      creatorId: "3zk7kbr",
      threadKey: "t1",
      body: "hola, esto no salió",
      scheduledAt: null,
      authorName: "Ana",
      authorId: "dev-user",
      priceCents: null,
      vault: [],
      status: "error",
      stale: false,
      errorReason: "No se envió",
      dedupeKey: null,
      matchedMessageKey: null,
    });
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    await page.getByText("Fan de prueba").first().waitFor();
    await page.locator("main ul button").first().click();
    await page.getByText("hola, esto no salió").waitFor({ timeout: 30_000 });
    await page.getByText("No se envió").waitFor();
    await page.getByRole("button", { name: "Opciones del envío" }).click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await menu.getByRole("menuitem", { name: "Reintentar" }).waitFor();
    await menu.getByRole("menuitem", { name: "Descartar" }).waitFor();
    await menu.getByRole("menuitem", { name: "Recuperar" }).waitFor();
    assert.equal(await menu.getByRole("menuitem", { name: "Marcar como revisado" }).count(), 0);
    await menu.getByRole("menuitem", { name: "Recuperar" }).click();
    await menu.waitFor({ state: "hidden" });
    const box = page.getByRole("textbox", { name: "Mensaje" });
    await box.waitFor();
    assert.equal((await box.innerText()).trim(), "hola, esto no salió");
  } finally {
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
  }
});

test("la server fn de envío devuelve un 4xx tipado, no Pendiente, tras la serialización real", { timeout: 120_000 }, async () => {
  const port = await freePort();
  const server = await startDev(port);
  const browser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await stubInbox(page);
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    await page.getByText("Fan de prueba").first().waitFor();
    const outcome = await page.evaluate(async ({ sessionsUrl, transportUrl }) => {
      const { sendChatMessage } = await import(/* @vite-ignore */ sessionsUrl);
      const { chatSendFromClientResult } = await import(/* @vite-ignore */ transportUrl);
      try {
        const result = await sendChatMessage({
          data: {
            creatorId: "3zk7kbr",
            fanKey: "fan",
            threadKey: "t1",
            body: "",
            priceCents: null,
          },
        });
        const mapped = chatSendFromClientResult(result);
        return { threw: false, result, mapped };
      } catch (error) {
        return {
          threw: true,
          name: error instanceof Error ? error.name : "",
          message: error instanceof Error ? error.message : String(error),
          status: error && typeof error === "object" && "status" in error ? (error as { status?: unknown }).status : undefined,
        };
      }
    }, { sessionsUrl: "/src/lib/of-sessions.ts", transportUrl: "/src/lib/chat-send-transport.ts" });
    assert.equal(outcome.threw, false, `la server fn no debe lanzar: ${JSON.stringify(outcome)}`);
    const result = outcome.result as { rejected?: boolean; httpStatus?: number; reason?: string; sent?: boolean };
    assert.equal(result.sent, false);
    assert.equal(result.rejected, true);
    assert.equal(result.httpStatus, 400);
    assert.equal(result.reason, "Escribe un mensaje.");
    assert.equal(outcome.mapped?.sent, false);
    assert.equal(outcome.mapped?.reason, "Escribe un mensaje.");
    assert.notEqual(outcome.mapped?.reason, "Pendiente de confirmar");

    const conflict = await page.evaluate(async ({ sessionsUrl, transportUrl }) => {
      const { sendChatMessage, recordChatOutbound } = await import(/* @vite-ignore */ sessionsUrl);
      const { chatSendFromClientResult } = await import(/* @vite-ignore */ transportUrl);
      const recorded = await recordChatOutbound({
        data: {
          creatorId: "3zk7kbr",
          fanKey: "fan",
          threadKey: "t1",
          body: "hola previo",
          priceCents: null,
          ofMessageKey: null,
        },
      }) as { ok?: boolean; id?: string };
      const result = await sendChatMessage({
        data: {
          creatorId: "3zk7kbr",
          fanKey: "fan",
          threadKey: "otro",
          body: "hola",
          priceCents: null,
          clientId: recorded.id,
        },
      });
      return { recorded, result, mapped: chatSendFromClientResult(result) };
    }, { sessionsUrl: "/src/lib/of-sessions.ts", transportUrl: "/src/lib/chat-send-transport.ts" });
    const conflictResult = conflict.result as { rejected?: boolean; httpStatus?: number; reason?: string; sent?: boolean };
    assert.equal(conflict.recorded?.ok, true, `recordChatOutbound: ${JSON.stringify(conflict.recorded)}`);
    assert.equal(conflictResult.sent, false);
    assert.equal(conflictResult.rejected, true);
    assert.equal(conflictResult.httpStatus, 409);
    assert.equal(conflictResult.reason, "Este envío no corresponde a este hilo.");
    assert.notEqual(conflictResult.reason, "Pendiente de confirmar");
    assert.equal(conflict.mapped?.sent, false);
    assert.equal(conflict.mapped?.reason, "Este envío no corresponde a este hilo.");
    assert.equal(conflict.mapped?.retry, false);
  } finally {
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
  }

  const authPort = await freePort();
  const authServer = await startDev(authPort, { auth: true });
  const authBrowser = await chromium.launch();
  try {
    await waitForServer(`http://127.0.0.1:${authPort}/`);
    const page = await authBrowser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto(`http://127.0.0.1:${authPort}/`, { waitUntil: "domcontentloaded" });
    const unauthorized = await page.evaluate(async ({ sessionsUrl, transportUrl }) => {
      const { sendChatMessage } = await import(/* @vite-ignore */ sessionsUrl);
      const { chatSendFromThrown } = await import(/* @vite-ignore */ transportUrl);
      try {
        const result = await sendChatMessage({
          data: {
            creatorId: "3zk7kbr",
            fanKey: "fan",
            threadKey: "t1",
            body: "hola",
            priceCents: null,
          },
        });
        return { threw: false, result };
      } catch (error) {
        const mapped = chatSendFromThrown(error);
        return {
          threw: true,
          name: error instanceof Error ? error.name : "",
          message: error instanceof Error ? error.message : String(error),
          mapped,
        };
      }
    }, { sessionsUrl: "/src/lib/of-sessions.ts", transportUrl: "/src/lib/chat-send-transport.ts" });
    assert.equal(unauthorized.threw, true, `el 401 debe llegar como Error: ${JSON.stringify(unauthorized)}`);
    assert.equal((unauthorized.message ?? "").includes("[401]"), true, `mensaje serializado: ${unauthorized.message}`);
    assert.equal(unauthorized.mapped?.sent, false);
    assert.equal(unauthorized.mapped?.reason, "Tu sesión ha caducado. Vuelve a entrar.");
    assert.equal(/\[401\]|Unauthorized/i.test(unauthorized.mapped?.reason ?? ""), false);
  } finally {
    await authBrowser.close().catch(() => undefined);
    authServer.kill("SIGTERM");
  }
});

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

async function startDev(port: number, options?: { auth?: boolean }): Promise<ChildProcess> {
  await assertDevPortFree();
  const dataDir = await privatePgliteDir();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VITE_AUTH_ENABLED: options?.auth ? "true" : "false",
    FANLINK_PGLITE_DIR: dataDir,
    FANLINK_HISTORY_ENABLED: "false",
    FANLINK_SYNC_ENABLED: "false",
  };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: root,
    env,
    stdio: "ignore",
  });
  forgetPgliteDir(child, dataDir);
  return child;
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


async function stubInbox(page: Page, pending?: PendingStub): Promise<void> {
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.headers()["x-tsr-serverfn"] === "true" && serverExport(request.url()).includes("listCreatorChats")) {
      const payload = layoutChat();
      if (pending) payload.pending = [pending];
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ result: payload }),
      });
      return;
    }
    await route.continue();
  });
}

function serverExport(url: string): string {
  const raw = decodeURIComponent(url.split("/_serverFn/")[1]?.split("?")[0] ?? "");
  if (!raw) return "";
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { export?: string };
    return parsed.export ?? "";
  } catch {
    return "";
  }
}

type PendingStub = {
  id: string;
  creatorId: string;
  threadKey: string;
  body: string;
  scheduledAt: string | null;
  authorName: string | null;
  authorId: string | null;
  priceCents: number | null;
  vault: Array<{ id: string; name: string }>;
  status: "pending" | "error" | "sending";
  stale: boolean;
  errorReason: string | null;
  dedupeKey: string | null;
  matchedMessageKey: string | null;
};

function layoutChat(): { pending: PendingStub[] } & Record<string, unknown> {
  return {
    runningCreatorIds: [],
    threads: [{
      creatorId: "3zk7kbr",
      threadKey: "t1",
      fanKey: "fan",
      fanHandle: "@fan",
      fanName: "Fan de prueba",
      lastMessageAt: "2026-01-02T00:00:00.000Z",
      excerpt: "hola",
      unread: 0,
      lastFromFan: true,
      spentCents: 0,
      subscribesCents: 0,
      tipsCents: 0,
      postsCents: 0,
      messagesCents: 0,
      avatarUrl: null,
      online: true,
      subPriceCents: 0,
      subExpiresAt: null,
      renewAuto: false,
      lists: [],
    }],
    messages: [],
    meta: [],
    pending: [],
    notes: [],
    profiles: [],
    accounts: [{
      creatorId: "3zk7kbr",
      sessionRejected: false,
      connection: "not_checked",
      hasStorageState: false,
      loginInProgress: false,
      status: "pending_login",
    }],
    sessionNotices: [],
  };
}

async function sendButtonBox(page: Page): Promise<{
  found: boolean;
  top: number;
  bottom: number;
  left: number;
  right: number;
  hit: boolean;
  scrollY: number;
  scrollHeight: number;
  innerHeight: number;
  formTop: number;
  formBottom: number;
  parts: Array<{ label: string; top: number; bottom: number }>;
}> {
  return page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((node) => node.getAttribute("aria-label") === "Enviar");
    const form = document.querySelector("form");
    const formRect = form?.getBoundingClientRect();
    const parts = ["Add media", "GIF", "Add from media vault", "Schedule your message", "Price", "Tag other creator", "Format text", "Translation", "Guiones", "Enviar"].map((label) => {
      const node = [...document.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === label || item.textContent?.includes(label));
      const box = node?.getBoundingClientRect();
      return { label, top: box?.top ?? -1, bottom: box?.bottom ?? -1 };
    });
    if (!button) {
      return {
        found: false, top: 0, bottom: 0, left: 0, right: 0, hit: false, scrollY: 0, scrollHeight: 0, innerHeight: 0,
        formTop: formRect?.top ?? -1, formBottom: formRect?.bottom ?? -1, parts,
      };
    }
    const rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      found: true,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      hit: hit === button || button.contains(hit),
      scrollY: window.scrollY,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      formTop: formRect?.top ?? -1,
      formBottom: formRect?.bottom ?? -1,
      parts,
    };
  });
}
