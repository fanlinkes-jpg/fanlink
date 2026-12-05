import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CREATOR_RAIL_DESKTOP_MIN_PX,
  CREATOR_RAIL_KEY,
  defaultCreatorRailExpanded,
  readPanelExpanded,
  writePanelExpanded,
} from "./panel-expanded.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
    data,
  };
}

test("sin preferencia usa el valor por defecto", () => {
  assert.equal(readPanelExpanded(memoryStorage(), CREATOR_RAIL_KEY, false), false);
  assert.equal(readPanelExpanded(memoryStorage(), CREATOR_RAIL_KEY, true), true);
});

test("lee 1 como desplegada y 0 como plegada", () => {
  assert.equal(readPanelExpanded(memoryStorage({ [CREATOR_RAIL_KEY]: "1" }), CREATOR_RAIL_KEY, false), true);
  assert.equal(readPanelExpanded(memoryStorage({ [CREATOR_RAIL_KEY]: "0" }), CREATOR_RAIL_KEY, true), false);
});

test("cualquier otro valor no cuenta como desplegada", () => {
  assert.equal(readPanelExpanded(memoryStorage({ [CREATOR_RAIL_KEY]: "yes" }), CREATOR_RAIL_KEY, true), false);
});

test("si no hay storage o falla, devuelve el valor por defecto", () => {
  assert.equal(readPanelExpanded(null, CREATOR_RAIL_KEY, false), false);
  assert.equal(readPanelExpanded(undefined, CREATOR_RAIL_KEY, true), true);
  const storage = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  };
  assert.equal(readPanelExpanded(storage, CREATOR_RAIL_KEY, true), true);
  writePanelExpanded(storage, CREATOR_RAIL_KEY, true);
  writePanelExpanded(null, CREATOR_RAIL_KEY, true);
});

test("escribe solo 1 o 0 y se puede volver a leer", () => {
  const storage = memoryStorage();
  writePanelExpanded(storage, CREATOR_RAIL_KEY, true);
  assert.equal(storage.data[CREATOR_RAIL_KEY], "1");
  assert.equal(readPanelExpanded(storage, CREATOR_RAIL_KEY, false), true);
  writePanelExpanded(storage, CREATOR_RAIL_KEY, false);
  assert.equal(storage.data[CREATOR_RAIL_KEY], "0");
  assert.equal(readPanelExpanded(storage, CREATOR_RAIL_KEY, true), false);
});

test("por defecto: plegada en móvil, desplegada en escritorio", () => {
  assert.equal(defaultCreatorRailExpanded(390), false);
  assert.equal(defaultCreatorRailExpanded(CREATOR_RAIL_DESKTOP_MIN_PX - 1), false);
  assert.equal(defaultCreatorRailExpanded(CREATOR_RAIL_DESKTOP_MIN_PX), true);
  assert.equal(defaultCreatorRailExpanded(1440), true);
});

import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { useCreatorRailExpanded, useSidebarExpanded } from "./panel-expanded.ts";

function withDom(width: number, stored: Record<string, string> = {}) {
  const dom = new Window({ url: "https://fanlink.test/mensajes" });
  Object.defineProperty(dom, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: width });
  for (const [key, value] of Object.entries(stored)) {
    dom.window.localStorage.setItem(key, value);
  }
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.document,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return dom;
}

async function firstRenders(hook: () => [boolean, () => void]): Promise<{ renders: boolean[]; storage: string | null; toggle: () => void }> {
  const renders: boolean[] = [];
  let toggle: () => void = () => {};
  function Probe() {
    const [expanded, onToggle] = hook();
    renders.push(expanded);
    toggle = onToggle;
    return createElement("div", { "data-expanded": expanded ? "1" : "0" });
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(Probe));
  });
  const storage = window.localStorage.getItem(CREATOR_RAIL_KEY);
  await act(async () => {
    root.unmount();
  });
  host.remove();
  return { renders, storage, toggle };
}

test("el primer pintado en escritorio ya sale desplegado si no hay preferencia, sin un segundo render", async () => {
  withDom(1280);
  const { renders, storage } = await firstRenders(useCreatorRailExpanded);
  assert.deepEqual(renders, [true]);
  assert.equal(storage, null);
});

test("el primer pintado respeta la preferencia guardada", async () => {
  withDom(1280, { [CREATOR_RAIL_KEY]: "0" });
  assert.deepEqual((await firstRenders(useCreatorRailExpanded)).renders, [false]);
  withDom(390, { [CREATOR_RAIL_KEY]: "1" });
  assert.deepEqual((await firstRenders(useCreatorRailExpanded)).renders, [true]);
});

test("en móvil, sin preferencia, el primer pintado ya sale plegado", async () => {
  withDom(390);
  assert.deepEqual((await firstRenders(useCreatorRailExpanded)).renders, [false]);
});

test("al plegar o desplegar se guarda solo 1 o 0", async () => {
  withDom(1280);
  const renders: boolean[] = [];
  let toggle: () => void = () => {};
  function Probe() {
    const [expanded, onToggle] = useCreatorRailExpanded();
    renders.push(expanded);
    toggle = onToggle;
    return createElement("div");
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(Probe));
  });
  await act(async () => {
    toggle();
  });
  assert.deepEqual(renders, [true, false]);
  assert.equal(window.localStorage.getItem(CREATOR_RAIL_KEY), "0");
  await act(async () => {
    toggle();
  });
  assert.equal(window.localStorage.getItem(CREATOR_RAIL_KEY), "1");
  await act(async () => {
    root.unmount();
  });
});

test("el menú principal también lee la preferencia en el primer pintado", async () => {
  withDom(1280, { "fanlink.sidebar-expanded": "1" });
  const { renders } = await firstRenders(useSidebarExpanded);
  assert.deepEqual(renders, [true]);
  withDom(1280);
  assert.deepEqual((await firstRenders(useSidebarExpanded)).renders, [false]);
});
