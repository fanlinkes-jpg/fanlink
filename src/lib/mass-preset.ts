import { isListGroup, isSmartGroupId, type MassGroupId } from "./smart-lists.ts";

const KEY = "fanlink:mass-preset";

export type MassPreset = { creatorId: string; groups: MassGroupId[]; recoverDays?: number };

/** Una lista inteligente deja aquí su audiencia para que Mensajes masivos la recoja al abrirse. */
export function rememberMassPreset(preset: MassPreset): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.setItem(KEY, JSON.stringify(preset));
}

export function takeMassPreset(): MassPreset | null {
  if (typeof sessionStorage === "undefined") return null;
  const raw = sessionStorage.getItem(KEY);
  if (!raw) return null;
  sessionStorage.removeItem(KEY);
  try {
    const parsed = JSON.parse(raw) as Partial<MassPreset>;
    if (typeof parsed.creatorId !== "string" || !Array.isArray(parsed.groups)) return null;
    const groups = parsed.groups.filter((id): id is MassGroupId => isSmartGroupId(id) || isListGroup(id));
    if (!groups.length) return null;
    const days = Number(parsed.recoverDays);
    return { creatorId: parsed.creatorId, groups, recoverDays: Number.isFinite(days) && days >= 1 ? Math.floor(days) : undefined };
  } catch {
    return null;
  }
}
