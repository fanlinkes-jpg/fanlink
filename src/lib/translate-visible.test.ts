/**
 * Traducir solo lo que se ve: con 80 mensajes, abrir pide 5; al subir se piden los que se van viendo y nada que
 * no se haya visto. Montado de verdad en happy-dom con IntersectionObserver y servidor SIMULADOS. Textos inventados.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { rolldown } from "rolldown";
import { mayTranslate, recentFanKeys, shouldTranslate, TRANSLATE_OPEN_COUNT } from "./translate-visible.ts";

const root = path.resolve(import.meta.dirname, "../..");
const src = path.join(root, "src");

test("abrir traduce los últimos 4 del fan, de abajo hacia arriba, y la constante es 4", () => {
  assert.equal(TRANSLATE_OPEN_COUNT, 4);
  const messages = Array.from({ length: 80 }, (_, index) => ({ messageKey: `m${index}`, fromFan: index % 4 !== 3, body: index % 10 === 0 ? "  " : `texto ${index}` }));
  const keys = recentFanKeys(messages);
  assert.equal(keys.size, 4);
  const expected = messages.filter((m) => m.fromFan && m.body.trim() !== "").slice(-4).map((m) => m.messageKey);
  assert.deepEqual([...keys], expected);
  assert.equal(keys.has(expected.at(-1)!), true, "el más nuevo entra");
  assert.equal(keys.has("m0"), false);
});

test("un mensaje lejano solo se traduce si se vio y la lista se movió", () => {
  assert.equal(mayTranslate({ recent: true, seen: false, moved: false }), true);
  assert.equal(mayTranslate({ recent: false, seen: true, moved: false }), false);
  assert.equal(mayTranslate({ recent: false, seen: false, moved: true }), false);
  assert.equal(mayTranslate({ recent: false, seen: true, moved: true }), true);
});

test("apagado arriba no se traduce nada; el icono de un mensaje es una orden explícita", () => {
  assert.equal(shouldTranslate({ auto: false, override: null, allowed: true }), false);
  assert.equal(shouldTranslate({ auto: true, override: null, allowed: false }), false);
  assert.equal(shouldTranslate({ auto: true, override: null, allowed: true }), true);
  assert.equal(shouldTranslate({ auto: true, override: "off", allowed: true }), false);
  assert.equal(shouldTranslate({ auto: false, override: "on", allowed: false }), true);
});

const HARNESS = `
  import { useState, useEffect, useRef } from "react";
  import { createRoot } from "react-dom/client";
  import { recentFanKeys, shouldTranslate, useTranslateGate } from "@/lib/translate-visible";
  import { setAutoTranslate, useAutoTranslate } from "@/lib/ui-prefs";
  import { useTranslated } from "@/lib/use-translator";
  function Msg({ message, recent, moved }) {
    const gate = useTranslateGate(recent, moved);
    const auto = useAutoTranslate();
    const translated = useTranslated({ texts: [message.body], enabled: shouldTranslate({ auto, override: null, allowed: gate.allowed }), target: "es" });
    return <li ref={gate.ref} data-i={message.messageKey} data-state={translated.state}>{translated.state === "done" ? translated.texts[0] : message.body}</li>;
  }
  function List({ messages }) {
    const recent = recentFanKeys(messages);
    const [moved, setMoved] = useState(false);
    const box = useRef(null);
    useEffect(() => {
      const node = box.current;
      const on = () => setMoved(true);
      node.addEventListener("wheel", on, { once: true });
      return () => node.removeEventListener("wheel", on);
    }, []);
    return <ol ref={box} data-list>{messages.map((message) => <Msg key={message.messageKey} message={message} recent={recent.has(message.messageKey)} moved={moved} />)}</ol>;
  }
  export { setAutoTranslate };
  export function mount(container, messages) { const root = createRoot(container); root.render(<List messages={messages} />); return root; }
`;

function installDom(): { document: Document; window: Window; restore: () => void } {
  const window = new Window({ url: "http://localhost/" });
  const keys = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "matchMedia"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "window" ? window : (window as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { value: typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind?.(window) ?? value : value, configurable: true, writable: true });
  }
  for (const key of ["HTMLElement", "Element", "Node", "Event", "MutationObserver"] as const) {
    Object.defineProperty(globalThis, key, { value: (window as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  saved.set("fetch", Object.getOwnPropertyDescriptor(globalThis, "fetch"));
  saved.set("IntersectionObserver", Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver"));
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
  const dir = mkdtempSync(path.join(cache, "translate-visible-"));
  const bundle = await rolldown({
    input: "virtual:harness",
    platform: "browser",
    logLevel: "silent",
    transform: { jsx: { runtime: "automatic" }, define: { "process.env.NODE_ENV": JSON.stringify("development") } },
    resolve: { alias: { "@": src } },
    plugins: [{
      name: "harness",
      resolveId: (id) => (id === "virtual:harness" ? `\0${id}` : null),
      load: (id) => (id === "\0virtual:harness" ? { code: HARNESS, moduleType: "tsx" } : null),
    }],
  });
  const file = path.join(dir, "harness.mjs");
  await bundle.write({ file, format: "esm", codeSplitting: false });
  await bundle.close();
  return { file, dir };
}

const settle = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));

test("[simulada] con 80 mensajes, apagado no pide nada; encendido, abrir pide exactamente 4; al subir se piden solo los que se ven, hasta traducirlos todos", async () => {
  const { restore, document, window } = installDom();
  // IntersectionObserver falso: el test decide qué mensajes entran en pantalla.
  const observed = new Map<Element, (entries: Array<{ isIntersecting: boolean; target: Element }>) => void>();
  class FakeObserver {
    callback: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void;
    constructor(callback: FakeObserver["callback"]) { this.callback = callback; }
    observe(node: Element) { observed.set(node, this.callback); }
    disconnect() { for (const [node, callback] of observed) if (callback === this.callback) observed.delete(node); }
    unobserve(node: Element) { observed.delete(node); }
  }
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: FakeObserver });
  const asked: string[] = [];
  let posts = 0;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (_url: string, init?: { method?: string; body?: string }) => {
      const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (init?.method === "GET") return reply({ configured: true });
      const body = JSON.parse(init!.body!) as { texts: string[]; target: string };
      posts += 1;
      asked.push(...body.texts);
      return reply({ texts: body.texts.map((text) => `ES:${text}`), sources: body.texts.map(() => "en"), source: "en", same: false });
    },
  });
  const built = await bundleHarness();
  let mounted: { unmount(): void } | null = null;
  try {
    const mod = await import(pathToFileURL(built.file).href) as { setAutoTranslate: (value: boolean) => void; mount: (container: Element, messages: unknown[]) => { unmount(): void } };
    const messages = Array.from({ length: 80 }, (_, index) => ({ messageKey: `m${index}`, fromFan: true, body: `Hello number ${index}` }));
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = mod.mount(container, messages);
    await settle(400);

    // 0. Apagado arriba (por defecto): con 80 mensajes abiertos no se pide NADA, ni traducción ni detección.
    assert.equal(posts, 0, "apagado: 0 peticiones");
    assert.equal(asked.length, 0);
    assert.equal(document.querySelector("[data-i='m79']")!.getAttribute("data-state"), "idle");
    mod.setAutoTranslate(true);
    await settle(400);

    const see = async (indexes: number[]) => {
      for (const index of indexes) {
        const node = document.querySelector(`[data-i='m${index}']`)!;
        observed.get(node as unknown as Element)?.([{ isIntersecting: true, target: node as unknown as Element }]);
      }
      await settle(300);
    };
    const texts = (indexes: number[]) => indexes.map((index) => `Hello number ${index}`);

    // 1. Encendido: solo los 4 últimos, en una petición.
    assert.deepEqual([...asked].sort(), texts([76, 77, 78, 79]).sort());
    assert.equal(posts, 1);
    assert.equal(document.querySelector("[data-i='m79']")!.textContent, "ES:Hello number 79");
    assert.equal(document.querySelector("[data-i='m10']")!.getAttribute("data-state"), "idle");

    // 2. Se ven mensajes de más arriba, pero la lista no se ha movido: sigue sin pedirse nada más.
    await see([70, 71, 72, 73, 74, 75]);
    assert.equal(asked.length, 4, "sin mover la lista no se piden los visibles lejanos");

    // 3. La persona sube (rueda): lo que ya se veía y lo que va entrando se pide, solo eso.
    document.querySelector("[data-list]")!.dispatchEvent(new window.Event("wheel", { bubbles: true }) as unknown as Event);
    await settle(300);
    assert.deepEqual([...asked.slice(4)].sort(), texts([70, 71, 72, 73, 74, 75]).sort());
    const before = asked.length;
    await see([60, 61, 62]);
    assert.deepEqual([...asked.slice(before)].sort(), texts([60, 61, 62]).sort());
    assert.equal(document.querySelector("[data-i='m50']")!.getAttribute("data-state"), "idle", "lo que no se ha visto no se traduce");

    // 4. Subiendo hasta arriba (menos un mensaje que nunca entra en pantalla) se traduce todo lo visto, sin repetir.
    await see(Array.from({ length: 70 }, (_, index) => index).filter((index) => index !== 33).reverse());
    assert.equal(asked.length, 79);
    assert.equal(asked.includes("Hello number 33"), false, "un mensaje que nunca se vio no se pide");
    assert.equal(new Set(asked).size, asked.length, "sin textos repetidos");
    assert.ok(posts <= 12, `peticiones agrupadas en lotes: ${posts}`);
    assert.equal(document.querySelector("[data-i='m0']")!.textContent, "ES:Hello number 0");
    assert.equal(document.querySelector("[data-i='m33']")!.getAttribute("data-state"), "idle");
  } finally {
    mounted?.unmount();
    await settle(150);
    restore();
    rmSync(built.dir, { recursive: true, force: true });
  }
});
