import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium, type BrowserContext } from "playwright";
import { asciiKeyFor, isPrintableAscii, runLoginCommands, textCommands } from "../live/login-keyboard.ts";
import { loginInputCommands } from "../live/login-view.ts";

const ALL_PRINTABLE_ASCII = Array.from({ length: 95 }, (_, index) => String.fromCharCode(0x20 + index)).join("");

test("teclado US: los 95 ASCII imprimibles tienen key, code y keyCode, sin repetir tecla física con otro keyCode", () => {
  assert.equal(ALL_PRINTABLE_ASCII.length, 95);
  const byCode = new Map<string, number>();
  for (const char of ALL_PRINTABLE_ASCII) {
    assert.equal(isPrintableAscii(char), true);
    const spec = asciiKeyFor(char);
    assert.ok(spec, `sin entrada para ${JSON.stringify(char)}`);
    assert.equal(spec.key, char);
    assert.ok(spec.code.length > 0);
    const known = byCode.get(spec.code);
    assert.ok(known === undefined || known === spec.keyCode, `${spec.code} con dos keyCode`);
    byCode.set(spec.code, spec.keyCode);
  }
  // Tabla de Playwright (distribución US) en los casos que se rompían.
  assert.deepEqual(asciiKeyFor("."), { key: ".", code: "Period", keyCode: 190, shift: false });
  assert.deepEqual(asciiKeyFor("@"), { key: "@", code: "Digit2", keyCode: 50, shift: true });
  assert.deepEqual(asciiKeyFor("#"), { key: "#", code: "Digit3", keyCode: 51, shift: true });
  assert.deepEqual(asciiKeyFor("("), { key: "(", code: "Digit9", keyCode: 57, shift: true });
  assert.deepEqual(asciiKeyFor("'"), { key: "'", code: "Quote", keyCode: 222, shift: false });
  assert.deepEqual(asciiKeyFor("A"), { key: "A", code: "KeyA", keyCode: 65, shift: true });
  assert.deepEqual(asciiKeyFor(" "), { key: " ", code: "Space", keyCode: 32, shift: false });
  assert.equal(asciiKeyFor("ñ"), null);
  assert.equal(asciiKeyFor("\n"), null);
  // Ningún carácter ASCII usa el keyCode 46 (Supr), 8 (Retroceso) ni 37-40 (flechas).
  for (const char of ALL_PRINTABLE_ASCII) {
    assert.equal([8, 13, 27, 37, 38, 39, 40, 46].includes(asciiKeyFor(char)!.keyCode), false, `${char} usa un keyCode de edición`);
  }
});

type Typed = { value: string; events: Array<{ type: string; key: string; code: string; shift: boolean }>; submitted: string | null };

/** Escribe por la misma ruta CDP que serveLoginView (loginInputCommands + runLoginCommands) en un input de contraseña. */
async function typeIntoPassword(input: Parameters<typeof loginInputCommands>[0][], enter = false): Promise<Typed> {
  const dir = await mkdtemp(path.join(tmpdir(), "fanlink-kb-"));
  let submitted: string | null = null;
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/enviar")) submitted = new URL(req.url, "http://x").searchParams.get("p");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><form action="/enviar" method="get"><input id="p" name="p" type="password" autocomplete="off"></form>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("sin puerto");
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(dir, { headless: true, viewport: { width: 1440, height: 900 } });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.evaluate(() => {
      const events: Array<{ type: string; key: string; code: string; shift: boolean }> = [];
      (window as unknown as { __events: typeof events }).__events = events;
      for (const type of ["keydown", "keyup"]) {
        document.addEventListener(type, (event) => {
          const key = event as KeyboardEvent;
          events.push({ type, key: key.key, code: key.code, shift: key.shiftKey });
        });
      }
    });
    await page.focus("#p");
    const session = await context.newCDPSession(page);
    const viewport = { width: 1440, height: 900 };
    for (const item of input) {
      const commands = loginInputCommands(item, viewport, () => 0);
      assert.ok(commands);
      await runLoginCommands(
        (method, params) => session.send(method as "Input.dispatchKeyEvent", params as never),
        commands,
        async () => undefined,
      );
    }
    if (enter) await page.waitForURL(/\/enviar/, { timeout: 5_000 });
    const value = enter ? "" : await page.inputValue("#p");
    const events = enter ? [] : await page.evaluate(() => (window as unknown as { __events: Typed["events"] }).__events);
    return { value, events, submitted };
  } finally {
    await context?.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("navegador real: los 95 ASCII imprimibles llegan exactos a un input de contraseña por la ruta CDP del login", { timeout: 60_000 }, async () => {
  const typed = await typeIntoPassword([{ type: "text", text: ALL_PRINTABLE_ASCII }]);
  assert.equal(typed.value, ALL_PRINTABLE_ASCII);
  // Cada carácter genera keydown y keyup con su key; los que llevan Mayús, con shiftKey.
  const downs = typed.events.filter((event) => event.type === "keydown" && event.key !== "Shift");
  assert.deepEqual(downs.map((event) => event.key).join(""), ALL_PRINTABLE_ASCII);
  const ups = typed.events.filter((event) => event.type === "keyup" && event.key !== "Shift");
  assert.deepEqual(ups.map((event) => event.key).join(""), ALL_PRINTABLE_ASCII);
  for (const event of downs) {
    assert.equal(event.shift, asciiKeyFor(event.key)!.shift, `shiftKey de ${JSON.stringify(event.key)}`);
    assert.equal(event.code, asciiKeyFor(event.key)!.code, `code de ${JSON.stringify(event.key)}`);
  }
  // Shift se suelta tras cada carácter: el último evento es el keyup de Shift o de «~», nunca un Shift colgado.
  const shiftDown = typed.events.filter((event) => event.type === "keydown" && event.key === "Shift").length;
  const shiftUp = typed.events.filter((event) => event.type === "keyup" && event.key === "Shift").length;
  assert.equal(shiftDown, shiftUp);
});

test("navegador real: un correo y una contraseña con puntos y símbolos llegan sin perder caracteres", { timeout: 60_000 }, async () => {
  for (const secret of ["x@gmail.com", "P.a$$w0rd#2026 (a)'&%", "ñandú.é€ ok."]) {
    const typed = await typeIntoPassword([{ type: "text", text: secret }]);
    assert.equal(typed.value, secret);
  }
});

test("navegador real: Enter envía el formulario con el valor exacto", { timeout: 60_000 }, async () => {
  const secret = "a.b@c.d#E";
  const typed = await typeIntoPassword(
    [
      { type: "text", text: secret },
      { type: "key", key: "Enter", code: "Enter", down: true },
      { type: "key", key: "Enter", code: "Enter", down: false },
    ],
    true,
  );
  assert.equal(typed.submitted, secret);
});

test("textCommands: el primer comando no lleva pausa y los demás sí", () => {
  const commands = textCommands("a@", () => 0);
  assert.equal(commands[0]!.delayBeforeMs, undefined);
  for (const command of commands.slice(1)) assert.equal(command.delayBeforeMs, 25);
});
