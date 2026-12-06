/**
 * Prueba del selector de medios del masivo con el modal de la bóveda de verdad (VaultBrowser + VaultModalFrame +
 * diálogo de precio del chat), empaquetado con rolldown y montado en happy-dom. Solo se sustituyen las llamadas al servidor.
 * Datos inventados. Sin probar contra OnlyFans.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { rolldown } from "rolldown";
import { emptyPiece, emptyWizard, validateStep, type MassPiece } from "./wizard.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const src = path.join(root, "src");

const SERVER_STUBS: Record<string, string> = {
  "@/lib/of-sessions": `
    const card = (id, title) => ({ id, title, kind: "foto", seconds: null, folder: null, listId: null, listIds: [], tags: [], salesCount: null, sentCount: null, sent: null, priceLabel: null, posted: null, hoverClip: false, ventasLabel: "", bestSellerLabel: null, suggestedLabel: "", offerLabel: null, buyLabel: null, dateLabel: null, sentToFan: null, boughtByFan: null, blocked: false, history: [] });
    export const calls = { mirror: 0, live: [] };
    export async function queryVaultMirror() { calls.mirror += 1; return { items: [card("m1", "Foto uno"), card("m2", "Foto dos"), card("m3", "Foto tres")], lists: [], notice: null }; }
    export async function readChatVault(args) { calls.live.push(args.data); return { items: [{ id: "m1", title: "Foto uno", kind: "foto" }, { id: "m2", title: "Foto dos", kind: "foto" }, { id: "m3", title: "Foto tres", kind: "foto" }], reason: null, hasMore: false, nextOffset: 0, cached: false }; }
    export async function readFanPurchases() { return { maxCents: null, avgCents: null, points: [] }; }
  `,
  "@/lib/smart-lists-api": "export async function loadFanPpv() { return { suggestion: null, origin: null, segment: null }; }",
  // Los avisos (toast) se registran para comprobar qué ve la persona; el Toaster real no se monta.
  sonner: `
    export const toasts = [];
    const push = (kind) => (text) => { toasts.push({ kind, text: String(text) }); return toasts.length; };
    export const toast = Object.assign(push("default"), { message: push("message"), error: push("error"), success: push("success"), info: push("info"), warning: push("warning"), dismiss() {} });
    export function Toaster() { return null; }
  `,
};

const HARNESS = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { MassMediaPicker } from "@/features/mass-media-picker";
  import { calls } from "@/lib/of-sessions";
  import { toasts } from "sonner";
  let current = null;
  const clusters = [{ tier: "whale", label: "Whale", count: 2 }, { tier: "top", label: "Top", count: 1 }];
  function Harness({ initial }) {
    const [piece, setPiece] = useState(initial);
    current = piece;
    return <MassMediaPicker creatorId="c1" piece={piece} clusters={clusters} onChange={setPiece} />;
  }
  export const getPiece = () => current;
  export { calls, toasts };
  export function mount(container, initial) { const root = createRoot(container); root.render(<Harness initial={initial} />); return root; }
`;

function installDom(): { document: Document; window: Window; restore: () => void } {
  const window = new Window({ url: "http://localhost/" });
  const keys = ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "KeyboardEvent", "MouseEvent", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "matchMedia"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "window" ? window : (window as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { value: typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind?.(window) ?? value : value, configurable: true, writable: true });
  }
  for (const key of ["HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "KeyboardEvent", "MouseEvent", "MutationObserver"] as const) {
    Object.defineProperty(globalThis, key, { value: (window as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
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
  const dir = mkdtempSync(path.join(cache, "mass-media-picker-"));
  const bundle = await rolldown({
    input: "virtual:harness",
    platform: "browser",
    logLevel: "silent",
    transform: { jsx: { runtime: "automatic" }, define: { "process.env.NODE_ENV": JSON.stringify("development") } },
    resolve: { alias: { "@": src } },
    plugins: [{
      name: "harness",
      resolveId(id) {
        if (id === "virtual:harness" || id in SERVER_STUBS) return `\0${id}`;
        return null;
      },
      load(id) {
        if (id === "\0virtual:harness") return { code: HARNESS, moduleType: "tsx" };
        const stub = SERVER_STUBS[id.slice(1)];
        return stub ? { code: stub, moduleType: "js" } : null;
      },
    }],
  });
  const file = path.join(dir, "harness.mjs");
  await bundle.write({ file, format: "esm", codeSplitting: false });
  await bundle.close();
  return { file, dir };
}

/** Sin act de React (en el empaquetado abre canales que no se cierran): se actúa y se deja correr el bucle. */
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

test("Abrir bóveda abre el modal del chat; se eligen 2 medios, uno gratis y otro de pago con precio; no se rellena solo", async () => {
  const { restore, document, window } = installDom();
  const built = await bundleHarness();
  let root: { unmount(): void } | null = null;
  try {
    const mod = await import(pathToFileURL(built.file).href) as {
      mount: (container: Element, initial: MassPiece) => { unmount(): void };
      getPiece: () => MassPiece;
      calls: { mirror: number; live: Array<Record<string, unknown>> };
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = mod.mount(container, { ...emptyPiece(), body: "Hola {name}" });

    // 1. Sin pulsar nada no se lee la bóveda ni hay medios: nada se rellena con lo último.
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(mod.calls.mirror, 0);
    assert.equal(mod.calls.live.length, 0);
    assert.equal(document.querySelector("[data-vault-modal]"), null);
    assert.equal(document.querySelector("input[aria-label='Buscar en la bóveda']"), null);
    assert.deepEqual(mod.getPiece().vaultIds, []);
    const openButton = [...document.querySelectorAll("button")].find((b) => b.textContent === "Abrir bóveda");
    assert.ok(openButton, "falta el botón Abrir bóveda");

    // 2. El botón abre el mismo modal que el chat y lee la bóveda de esa creadora.
    await act(() => { (openButton as HTMLButtonElement).click(); });
    await until(() => document.querySelector("[data-vault-modal]"), "modal de la bóveda");
    assert.ok(document.querySelector("[role='region'][aria-label='Panel Add from media vault']"));
    const cards = await until(() => {
      const found = [...document.querySelectorAll("[data-vault-card]")];
      return found.length >= 3 ? found : null;
    }, "tarjetas de la bóveda");
    assert.equal(cards.length, 3);
    assert.equal(mod.calls.live.length, 1);
    assert.equal(mod.calls.live[0]!.creatorId, "c1");
    assert.equal(mod.calls.live[0]!.purpose, "masivo");

    // 3. Elegir 2 y añadir: entran los dos, gratis (el mensaje aún no tiene precio).
    const pick = (index: number) => (cards[index]!.closest("button[aria-pressed]") as HTMLButtonElement);
    await act(() => { pick(0).click(); pick(1).click(); });
    const add = [...document.querySelectorAll("button")].find((b) => /^Añadir 2$/.test(b.textContent ?? ""));
    assert.ok(add, "falta «Añadir 2»");
    await act(() => { (add as HTMLButtonElement).click(); });
    assert.equal(document.querySelector("[data-vault-modal]"), null, "el modal se cierra al añadir");
    assert.deepEqual(mod.getPiece().vaultIds, ["m1", "m2"]);
    assert.deepEqual(mod.getPiece().ppvVaultIds, []);
    assert.equal(document.querySelectorAll("[data-testid='mass-media-chosen'] [data-media-id]").length, 2);
    assert.deepEqual([...document.querySelectorAll("[data-testid='mass-media-chosen'] [data-media-id]")].map((n) => n.getAttribute("data-media-id")), ["m1", "m2"]);

    // 4. El segundo pasa a de pago: pide el precio como el chat y lo guarda para los tipos de fan.
    const toPaid = document.querySelector("[data-media-id='m2'] button[aria-pressed]") as HTMLButtonElement;
    assert.match(toPaid.getAttribute("aria-label") ?? "", /Gratis\. Pulsar para dejarlo de pago/);
    await act(() => { toPaid.click(); });
    const dialog = await until(() => document.querySelector("[role='dialog'][aria-labelledby='precio-del-mensaje']"), "diálogo de precio");
    assert.match(dialog.textContent ?? "", /PPV del masivo/);
    assert.doesNotMatch(dialog.textContent ?? "", /PPV para este fan/);
    const input = dialog.querySelector("input[aria-label='Precio']") as HTMLInputElement;
    const typePrice = async (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      await act(() => undefined);
    };
    await typePrice("5,50");
    assert.match(dialog.textContent ?? "", /número entero de 3 a 200/);
    await typePrice("201");
    assert.match(dialog.textContent ?? "", /número entero de 3 a 200/);
    await typePrice("10");
    const save = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Guardar") as HTMLButtonElement;
    assert.equal(save.disabled, false);
    await act(() => { save.click(); });
    const piece = mod.getPiece();
    assert.deepEqual(piece.vaultIds, ["m1", "m2"]);
    assert.deepEqual(piece.ppvVaultIds, ["m2"]);
    assert.deepEqual(piece.prices, { whale: 1_000, top: 1_000 });
    const order = [...document.querySelectorAll("[data-testid='mass-media-chosen'] [data-media-id]")].map((n) => n.getAttribute("data-media-id"));
    assert.deepEqual(order, ["m1", "m2"], "el orden en pantalla es el de envío, no gratis primero");
    assert.equal(document.querySelectorAll("[data-testid='mass-media-free-item']").length, 1);
    assert.equal(document.querySelectorAll("[data-testid='mass-media-paid-item']").length, 1);
    const wizard = { ...emptyWizard(), name: "Prueba", messages: [piece] };
    assert.deepEqual(validateStep(2, wizard, { now: new Date("2026-12-02T10:00:00Z"), audience: { count: 3, clusters: [{ tier: "whale", label: "Whale", count: 2 }, { tier: "top", label: "Top", count: 1 }], drops: {} as never, missing: [] } }), []);

    // 5. Quitar el de pago deja el gratis y sin precio huérfano.
    const remove = document.querySelector("[data-testid='mass-media-paid-item'] button[aria-label^='Quitar']") as HTMLButtonElement;
    await act(() => { remove.click(); });
    assert.deepEqual(mod.getPiece().vaultIds, ["m1"]);
    assert.deepEqual(mod.getPiece().prices, {});
  } finally {
    root?.unmount();
    await window.happyDOM.close();
    restore();
    rmSync(built.dir, { recursive: true, force: true });
  }
});

test("Cambiar precio se abre con el importe actual y avisa si los tipos ya tienen precios distintos (B3)", async () => {
  const { restore, document, window } = installDom();
  const built = await bundleHarness();
  let root: { unmount(): void } | null = null;
  try {
    const mod = await import(pathToFileURL(built.file).href) as {
      mount: (container: Element, initial: MassPiece) => { unmount(): void };
      getPiece: () => MassPiece;
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const base = { ...emptyPiece(), body: "Hola {name}", vaultIds: ["m1", "m2"], ppvVaultIds: ["m2"] };
    root = mod.mount(container, { ...base, prices: { whale: 1_000, top: 1_000 } });
    const change = await until(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Cambiar precio"), "botón Cambiar precio");
    await act(() => { (change as HTMLButtonElement).click(); });
    const dialog = await until(() => document.querySelector("[role='dialog'][aria-labelledby='precio-del-mensaje']"), "diálogo de precio");
    const input = dialog.querySelector("input[aria-label='Precio']") as HTMLInputElement;
    assert.equal(input.value, "10");
    assert.equal(dialog.querySelector("[data-testid='price-dialog-warning']"), null);
    const cancel = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Cancelar") as HTMLButtonElement;
    await act(() => { cancel.click(); });
    root.unmount();
    container.replaceChildren();
    root = mod.mount(container, { ...base, prices: { whale: 1_000, top: 2_000 } });
    const changeMixed = await until(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Cambiar precio"), "botón Cambiar precio (distintos)");
    await act(() => { changeMixed.click(); });
    const mixed = await until(() => document.querySelector("[role='dialog'][aria-labelledby='precio-del-mensaje']"), "diálogo con aviso");
    assert.match(mixed.querySelector("[data-testid='price-dialog-warning']")?.textContent ?? "", /precios distintos por tipo de fan/);
    assert.equal((mixed.querySelector("input[aria-label='Precio']") as HTMLInputElement).value, "");
  } finally {
    root?.unmount();
    await window.happyDOM.close();
    restore();
    rmSync(built.dir, { recursive: true, force: true });
  }
});

type Harness = {
  mount: (container: Element, initial: MassPiece) => { unmount(): void };
  getPiece: () => MassPiece;
  toasts: Array<{ kind: string; text: string }>;
};

async function withHarness(run: (mod: Harness, document: Document, window: Window) => Promise<void>): Promise<void> {
  const { restore, document, window } = installDom();
  const built = await bundleHarness();
  try {
    const mod = await import(pathToFileURL(built.file).href) as Harness;
    await run(mod, document, window);
  } finally {
    await window.happyDOM.close();
    restore();
    rmSync(built.dir, { recursive: true, force: true });
  }
}

const priceDialog = (document: Document) => document.querySelector("[role='dialog'][aria-labelledby='precio-del-mensaje']");

async function typeInto(window: Window, input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  await act(() => undefined);
}

test("B4: al dejar gratis el único medio de pago, el precio se quita y sale el aviso", async () => {
  await withHarness(async (mod, document) => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = mod.mount(container, { ...emptyPiece(), body: "Hola", vaultIds: ["m1", "m2"], ppvVaultIds: ["m2"], prices: { whale: 1_000, top: 1_000 } });
    try {
      const paid = await until(() => document.querySelector("[data-media-id='m2'] button[aria-pressed]") as HTMLButtonElement | null, "medio de pago");
      await act(() => { paid.click(); });
      assert.deepEqual(mod.getPiece().ppvVaultIds, []);
      assert.deepEqual(mod.getPiece().prices, {});
      assert.deepEqual(mod.toasts.filter((t) => /precio se ha quitado/.test(t.text)).map((t) => t.kind), ["message"]);
    } finally {
      root.unmount();
    }
  });
});

test("B6: «Añadir 2» con 11 medios ya elegidos añade 1 y avisa del tope de 12", async () => {
  await withHarness(async (mod, document) => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const eleven = Array.from({ length: 11 }, (_, i) => `x${i + 1}`);
    const root = mod.mount(container, { ...emptyPiece(), body: "Hola", vaultIds: eleven });
    try {
      const open = await until(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Abrir bóveda") as HTMLButtonElement | undefined, "Abrir bóveda");
      await act(() => { open.click(); });
      const cards = await until(() => {
        const found = [...document.querySelectorAll("[data-vault-card]")];
        return found.length >= 3 ? found : null;
      }, "tarjetas de la bóveda");
      await act(() => {
        (cards[0]!.closest("button[aria-pressed]") as HTMLButtonElement).click();
        (cards[1]!.closest("button[aria-pressed]") as HTMLButtonElement).click();
      });
      const add = await until(() => [...document.querySelectorAll("button")].find((b) => /^Añadir 2$/.test(b.textContent ?? "")) as HTMLButtonElement | undefined, "Añadir 2");
      await act(() => { add.click(); });
      assert.equal(mod.getPiece().vaultIds.length, 12);
      assert.deepEqual(mod.toasts.filter((t) => t.kind === "error").map((t) => t.text), ["Como mucho 12 medios. No se han añadido 1."]);
    } finally {
      root.unmount();
    }
  });
});

test("L3: guardar el precio vacío o en 0 no cierra el diálogo en silencio: avisa y el medio sigue gratis", async () => {
  await withHarness(async (mod, document, window) => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = mod.mount(container, { ...emptyPiece(), body: "Hola", vaultIds: ["m1"] });
    try {
      const free = await until(() => document.querySelector("[data-media-id='m1'] button[aria-pressed]") as HTMLButtonElement | null, "medio gratis");
      await act(() => { free.click(); });
      const dialog = await until(() => priceDialog(document), "diálogo de precio");
      const input = dialog.querySelector("input[aria-label='Precio']") as HTMLInputElement;
      const save = () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Guardar") as HTMLButtonElement;
      for (const value of ["", "0"]) {
        await typeInto(window, input, value);
        assert.equal(save().disabled, false, `«${value}» se puede pulsar`);
        await act(() => { save().click(); });
        assert.ok(priceDialog(document), `con «${value}» el diálogo sigue abierto`);
      }
      assert.deepEqual(mod.toasts.filter((t) => t.kind === "error").map((t) => t.text), [
        "Para dejar este medio de pago, pon un precio de 3 a 200 $. Sigue gratis.",
        "Para dejar este medio de pago, pon un precio de 3 a 200 $. Sigue gratis.",
      ]);
      assert.deepEqual(mod.getPiece().ppvVaultIds, []);
      assert.deepEqual(mod.getPiece().prices, {});
      // Con importe válido sí guarda y cierra.
      await typeInto(window, input, "10");
      await act(() => { save().click(); });
      assert.equal(priceDialog(document), null);
      assert.deepEqual(mod.getPiece().ppvVaultIds, ["m1"]);
      assert.deepEqual(mod.getPiece().prices, { whale: 1_000, top: 1_000 });
      // «Cambiar precio» y guardar vacío: tampoco se cierra en silencio, y el precio no cambia.
      const change = await until(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Cambiar precio") as HTMLButtonElement | undefined, "Cambiar precio");
      await act(() => { change.click(); });
      const again = await until(() => priceDialog(document), "diálogo de Cambiar precio");
      const input2 = again.querySelector("input[aria-label='Precio']") as HTMLInputElement;
      await typeInto(window, input2, "");
      await act(() => { ([...again.querySelectorAll("button")].find((b) => b.textContent === "Guardar") as HTMLButtonElement).click(); });
      assert.ok(priceDialog(document));
      assert.match(mod.toasts.at(-1)?.text ?? "", /^Pon un precio de 3 a 200 \$ o cancela/);
      assert.deepEqual(mod.getPiece().prices, { whale: 1_000, top: 1_000 });
    } finally {
      root.unmount();
    }
  });
});
