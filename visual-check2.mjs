import { chromium } from "playwright";
const base = "http://127.0.0.1:18081";
const out = "/tmp/fanlink-ui-visual/shots";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(40000);

await page.goto(`${base}/funciones?tab=listas`, { waitUntil: "networkidle" });
await page.getByRole("heading", { name: "Mensajes inteligentes" }).waitFor({ timeout: 40000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/listas2.png` });
const listasText = await page.locator("body").innerText();
console.log("---LISTAS---");
console.log(listasText.slice(0, 1800));
console.log("selects", JSON.stringify(await page.locator("select, [aria-label='Creadora']").evaluateAll((els) => els.map((el) => ({ tag: el.tagName, label: el.getAttribute("aria-label") })))));

// chat: scroll to a visible message and open its menu
await page.goto(`${base}/mensajes`, { waitUntil: "networkidle" });
await page.getByRole("button", { name: /Fan Uno/ }).first().click();
await page.waitForTimeout(2000);
const menus = page.getByTestId("message-menu-button");
const n = await menus.count();
console.log("menu buttons", n);
for (let i = 0; i < n; i++) {
  const btn = menus.nth(i);
  const box = await btn.boundingBox();
  const opacity = await btn.evaluate((el) => getComputedStyle(el).opacity);
  console.log(i, { opacity, box });
}
// pick one fully in viewport
let chosen = -1;
for (let i = 0; i < n; i++) {
  const box = await menus.nth(i).boundingBox();
  if (box && box.y > 80 && box.y + box.height < 700) { chosen = i; break; }
}
console.log("chosen", chosen);
if (chosen >= 0) {
  await menus.nth(chosen).click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/chat-menu2.png` });
  const menu = page.locator("[role='menu']");
  console.log("role menu", await menu.count());
  if (await menu.count()) {
    console.log(await menu.first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        text: el.innerText,
        top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
        overflow: style.overflow,
        position: style.position,
        parent: el.parentElement?.tagName,
      };
    }));
  }
}
await browser.close();
