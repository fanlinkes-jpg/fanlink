import type { DeskCommand } from "./desk.ts";

/**
 * Teclado del login embebido. Los caracteres ASCII imprimibles van como una
 * pulsación real en la distribución US de Playwright (key, code, keyCode):
 * keyDown con `text`, keyUp, y para los que llevan Mayús un Shift real
 * (modifiers=8) alrededor. Con otro keyCode (p. ej. el del carácter en
 * mayúsculas) el punto (46) actúa como Supr y se pierden # $ % & ' (.
 * Lo que no es ASCII sigue en Input.insertText.
 */
export type AsciiKey = { key: string; code: string; keyCode: number; shift: boolean };

export const SHIFT_MODIFIER = 8;

const SHIFTED_DIGITS = ")!@#$%^&*(";

/** [sin Mayús, con Mayús, code, keyCode] de la distribución US. */
const PUNCTUATION: ReadonlyArray<readonly [string, string, string, number]> = [
  [";", ":", "Semicolon", 186],
  ["=", "+", "Equal", 187],
  [",", "<", "Comma", 188],
  ["-", "_", "Minus", 189],
  [".", ">", "Period", 190],
  ["/", "?", "Slash", 191],
  ["`", "~", "Backquote", 192],
  ["[", "{", "BracketLeft", 219],
  ["\\", "|", "Backslash", 220],
  ["]", "}", "BracketRight", 221],
  ["'", '"', "Quote", 222],
];

export function isPrintableAscii(char: string): boolean {
  return char.length === 1 && char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) <= 0x7e;
}

export function asciiKeyFor(char: string): AsciiKey | null {
  if (!isPrintableAscii(char)) return null;
  if (char === " ") return { key: " ", code: "Space", keyCode: 32, shift: false };
  if (/^[a-z]$/.test(char)) return { key: char, code: `Key${char.toUpperCase()}`, keyCode: char.toUpperCase().charCodeAt(0), shift: false };
  if (/^[A-Z]$/.test(char)) return { key: char, code: `Key${char}`, keyCode: char.charCodeAt(0), shift: true };
  if (/^[0-9]$/.test(char)) return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0), shift: false };
  const shiftedDigit = SHIFTED_DIGITS.indexOf(char);
  if (shiftedDigit >= 0) return { key: char, code: `Digit${shiftedDigit}`, keyCode: 48 + shiftedDigit, shift: true };
  for (const [plain, shifted, code, keyCode] of PUNCTUATION) {
    if (char === plain) return { key: char, code, keyCode, shift: false };
    if (char === shifted) return { key: char, code, keyCode, shift: true };
  }
  return null;
}

const LOGIN_KEY_GAP_MIN_MS = 25;
const LOGIN_KEY_GAP_MAX_MS = 80;

/** Pausa variable entre eventos de teclado del login. */
export function loginKeyGapMs(random: () => number = Math.random): number {
  const span = LOGIN_KEY_GAP_MAX_MS - LOGIN_KEY_GAP_MIN_MS + 1;
  return LOGIN_KEY_GAP_MIN_MS + Math.floor(random() * span);
}

export type LoginInputCommand = DeskCommand & { delayBeforeMs?: number };

export function shiftKeyEvent(down: boolean): LoginInputCommand {
  return {
    method: "Input.dispatchKeyEvent",
    params: {
      type: down ? "rawKeyDown" : "keyUp",
      key: "Shift",
      code: "ShiftLeft",
      windowsVirtualKeyCode: 16,
      nativeVirtualKeyCode: 16,
      location: 1,
      ...(down ? { modifiers: SHIFT_MODIFIER } : {}),
    },
  };
}

export function asciiKeyEvent(spec: AsciiKey, down: boolean): LoginInputCommand {
  return {
    method: "Input.dispatchKeyEvent",
    params: {
      type: down ? "keyDown" : "keyUp",
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.keyCode,
      nativeVirtualKeyCode: spec.keyCode,
      ...(spec.shift ? { modifiers: SHIFT_MODIFIER } : {}),
      ...(down ? { text: spec.key, unmodifiedText: spec.key } : {}),
    },
  };
}

export function enterKeyEvent(down: boolean, modifiers?: number): LoginInputCommand {
  return {
    method: "Input.dispatchKeyEvent",
    params: {
      type: down ? "keyDown" : "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      ...(down ? { text: "\r", unmodifiedText: "\r" } : {}),
      ...(modifiers ? { modifiers } : {}),
    },
  };
}

/** Un carácter ASCII como pulsación completa: [Shift↓] tecla↓ tecla↑ [Shift↑], con pausas variables. */
export function asciiCharCommands(spec: AsciiKey, random: () => number, first: boolean): LoginInputCommand[] {
  const gap = () => loginKeyGapMs(random);
  const out: LoginInputCommand[] = [];
  if (spec.shift) out.push({ ...shiftKeyEvent(true), ...(first ? {} : { delayBeforeMs: gap() }) });
  out.push({ ...asciiKeyEvent(spec, true), ...(first && !spec.shift ? {} : { delayBeforeMs: gap() }) });
  out.push({ ...asciiKeyEvent(spec, false), delayBeforeMs: gap() });
  if (spec.shift) out.push({ ...shiftKeyEvent(false), delayBeforeMs: gap() });
  return out;
}

/** Texto del login: ASCII como teclas, el resto con insertText. */
export function textCommands(text: string, random: () => number = Math.random): LoginInputCommand[] {
  const out: LoginInputCommand[] = [];
  for (const char of [...text.slice(0, 4000)]) {
    const spec = asciiKeyFor(char);
    if (spec) {
      out.push(...asciiCharCommands(spec, random, out.length === 0));
    } else {
      out.push({ method: "Input.insertText", params: { text: char }, ...(out.length === 0 ? {} : { delayBeforeMs: loginKeyGapMs(random) }) });
    }
  }
  return out;
}

/** Ejecuta los comandos en orden con sus pausas. Es la misma ruta que usa serveLoginView. */
export async function runLoginCommands(
  send: (method: string, params: object) => Promise<unknown>,
  commands: readonly LoginInputCommand[],
  wait: (ms: number) => Promise<void>,
  isClosed: () => boolean = () => false,
): Promise<void> {
  for (const command of commands) {
    if (isClosed()) return;
    if (command.delayBeforeMs) await wait(command.delayBeforeMs);
    await send(command.method, command.params).catch(() => undefined);
  }
}
