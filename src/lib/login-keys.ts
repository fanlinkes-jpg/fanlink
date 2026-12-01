/**
 * Teclado del login embebido. El carácter que produce el teclado de la
 * persona (Option+2 = @ en Mac español, AltGr en Windows, ñ, ç, €, tildes)
 * se manda como texto, sin código ni modificadores: el Chrome del servidor
 * tiene otra distribución y un código + Alt daría otro carácter. Solo las
 * teclas de edición y los atajos Ctrl/Cmd van como tecla.
 */
export type KeyLike = {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
};

export type KeyPayload = { type: "key"; key: string; code: string; down: boolean; modifiers?: number };

export const SPECIAL_KEYS = new Set([
  "Enter", "Backspace", "Tab", "Escape", "Delete",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
  "Home", "End", "PageUp", "PageDown",
]);

/** Atajos que tienen sentido en la página remota. Copiar y pegar usan el portapapeles de aquí. */
const SHORTCUT_LETTERS = new Set(["a", "z", "y"]);

/** Máscara CDP: Alt=1, Ctrl=2, Meta=4, Shift=8. Cmd del Mac pasa a Ctrl (el servidor es Linux). */
function cdpModifiers(event: KeyLike, forShortcut: boolean): number {
  let mask = 0;
  if (event.altKey && !forShortcut) mask |= 1;
  if (event.ctrlKey || (forShortcut && event.metaKey)) mask |= 2;
  if (event.shiftKey) mask |= 8;
  return mask;
}

/**
 * - "key": se manda como tecla (keyDown/keyUp) y se cancela el evento.
 * - "text": no se cancela; el carácter llega por el evento input.
 * - "browser": se deja al navegador (Cmd/Ctrl+V dispara paste).
 * - "ignore": tecla muerta o modificador suelto; se espera a la composición.
 */
export function classifyKey(event: KeyLike, down: boolean): { kind: "key"; payload: KeyPayload } | { kind: "text" | "browser" | "ignore" } {
  if (event.isComposing || event.key === "Dead" || event.key === "Process" || event.key === "Unidentified") return { kind: "ignore" };
  if (["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "OS"].includes(event.key)) return { kind: "ignore" };
  const command = event.metaKey || (event.ctrlKey && !event.altKey); // Ctrl+Alt = AltGr en Windows
  if (command && event.key.length === 1) {
    const letter = event.key.toLowerCase();
    if (letter === "v" || letter === "c" || letter === "x") return { kind: "browser" };
    if (SHORTCUT_LETTERS.has(letter)) {
      return { kind: "key", payload: { type: "key", key: letter, code: event.code, down, modifiers: cdpModifiers(event, true) } };
    }
    return { kind: "browser" };
  }
  if (SPECIAL_KEYS.has(event.key)) {
    const modifiers = cdpModifiers(event, command);
    return { kind: "key", payload: { type: "key", key: event.key, code: event.code, down, ...(modifiers ? { modifiers } : {}) } };
  }
  if (event.key.length >= 1 && [...event.key].length === 1) return { kind: "text" };
  return { kind: "ignore" };
}

/** Texto que manda un evento input/beforeinput del campo oculto. Durante la composición no se manda nada. */
export function textFromInput(event: { inputType: string; data: string | null; isComposing: boolean }): string | null {
  if (event.isComposing) return null;
  if (event.inputType !== "insertText" && event.inputType !== "insertReplacementText") return null;
  return event.data && event.data.length > 0 ? event.data : null;
}

/** Al terminar la composición (´ + a = á) se manda el carácter compuesto. */
export function textFromComposition(data: string | null | undefined): string | null {
  return data && data.length > 0 ? data : null;
}

/** ASCII imprimible (espacio a ~). El login lo manda como keyDown+keyUp con `text`. */
export function isPrintableAscii(char: string): boolean {
  return char.length === 1 && char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) <= 0x7e;
}

export const LOGIN_KEY_GAP_MIN_MS = 25;
export const LOGIN_KEY_GAP_MAX_MS = 80;

/** Pausa variable entre keyDown y keyUp (y entre caracteres) en el login embebido. */
export function loginKeyGapMs(random: () => number = Math.random): number {
  const span = LOGIN_KEY_GAP_MAX_MS - LOGIN_KEY_GAP_MIN_MS + 1;
  return LOGIN_KEY_GAP_MIN_MS + Math.floor(random() * span);
}
