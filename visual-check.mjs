import { chromium } from "playwright";
const base = "http://127.0.0.1:18081";
const out = "/tmp/fanlink-ui-visual/shots";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(25000);

async function shot(name) {
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: false });
}

async function textInfo() {
  const body = await page.locator("body").innerText();
  return body.slice(0, 2500);
}

const pages = [
  ["listas", `${base}/funciones?tab=listas`],
  ["masivos", `${base}/funciones?tab=masivos`],
  ["enlaces", `${base}/funciones?tab=enlaces`],
  ["promocion", `${base}/funciones?tab=promocion`],
  ["mensajes", `${base}/mensajes`],
];

for (const [name, url] of pages) {
  const resp = await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await shot(name);
  const selects = await page.locator("select").evaluateAll((els) => els.map((el) => ({
    label: el.getAttribute("aria-label"),
    text: el.innerText.slice(0, 80),
  })));
  const creadoraLabels = await page.getByText("Creadora", { exact: false }).evaluateAll((els) => els.slice(0, 12).map((el) => el.textContent?.trim()));
  const todas = await page.getByRole("button", { name: "Todas las creadoras" }).count();
  console.log("PAGE", name, "status", resp?.status(), "url", page.url());
  console.log(" selects", JSON.stringify(selects));
  console.log(" creadora texts", JSON.stringify(creadoraLabels));
  console.log(" todas las creadoras buttons", todas);
}

// automaticos inside masivos
await page.goto(`${base}/funciones?tab=masivos`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
const autoTab = page.getByRole("tab", { name: "Mensajes automáticos" });
if (await autoTab.count()) {
  await autoTab.click();
  await page.waitForTimeout(1500);
}
await shot("automaticos");
console.log("AUTO selects", JSON.stringify(await page.locator("select").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")))));
console.log("AUTO creadora", JSON.stringify(await page.getByText(/Creadora/).evaluateAll((els) => els.slice(0, 8).map((el) => el.textContent?.trim()))));

// chat menu
await page.goto(`${base}/mensajes`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await shot("chat");
const fan = page.getByRole("button", { name: /Fan Uno/ });
console.log("fan buttons", await fan.count());
if (await fan.count()) {
  await fan.first().click();
  await page.waitForTimeout(2000);
}
await shot("chat-open");
const menus = page.getByTestId("message-menu-button");
console.log("message menu buttons", await menus.count());
if (await menus.count()) {
  const btn = menus.first();
  const opacity = await btn.evaluate((el) => getComputedStyle(el).opacity);
  const visible = await btn.isVisible();
  const box = await btn.boundingBox();
  console.log("menu button", { opacity, visible, box });
  await btn.click();
  await page.waitForTimeout(800);
  const fixed = page.getByTestId("fixed-menu");
  console.log("fixed menu count", await fixed.count());
  if (await fixed.count()) {
    const fbox = await fixed.boundingBox();
    console.log("fixed menu box", fbox);
    const clipped = await fixed.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth,
        top: r.top, left: r.left, bottom: r.bottom, right: r.right,
        parent: el.parentElement?.tagName,
      };
    });
    console.log("fixed menu clip", clipped);
  }
  await shot("chat-menu");
}
await browser.close();
