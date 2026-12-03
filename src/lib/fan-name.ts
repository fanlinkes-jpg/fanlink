/**
 * Nombre con el que se escribe a un fan. `{nombre}` es la primera palabra del apodo
 * (o, si no hay apodo, del nombre de OnlyFans). El apodo vive solo en el CRM.
 */
export type FanNameSource = {
  nickname?: string | null;
  name?: string | null;
  handle?: string | null;
};

export function firstWord(value: string | null | undefined): string | null {
  const word = value?.trim().split(/\s+/)[0] ?? "";
  return word ? word : null;
}

/** Primera palabra del apodo; sin apodo, del nombre. Null si no hay ninguno: no se inventa «fan». */
export function nombreOf(fan: FanNameSource): string | null {
  return firstWord(fan.nickname) ?? firstWord(fan.name);
}

export type FilledText = { text: string; missing: Array<"nombre" | "usuario"> };

/** Rellena {nombre}, {nombrecompleto} y {usuario}. Lo que falta se queda como está y se avisa. */
export function fillFanTokens(text: string, fan: FanNameSource): FilledText {
  const missing: FilledText["missing"] = [];
  let out = text;
  const full = fan.nickname?.trim() || fan.name?.trim() || null;
  if (out.includes("{nombrecompleto}")) {
    if (full) out = out.replaceAll("{nombrecompleto}", full);
    else missing.push("nombre");
  }
  if (out.includes("{nombre}")) {
    const first = nombreOf(fan);
    if (first) out = out.replaceAll("{nombre}", first);
    else if (!missing.includes("nombre")) missing.push("nombre");
  }
  if (out.includes("{usuario}")) {
    const handle = fan.handle?.trim();
    if (handle) out = out.replaceAll("{usuario}", handle);
    else missing.push("usuario");
  }
  return { text: out, missing };
}

/** Apodo por defecto al sincronizar: el nombre de OnlyFans, tal cual. Vacío no es un apodo. */
export function defaultNickname(name: string | null | undefined): string | null {
  const text = name?.trim() ?? "";
  return text ? text : null;
}

/** Queda alguna etiqueta {nombre}, {nombrecompleto} o {usuario} sin rellenar. */
export function hasFanTokens(text: string): boolean {
  return /\{(nombre|nombrecompleto|usuario)\}/.test(text);
}

/** Nombre automático que pone OnlyFans a quien no ha elegido uno: «u» seguida de dígitos (p. ej. u123456789). */
export function isAutoOfName(value: string | null | undefined): boolean {
  const text = value?.trim() ?? "";
  return text === "" || /^u\d+$/i.test(text);
}

export const NAME_FALLBACK = "baby";

/**
 * Valor de `{name}` en masivos y automáticos. Orden del dueño:
 * 1. el apodo de la ficha del fan, si alguien lo puso (no es la copia del nombre de OnlyFans ni un nombre automático);
 * 2. el primer nombre real del fan, tal cual viene de OnlyFans (primera palabra del nombre visible);
 * 3. «baby» si no hay nombre o es el automático de OnlyFans (u + dígitos).
 * Nunca se queda el hueco. Sin probar contra OnlyFans.
 */
export function massNameOf(fan: Pick<FanNameSource, "nickname" | "name">): string {
  const nickname = fan.nickname?.trim() ?? "";
  const name = fan.name?.trim() ?? "";
  if (nickname && nickname !== name && !isAutoOfName(nickname)) return nickname;
  const first = firstWord(name);
  if (first && !isAutoOfName(first)) return first;
  return NAME_FALLBACK;
}

/** Rellena `{name}` (masivos y automáticos). Siempre hay valor: apodo, primer nombre o «baby». */
export function fillMassName(text: string, fan: Pick<FanNameSource, "nickname" | "name">): string {
  return text.includes("{name}") ? text.replaceAll("{name}", massNameOf(fan)) : text;
}
