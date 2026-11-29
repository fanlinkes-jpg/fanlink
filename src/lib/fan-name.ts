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
