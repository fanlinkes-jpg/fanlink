/**
 * Menú del traductor (arriba) y panel Translation del cuadro de escribir, montados de verdad en happy-dom
 * con el servidor SIMULADO (fetch falso). Nada llega a Google ni a OnlyFans. Textos inventados.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { rolldown } from "rolldown";

const root = path.resolve(import.meta.dirname, "../..");
const src = path.join(root, "src");

const HARNESS = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { ComposerTranslation, TranslateControl } from "@/features/translate-ui";
  import { setFanChoice, useFanChoice } from "@/lib/ui-prefs";
  const fanTexts = ["Hi baby, how are you today?", "I really love your pictures"];
  export const sentTexts = [];
  function Harness() {
    const [draft, setDraft] = useState("");
    const fanChoice = useFanChoice();
    return (
      <div>
        <TranslateControl />
        <input aria-label="borrador" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <ComposerTranslation
          draft={draft}
          fanTexts={fanTexts}
          fanChoice={fanChoice}
          onFanChoice={setFanChoice}
          onUse={(text) => setDraft(text)}
          onSend={(text) => { sentTexts.push(text); }}
          sendBlocked={null}
          canUndo={false}
          onUndo={() => undefined}
        />
      </div>
    );
  }
  export function mount(container) { const root = createRoot(container); root.render(<Harness />); return root; }
`;

function installDom(): { document: Document; window: Window; restore: () => void } {
  const window = new Window({ url: "http://localhost/" });
  const keys = ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLSelectElement", "Element", "Node", "Event", "KeyboardEvent", "MouseEvent", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "matchMedia"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "window" ? window : (window as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { value: typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind?.(window) ?? value : value, configurable: true, writable: true });
  }
  for (const key of ["HTMLElement", "HTMLInputElement", "HTMLSelectElement", "Element", "Node", "Event", "KeyboardEvent", "MouseEvent", "MutationObserver"] as const) {
    Object.defineProperty(globalThis, key, { value: (window as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  saved.set("fetch", Object.getOwnPropertyDescriptor(globalThis, "fetch"));
  return {
    document: window.document as unknown as Document,
    window,
    restore() {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

async function bundleHarness(): Promise<{ file: string; dir: string }> {
  const cache = path.join(root, "node_modules/.cache");
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(path.join(cache, "translate-ui-"));
  const bundle = await rolldown({
    input: "virtual:harness",
    platform: "browser",
    logLevel: "silent",
    transform: { jsx: { runtime: "automatic" }, define: { "process.env.NODE_ENV": JSON.stringify("development") } },
    resolve: { alias: { "@": src } },
    plugins: [{
      name: "harness",
      resolveId(id) {
        return id === "virtual:harness" ? `\0${id}` : null;
      },
      load(id) {
        return id === "\0virtual:harness" ? { code: HARNESS, moduleType: "tsx" } : null;
      },
    }],
  });
  const file = path.join(dir, "harness.mjs");
  await bundle.write({ file, format: "esm", codeSplitting: false });
  await bundle.close();
  return { file, dir };
}

async function act(fn: () => void): Promise<void> {
  fn();
  await new Promise((resolve) => setTimeout(resolve, 60));
}

async function until<T>(read: () => T | null | undefined | false, label: string, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`No apareció: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("[simulada] lo que escribes se traduce al idioma del fan, un 429 pasajero no se ve, el idioma se define arriba y nada se envía solo", async () => {
  const { restore, document, window } = installDom();
  const requests: Array<{ mode?: string; texts: string[]; target?: string }> = [];
  let busyOnce = true;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (_url: string, init?: { method?: string; body?: string }) => {
      const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (init?.method === "GET") return reply({ configured: true });
      const body = JSON.parse(init!.body!) as { mode?: string; texts: string[]; target?: string };
      requests.push(body);
      if (body.mode === "detect") return reply({ languages: body.texts.map(() => ({ language: "en", confidence: 0.95 })) });
      if (busyOnce) {
        busyOnce = false;
        return { ok: false, status: 429, json: async () => ({ error: "ritmo" }) };
      }
      return reply({ texts: body.texts.map((text) => `[${body.target}] ${text}`), sources: body.texts.map(() => "es"), source: "es", same: false });
    },
  });
  const built = await bundleHarness();
  let mounted: { unmount(): void } | null = null;
  try {
    const mod = await import(pathToFileURL(built.file).href) as { mount: (container: Element) => { unmount(): void }; sentTexts: string[] };
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = mod.mount(container);
    const draftBox = () => document.querySelector("input[aria-label='borrador']") as HTMLInputElement;
    const shown = () => document.querySelector("[data-translation-text]")?.textContent ?? null;
    const type = async (value: string) => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(draftBox(), value);
      draftBox().dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      await act(() => undefined);
    };

    // 1. El primer intento da 429 («ocupado»); el cliente repite solo y el chatter nunca ve el aviso.
    await until(() => draftBox(), "cuadro de escribir");
    await type("Hola cariño, ¿cómo estás?");
    await until(() => shown() === "[en] Hola cariño, ¿cómo estás?", "traducción al idioma detectado del fan", 8000);
    assert.doesNotMatch(document.body.textContent ?? "", /ocupado/i, "un 429 pasajero no llega a la pantalla");
    assert.ok(requests.filter((r) => r.mode !== "detect").length >= 2, "se repitió la petición");
    assert.deepEqual(mod.sentTexts, [], "no se envía solo");

    // 2. El idioma se define arriba, en el menú del traductor, y la traducción lo usa en vez del detectado.
    await act(() => (document.querySelector("button[aria-label='Ajustes de traducción']") as HTMLButtonElement).click());
    const menu = await until(() => document.querySelector("[role='dialog'][aria-label='Traducir mensajes de fans']"), "menú del traductor");
    const fanSelect = menu.querySelector("select[aria-label='Idioma al que escribo a los fans']") as HTMLSelectElement;
    assert.ok(fanSelect, "el menú tiene el idioma al que se traduce lo que escribo");
    assert.equal(fanSelect.value, "auto");
    await act(() => {
      fanSelect.value = "pt";
      fanSelect.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
    await until(() => shown() === "[pt] Hola cariño, ¿cómo estás?", "traducido al idioma elegido arriba");
    assert.equal(document.querySelector("button[aria-label='Idioma de destino de la traducción']")?.textContent, "Portugués");
    assert.deepEqual(mod.sentTexts, []);

    // 3. Enviar traducción solo lo hace el clic explícito del chatter.
    const sendButton = [...document.querySelectorAll("button")].find((b) => b.textContent === "Enviar traducción") as HTMLButtonElement;
    assert.equal(sendButton.disabled, false);
    await act(() => sendButton.click());
    assert.deepEqual(mod.sentTexts, ["[pt] Hola cariño, ¿cómo estás?"]);

    // 4. «Traducir la conversación» del menú y el botón de encendido de arriba son el mismo interruptor.
    const power = document.querySelector("button[aria-label='Traducción automática']") as HTMLButtonElement;
    const inMenu = menu.querySelector("button[role='switch'][aria-label='Traducir la conversación']") as HTMLButtonElement;
    assert.ok(inMenu);
    assert.equal(power.getAttribute("aria-checked"), "false");
    await act(() => inMenu.click());
    assert.equal(power.getAttribute("aria-checked"), "true");
    assert.equal(inMenu.getAttribute("aria-checked"), "true");
    await act(() => power.click());
    assert.equal(inMenu.getAttribute("aria-checked"), "false");
    assert.ok(menu.querySelector("button[role='switch'][aria-label='Ocultar texto original']"));
    assert.ok(menu.querySelector("select[aria-label='Idioma de destino']"));
  } finally {
    mounted?.unmount();
    await new Promise((resolve) => setTimeout(resolve, 150));
    restore();
    rmSync(built.dir, { recursive: true, force: true });
  }
});
