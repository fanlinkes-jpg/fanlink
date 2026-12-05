import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { copyFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { VAULT_CARD_FRAME, VAULT_CARD_IMAGE } from "../../../src/lib/vault-card-frame.ts";
import { vaultGridColumns, vaultModalBox } from "../../../src/lib/vault-grid.ts";
import { assertDevPortFree, forgetPgliteDir, privatePgliteDir, shotFile } from "../../../src/lib/dev-test-server.ts";

const root = path.resolve(import.meta.dirname, "../../..");

test("la cuadrícula de la bóveda no aplasta una tira a unos píxeles", async () => {
  const frame = Object.entries(VAULT_CARD_FRAME).map(([key, value]) => `${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value}`).join(";");
  const image = Object.entries(VAULT_CARD_IMAGE).map(([key, value]) => `${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value}`).join(";");
  const cards = Array.from({ length: 4 }, () => `
    <button data-vault-card style="padding:0;border:0;background:#f2f3f5;${frame}">
      <img alt="" width="400" height="8" style="${image}" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" />
      <span style="position:absolute;top:6px;right:6px">Posted</span>
    </button>`).join("");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await page.setContent(`<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));width:640px;gap:12px">${cards}</div>`);
    const box = await page.locator("[data-vault-card]").first().boundingBox();
    assert.ok(box, "no hay tarjeta");
    assert.ok(box.height >= 80, `alto ${box.height}`);
    assert.ok(Math.abs(box.width - box.height) <= 4, `no es cuadrada ${box.width}x${box.height}`);
    const boxes = await page.locator("[data-vault-card]").evaluateAll((nodes) => nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }));
    assert.equal(boxes.length, 4);
    assert.ok(boxes.every((item) => item.height >= 80 && Math.abs(item.width - item.height) <= 8));
  } finally {
    await browser.close();
  }
});

test("el panel real del chat monta VaultBrowser con tarjetas cuadradas", async () => {
  const port = await freePort();
  const server = await startDev(port);
  const browser = await chromium.launch();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  let releaseVideo: () => void = () => undefined;
  const holdVideo = new Promise<void>((resolve) => {
    releaseVideo = resolve;
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    let vaultReads = 0;
    const playback: string[] = [];
    let lastVaultBody = "";
    const seenExports: string[] = [];
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = request.url();
      if (url.includes("/api/vault-media")) {
        playback.push(url);
        if (url.includes("variant=full")) await holdVideo;
        await route.fulfill({ status: 200, contentType: "image/png", body: png });
        return;
      }
      if (request.headers()["x-tsr-serverfn"] === "true") seenExports.push(serverExport(url));
      if (request.headers()["x-tsr-serverfn"] === "true" && serverExport(url).includes("listCreatorChats")) {
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ result: chatList() }),
        });
        return;
      }
      if (request.headers()["x-tsr-serverfn"] === "true" && serverExport(url).includes("readChatVault")) {
        vaultReads += 1;
        const posted = request.postData() ?? "";
        const folder = posted.includes("ducha");
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            result: {
              items: folder
                ? [
                  { id: "m1", title: "foto", kind: "foto" },
                  { id: "m2", title: "clip", kind: "video" },
                  { id: "m3", title: "otra", kind: "foto" },
                ]
                : [],
              reason: null,
              hasMore: !folder,
              nextOffset: folder ? 0 : 24,
              cached: false,
            },
          }),
        });
        return;
      }
      if (request.headers()["x-tsr-serverfn"] === "true" && isVaultQuery(url)) {
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ result: vaultView(folderOf(lastVaultBody = request.postData() ?? "")) }),
        });
        return;
      }
      await route.continue();
    });
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Enviar" }).waitFor();
    await page.evaluate(async () => {
      const load = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<{
        useCrm: { setState: (patch: Record<string, unknown>) => void };
      }>;
      const mod = await load("/src/lib/crm.ts");
      mod.useCrm.setState({
        creators: [{
          id: "3zk7kbr",
          name: "Jose",
          handle: "@jose",
          platform: "onlyfans",
          city: "Madrid",
          subscribers: 10,
          revenue30: null,
          growth: 0,
          split: 20,
          status: "activa",
          hue: 200,
          proxy: "",
        }],
        creatorId: "3zk7kbr",
      });
    });
    await page.getByText("Fan de prueba").first().waitFor();
    await page.getByRole("button", { name: "Add from media vault", exact: true }).click();
    const panel = page.getByRole("region", { name: "Panel Add from media vault" });
    await panel.getByText("B/G LA DUCHA").filter({ visible: true }).waitFor();
    await panel.getByText("4 fotos · 2 vídeos").filter({ visible: true }).waitFor();
    await panel.getByText("22 fotos · 18 vídeos").filter({ visible: true }).waitFor();
    const box = await panel.locator("[data-vault-card]").first().boundingBox();
    assert.ok(box, "VaultBrowser no pintó tarjetas");
    assert.ok(box.height >= 80, `alto ${box.height}`);
    assert.ok(Math.abs(box.width - box.height) <= 8, `no es cuadrada ${box.width}x${box.height}`);
    await assertVaultModalFits(page, { width: 1440, height: 900 });
    await panel.getByText("Publicado").first().waitFor();
    await panel.getByText("Enviado 2").waitFor();
    const cardBox = await panel.locator("[data-vault-card]").first().boundingBox();
    const postedBox = await panel.getByText("Publicado", { exact: true }).first().boundingBox();
    const sentBox = await panel.getByText("Enviado 2").boundingBox();
    const ppvCard = await panel.locator("[data-vault-card]").nth(1).boundingBox();
    const ppvBox = await panel.getByText("PPV", { exact: true }).boundingBox();
    assert.ok(cardBox && postedBox && sentBox && ppvCard && ppvBox);
    assert.ok(postedBox.y >= cardBox.y + cardBox.height - 1, `Publicado solapa la imagen ${postedBox.y}/${cardBox.y + cardBox.height}`);
    assert.ok(sentBox.y >= cardBox.y + cardBox.height - 1, `Enviado solapa la imagen ${sentBox.y}`);
    assert.ok(ppvBox.y >= ppvCard.y + ppvCard.height - 1, `PPV solapa la imagen ${ppvBox.y}`);
    const gratisCard = await panel.locator("[data-vault-card]").nth(3).boundingBox();
    const gratisBox = await panel.getByText("Gratis", { exact: true }).boundingBox();
    assert.ok(gratisCard && gratisBox);
    assert.ok(gratisBox.y >= gratisCard.y + gratisCard.height - 1, `Gratis solapa la imagen ${gratisBox.y}`);
    assert.equal(await panel.getByText("Sin datos", { exact: true }).count(), 0);
    assert.equal(await panel.getByText("Sin miniatura").count(), 0);
    const until = Date.now() + 5_000;
    while (vaultReads < 1 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    const cards = panel.locator("[data-vault-card]");
    assert.equal(await cards.count(), 40);
    assert.equal(await firstRowCount(cards), await gridColumnCount(panel));
    await captureVaultFits(page, panel, [
      { width: 1024, height: 640, name: "boveda-modal-1024x640-menu-plegado.png", sidebar: "plegado" },
      { width: 1024, height: 640, name: "boveda-modal-1024x640-menu-abierto.png", sidebar: "abierto" },
      { width: 1280, height: 800, name: "boveda-modal-1280x800.png" },
      { width: 1920, height: 1080, name: "boveda-modal-1920x1080.png" },
      { width: 2000, height: 1000, name: "boveda-modal-2000x1000.png" },
    ]);
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(await firstRowCount(cards), await gridColumnCount(panel));
    const last = cards.last();
    await last.scrollIntoViewIfNeeded();
    const lastBox = await last.boundingBox();
    const gridBox = await panel.locator("[data-vault-grid]").boundingBox();
    assert.ok(lastBox && gridBox, "la última tarjeta no se pudo medir");
    assert.ok(lastBox.y >= gridBox.y - 4 && lastBox.y + lastBox.height <= gridBox.y + gridBox.height + 4, `la última tarjeta queda fuera ${lastBox.y}/${gridBox.y}`);
    const more = Date.now() + 5_000;
    while (vaultReads < 2 && Date.now() < more) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(vaultReads >= 2, `el scroll no pidió otra página (${vaultReads}) vistos ${seenExports.join(" | ")}`);
    const lists = await panel.locator("[data-vault-lists]").boundingBox();
    assert.ok(lists && lists.width >= 280 && lists.width <= 320, `columna de listas ${lists?.width}`);
    const longName = panel.getByText("INDIVID. MASTURB CON MAQUINA #2", { exact: false }).first();
    const nameBox = await longName.boundingBox();
    assert.ok(nameBox && nameBox.height > 24, `el nombre largo no pasa a 2 líneas (${nameBox?.height})`);
    const shotPath = await savePanelShot(page, "boveda-panel-1440.png");
    assert.ok(shotPath.endsWith("boveda-panel-1440.png"));
    await panel.getByRole("button", { name: /LA DUCHA/ }).click();
    await page.waitForFunction(() => document.querySelectorAll("[data-vault-card]").length === 3);
    assert.equal(await panel.locator("[data-vault-card]").count(), 3);
    assert.equal(await panel.getByText("ultimo").count(), 0);
    await panel.getByRole("button", { name: "Ver clip" }).click();
    const untilPlay = Date.now() + 5_000;
    while (!playback.some((item) => item.includes("variant=full") && item.includes("mediaId=m2")) && Date.now() < untilPlay) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(
      playback.some((item) => item.includes("/api/vault-media") && item.includes("variant=full") && item.includes("mediaId=m2")),
      `ver no pidió el vídeo: ${playback.join(" | ")}`,
    );
    const stage = page.locator("[data-preview-stage]");
    await stage.locator("video").waitFor();
    const stageBox = await stage.boundingBox();
    const videoBox = await stage.locator("video").boundingBox();
    assert.ok(stageBox && videoBox, "el visor no tiene caja");
    assert.ok(videoBox.width * videoBox.height >= stageBox.width * stageBox.height * 0.8, `el vídeo ocupa ${videoBox.width}x${videoBox.height} de ${stageBox.width}x${stageBox.height}`);
    releaseVideo();
  } finally {
    releaseVideo();
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
  }
});

test("pulsar una carpeta durante la carga no vuelve a Todos", async () => {
  const port = await freePort();
  const server = await startDev(port);
  const browser = await chromium.launch();
  let releaseAll: () => void = () => undefined;
  const holdAll = new Promise<void>((resolve) => {
    releaseAll = resolve;
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = request.url();
      if (request.headers()["x-tsr-serverfn"] === "true" && serverExport(url).includes("listCreatorChats")) {
        await route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ result: chatList() }) });
        return;
      }
      if (request.headers()["x-tsr-serverfn"] === "true" && serverExport(url).includes("readChatVault")) {
        const posted = request.postData() ?? "";
        const folder = posted.includes("ducha");
        if (!folder) await holdAll;
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            result: {
              items: folder
                ? [
                  { id: "m1", title: "foto", kind: "foto" },
                  { id: "m2", title: "clip", kind: "video" },
                  { id: "m3", title: "otra", kind: "foto" },
                ]
                : Array.from({ length: 40 }, (_, index) => ({ id: `all-${index}`, title: "todos", kind: "foto" })),
              reason: null,
              hasMore: false,
              nextOffset: 0,
              cached: false,
            },
          }),
        });
        return;
      }
      if (request.headers()["x-tsr-serverfn"] === "true" && isVaultQuery(url)) {
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ result: vaultView(folderOf(request.postData() ?? "")) }),
        });
        return;
      }
      await route.continue();
    });
    await waitForServer(`http://127.0.0.1:${port}/mensajes`);
    await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Enviar" }).waitFor();
    await page.evaluate(async () => {
      const load = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<{
        useCrm: { setState: (patch: Record<string, unknown>) => void };
      }>;
      const mod = await load("/src/lib/crm.ts");
      mod.useCrm.setState({
        creators: [{ id: "3zk7kbr", name: "Jose", handle: "@jose", platform: "onlyfans", city: "Madrid", subscribers: 10, revenue30: null, growth: 0, split: 20, status: "activa", hue: 200, proxy: "" }],
        creatorId: "3zk7kbr",
      });
    });
    await page.getByText("Fan de prueba").first().waitFor();
    await page.getByRole("button", { name: "Add from media vault", exact: true }).click();
    const panel = page.getByRole("region", { name: "Panel Add from media vault" });
    const folder = panel.getByRole("button", { name: /LA DUCHA/ });
    await Promise.race([
      panel.getByText("Cargando…").waitFor({ timeout: 15_000 }),
      folder.waitFor({ timeout: 15_000 }),
    ]);
    await folder.click();
    await page.waitForFunction(() => document.querySelectorAll("[data-vault-card]").length === 3);
    releaseAll();
    await page.waitForTimeout(500);
    assert.equal(await panel.locator("[data-vault-card]").count(), 3);
    assert.equal(await panel.getByText("all-0").count(), 0);
    await panel.getByText("foto").first().waitFor();
  } finally {
    releaseAll();
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
  }
});

test("el modal y el visor se cierran con Esc, la X y un clic fuera; Esc cierra primero el visor", async () => {
  const port = await freePort();
  const server = await startDev(port);
  const browser = await chromium.launch();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await stubVaultChat(page, png);
    await openVaultPanel(page, port);
    const panel = page.getByRole("region", { name: "Panel Add from media vault" });
    const modal = page.locator("[data-vault-modal]");
    const closeVault = page.getByRole("button", { name: "Cerrar bóveda" });
    await closeVault.waitFor();

    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Add from media vault", exact: true }).click();
    await modal.waitFor();
    await closeVault.click();
    await modal.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Add from media vault", exact: true }).click();
    await modal.waitFor();
    const box = await modal.boundingBox();
    assert.ok(box, "el modal no tiene caja");
    await page.mouse.click(Math.max(8, box.x - 8), box.y + box.height / 2);
    await modal.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Add from media vault", exact: true }).click();
    await modal.waitFor();
    await panel.getByRole("button", { name: "Ver clip" }).click();
    const preview = page.getByRole("dialog", { name: "Vista previa" });
    await preview.waitFor();
    await page.evaluate(() => {
      (window as unknown as { __rivalEscape?: boolean }).__rivalEscape = false;
      window.addEventListener("keydown", (event) => {
        if (event.key === "Escape") (window as unknown as { __rivalEscape?: boolean }).__rivalEscape = true;
      }, true);
    });
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    assert.equal(await modal.isVisible(), true, "Esc no debe cerrar el modal si el visor estaba abierto");
    assert.equal(await page.evaluate(() => (window as unknown as { __rivalEscape?: boolean }).__rivalEscape === true), false, "Esc no debe llegar a otros listeners");

    await panel.getByRole("button", { name: "Ver clip" }).click();
    await preview.waitFor();
    await preview.getByRole("button", { name: "Cerrar vista previa" }).click();
    await preview.waitFor({ state: "hidden" });
    assert.equal(await modal.isVisible(), true);

    await panel.getByRole("button", { name: "Ver clip" }).click();
    await preview.waitFor();
    const previewBox = await preview.boundingBox();
    assert.ok(previewBox, "el visor no tiene caja");
    await page.mouse.click(previewBox.x + 12, previewBox.y + 12);
    await preview.waitFor({ state: "hidden" });
    assert.equal(await modal.isVisible(), true);

    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
  } finally {
    await browser.close().catch(() => undefined);
    server.kill("SIGTERM");
  }
});

async function stubVaultChat(page: Page, png: Buffer): Promise<void> {
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    if (url.includes("/api/vault-media")) {
      await route.fulfill({ status: 200, contentType: "image/png", body: png });
      return;
    }
    if (request.headers()["x-tsr-serverfn"] === "true" && serverExport(url).includes("listCreatorChats")) {
      await route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ result: chatList() }) });
      return;
    }
    if (request.headers()["x-tsr-serverfn"] === "true" && serverExport(url).includes("readChatVault")) {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ result: { items: [], reason: null, hasMore: false, nextOffset: 0, cached: false } }),
      });
      return;
    }
    if (request.headers()["x-tsr-serverfn"] === "true" && isVaultQuery(url)) {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ result: vaultView(folderOf(request.postData() ?? "")) }),
      });
      return;
    }
    await route.continue();
  });
}

async function openVaultPanel(page: Page, port: number): Promise<void> {
  await waitForServer(`http://127.0.0.1:${port}/mensajes`);
  await page.goto(`http://127.0.0.1:${port}/mensajes`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Enviar" }).waitFor();
  await page.evaluate(async () => {
    const load = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<{
      useCrm: { setState: (patch: Record<string, unknown>) => void };
    }>;
    const mod = await load("/src/lib/crm.ts");
    mod.useCrm.setState({
      creators: [{ id: "3zk7kbr", name: "Jose", handle: "@jose", platform: "onlyfans", city: "Madrid", subscribers: 10, revenue30: null, growth: 0, split: 20, status: "activa", hue: 200, proxy: "" }],
      creatorId: "3zk7kbr",
    });
  });
  await page.getByText("Fan de prueba").first().waitFor();
  await page.getByRole("button", { name: "Add from media vault", exact: true }).click();
  await page.getByRole("region", { name: "Panel Add from media vault" }).getByText("B/G LA DUCHA").filter({ visible: true }).waitFor();
}

function chatList() {
  const thread = {
    creatorId: "3zk7kbr",
    threadKey: "t1",
    fanKey: "fan",
    fanHandle: "@fan",
    fanName: "Fan de prueba",
    lastMessageAt: "2026-01-02T00:00:00.000Z",
    excerpt: "hola",
    unread: 0,
    lastFromFan: true,
    spentCents: null,
    subscribesCents: null,
    tipsCents: null,
    postsCents: null,
    messagesCents: null,
    avatarUrl: null,
    online: null,
    subPriceCents: null,
    subExpiresAt: null,
    renewAuto: null,
    lists: null,
  };
  return {
    runningCreatorIds: [],
    threads: [thread],
    messages: [],
    meta: [],
    pending: [],
    notes: [],
    profiles: [],
    accounts: [],
    sessionNotices: [],
  };
}

function folderOf(raw: string | null): string | null {
  if (!raw) return null;
  if (raw.includes('"s":"ducha"') || raw.includes('"folderId":"ducha"')) return "ducha";
  try {
    const body = JSON.parse(raw) as { query?: { folderId?: string | null }; data?: { query?: { folderId?: string | null } } };
    const id = body.data?.query?.folderId ?? body.query?.folderId ?? null;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

async function gridContentWidth(panel: ReturnType<Page["locator"]>): Promise<number> {
  return panel.locator("[data-vault-grid]").evaluate((node) => {
    const style = getComputedStyle(node);
    return node.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
  });
}

async function gridColumnCount(panel: ReturnType<Page["locator"]>): Promise<number> {
  return vaultGridColumns(await gridContentWidth(panel));
}

async function assertVaultModalFits(page: Page, viewport: { width: number; height: number }): Promise<void> {
  const expected = vaultModalBox(viewport.width, viewport.height);
  const modal = page.locator("[data-vault-modal]");
  const box = await modal.boundingBox();
  assert.ok(box, "el modal no tiene caja");
  assert.ok(box.x >= -1, `el modal se sale por la izquierda ${box.x}`);
  assert.ok(box.y >= -1, `el modal se sale por arriba ${box.y}`);
  assert.ok(box.x + box.width <= viewport.width + 1, `el modal se sale por la derecha ${box.x + box.width}/${viewport.width}`);
  assert.ok(box.y + box.height <= viewport.height + 1, `el modal se sale por abajo ${box.y + box.height}/${viewport.height}`);
  assert.ok(Math.abs(box.width - expected.width) <= 2, `ancho modal ${box.width}, esperado ${expected.width}`);
  assert.ok(Math.abs(box.height - expected.height) <= 2, `alto modal ${box.height}, esperado ${expected.height}`);
  const add = page.getByRole("region", { name: "Panel Add from media vault" }).getByRole("button", { name: /^Añadir/ });
  const addBox = await add.boundingBox();
  assert.ok(addBox, "no está el botón Añadir");
  assert.ok(addBox.x >= box.x - 1, `Añadir se sale por la izquierda ${addBox.x}`);
  assert.ok(addBox.x + addBox.width <= box.x + box.width + 1, `Añadir se sale por la derecha ${addBox.x + addBox.width}/${box.x + box.width}`);
  assert.ok(addBox.y + addBox.height <= box.y + box.height + 1, `Añadir se sale por abajo ${addBox.y + addBox.height}/${box.y + box.height}`);
  const panel = page.getByRole("region", { name: "Panel Add from media vault" });
  const cards = panel.locator("[data-vault-card]");
  const row = await firstRowCount(cards);
  const expectedCols = await gridColumnCount(panel);
  assert.equal(row, expectedCols, `columnas ${row}, cabían ${expectedCols}`);
  const first = await cards.first().boundingBox();
  const lastInRow = await cards.nth(row - 1).boundingBox();
  const gridBox = await panel.locator("[data-vault-grid]").boundingBox();
  assert.ok(first && lastInRow && gridBox, "no se midió la fila de miniaturas");
  assert.ok(first.x >= gridBox.x - 1, `la primera miniatura se recorta ${first.x}/${gridBox.x}`);
  assert.ok(lastInRow.x + lastInRow.width <= gridBox.x + gridBox.width + 1, `la última columna se recorta ${lastInRow.x + lastInRow.width}/${gridBox.x + gridBox.width}`);
}

async function setSidebar(page: Page, mode: "abierto" | "plegado"): Promise<void> {
  const open = page.getByRole("button", { name: "Ampliar menú" });
  const close = page.getByRole("button", { name: "Cerrar menú" });
  const wantOpen = mode === "abierto";
  if (wantOpen && await close.count()) return;
  if (!wantOpen && await open.count()) return;
  if (wantOpen) await open.click({ force: true });
  else await close.click({ force: true });
  await page.waitForTimeout(150);
}

async function captureVaultFits(
  page: Page,
  panel: ReturnType<Page["locator"]>,
  shots: Array<{ width: number; height: number; name: string; sidebar?: "abierto" | "plegado" }>,
): Promise<void> {
  for (const shot of shots) {
    await page.setViewportSize({ width: shot.width, height: shot.height });
    if (shot.sidebar) await setSidebar(page, shot.sidebar);
    await panel.locator("[data-vault-card]").first().waitFor();
    await assertVaultModalFits(page, { width: shot.width, height: shot.height });
    await savePanelShot(page, shot.name);
  }
  await setSidebar(page, "plegado");
}

async function firstRowCount(cards: ReturnType<Page["locator"]>): Promise<number> {
  return cards.evaluateAll((nodes) => {
    const tops = nodes.map((node) => Math.round(node.getBoundingClientRect().top));
    const first = tops[0] ?? 0;
    return tops.filter((top) => Math.abs(top - first) < 8).length;
  });
}

function isVaultQuery(url: string): boolean {
  return url.includes("cXVlcnlWYXVsdE1pcnJvc") || serverExport(url).includes("queryVaultMirror");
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

async function savePanelShot(page: Page, name: string): Promise<string> {
  const shotPath = shotFile(name);
  const copies = [shotPath];
  try {
    await page.screenshot({ path: shotPath });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (code !== "EACCES" && code !== "ENOENT") throw error;
    const fallback = path.join(tmpdir(), name);
    await page.screenshot({ path: fallback });
    copies[0] = fallback;
  }
  const publicDir = "/workspace/fanlink-boveda-capturas";
  try {
    mkdirSync(publicDir, { recursive: true });
    const dest = path.join(publicDir, name);
    copyFileSync(copies[0], dest);
    return dest;
  } catch {
    return copies[0];
  }
}

function vaultView(folderId: string | null = null) {
  const card = {
    tags: [] as string[],
    salesCount: null,
    ventasLabel: "Sin datos",
    bestSellerLabel: null,
    suggestedLabel: "Sin datos",
    buyLabel: null,
    sentToFan: null,
    boughtByFan: null,
    blocked: false,
    history: [],
  };
  const view = {
    notice: null,
    lists: [
      { id: "all", name: "Todos", parentId: null, photos: 22, videos: 18, gifs: 0, audios: 0, hasMedia: true },
      { id: "ducha", name: "B/G LA DUCHA", parentId: null, photos: 4, videos: 2, gifs: 0, audios: 0, hasMedia: true },
      { id: "maquina2", name: "INDIVID. MASTURB CON MAQUINA #2 (EXCLUSIVO FANS VIP)", parentId: null, photos: 0, videos: 12, gifs: 0, audios: 0, hasMedia: true },
    ],
    items: [
      { ...card, id: "m1", title: "foto", kind: "foto", seconds: null, folder: "B/G LA DUCHA", listId: "ducha", listIds: ["ducha"], sentCount: 2, sent: true, priceLabel: "Free", posted: true, offerLabel: null, dateLabel: "2 ene 26" },
      { ...card, id: "m2", title: "clip", kind: "video", seconds: 12, folder: "B/G LA DUCHA", listId: "ducha", listIds: ["ducha"], sentCount: null, sent: null, priceLabel: "$5.00", posted: null, offerLabel: "$5.00", dateLabel: "3 ene 26" },
      { ...card, id: "m3", title: "otra", kind: "foto", seconds: null, folder: "B/G LA DUCHA", listId: "ducha", listIds: ["ducha"], sentCount: null, sent: false, priceLabel: "Sin datos", posted: false, offerLabel: null, dateLabel: null },
      { ...card, id: "m4", title: "mas", kind: "foto", seconds: null, folder: null, listId: null, listIds: [], sentCount: null, sent: null, priceLabel: "Free", posted: null, offerLabel: null, dateLabel: null },
      ...Array.from({ length: 36 }, (_, index) => ({
        ...card,
        id: `m${index + 5}`,
        title: index === 35 ? "ultimo" : `medio ${index + 5}`,
        kind: "foto",
        seconds: null,
        folder: null,
        listId: null,
        listIds: [] as string[],
        sentCount: null,
        sent: null,
        priceLabel: null,
        posted: null,
        offerLabel: null,
        dateLabel: null,
      })),
    ],
    query: {
      text: "", kinds: [], minSeconds: null, maxSeconds: null, uploadedFrom: null, uploadedTo: null, list: null, folderId,
      scope: folderId ? "carpeta" : "todas", couples: [], offer: "todas", minPriceCents: null, maxPriceCents: null, sent: "cualquiera", bought: "cualquiera",
      bestSeller: false, minBuyRate: null, sort: "fecha", themes: [],
    },
  };
  if (!folderId) return view;
  return {
    ...view,
    items: view.items.filter((item) => item.listId === folderId || item.listIds.some((id: string) => id === folderId)),
  };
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

async function startDev(port: number): Promise<ChildProcess> {
  await assertDevPortFree();
  const dataDir = await privatePgliteDir();
  const env: NodeJS.ProcessEnv = { ...process.env, VITE_AUTH_ENABLED: "false", FANLINK_PGLITE_DIR: dataDir, FANLINK_HISTORY_ENABLED: "false" };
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
  const deadline = Date.now() + 40_000;
  let last = "sin respuesta";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok || response.status < 500) return;
      last = String(response.status);
    } catch (error) {
      last = error instanceof Error ? error.message : "error";
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`el servidor no arrancó: ${last}`);
}
