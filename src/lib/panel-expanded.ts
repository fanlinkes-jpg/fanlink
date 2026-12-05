import { useState } from "react";

/** Preferencias de paneles plegables. Solo "1"/"0" en localStorage, nunca datos sensibles. */

export const SIDEBAR_KEY = "fanlink.sidebar-expanded";
export const CREATOR_RAIL_KEY = "fanlink.creator-rail-expanded";

/** Mismo corte que `md` de Tailwind: en móvil la columna arranca plegada. */
export const CREATOR_RAIL_DESKTOP_MIN_PX = 768;

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "setItem">;

export function readPanelExpanded(
  storage: ReadableStorage | null | undefined,
  key: string,
  fallback: boolean,
): boolean {
  try {
    const raw = storage?.getItem(key) ?? null;
    return raw === null ? fallback : raw === "1";
  } catch {
    return fallback;
  }
}

export function writePanelExpanded(
  storage: WritableStorage | null | undefined,
  key: string,
  expanded: boolean,
): void {
  try {
    storage?.setItem(key, expanded ? "1" : "0");
  } catch {
    /* ignore */
  }
}

/** Sin preferencia guardada: plegada por debajo de 768 px, desplegada a partir de tablet/escritorio. */
export function defaultCreatorRailExpanded(widthPx: number): boolean {
  return widthPx >= CREATOR_RAIL_DESKTOP_MIN_PX;
}

function clientStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readSidebarExpanded(): boolean {
  return readPanelExpanded(clientStorage(), SIDEBAR_KEY, false);
}

export function readCreatorRailExpanded(): boolean {
  const width = typeof window === "undefined" ? 0 : window.innerWidth;
  return readPanelExpanded(clientStorage(), CREATOR_RAIL_KEY, defaultCreatorRailExpanded(width));
}

export function usePanelExpanded(key: string, fallback: () => boolean): [boolean, () => void] {
  const [expanded, setExpanded] = useState(() =>
    readPanelExpanded(typeof window === "undefined" ? null : window.localStorage, key, fallback()),
  );
  const toggle = () => {
    setExpanded((current) => {
      const next = !current;
      writePanelExpanded(typeof window === "undefined" ? null : window.localStorage, key, next);
      return next;
    });
  };
  return [expanded, toggle];
}

export function useSidebarExpanded(): [boolean, () => void] {
  return usePanelExpanded(SIDEBAR_KEY, () => false);
}

/** Sin preferencia guardada: plegada en móvil, desplegada en escritorio. El primer pintado ya usa ese valor. */
export function useCreatorRailExpanded(): [boolean, () => void] {
  return usePanelExpanded(CREATOR_RAIL_KEY, () =>
    defaultCreatorRailExpanded(typeof window === "undefined" ? 0 : window.innerWidth),
  );
}
