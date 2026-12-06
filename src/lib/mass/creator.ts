/**
 * Creadora de un masivo. Al abrir el editor se toma la de la columna izquierda
 * (o la del duplicado/atajo). El chip de la cabecera y el carril van a la vez:
 * si el borrador ya tiene audiencia, medios o precios, se confirma y se resetean.
 * Un borrador ya guardado no se reasigna. Con «Todas» (sharedId vacío o "all")
 * se usa la primera creadora.
 */
import type { MassWizard } from "./wizard.ts";

export function resolveMassCreator(input: {
  sharedId: string | null | undefined;
  creators: ReadonlyArray<{ id: string }>;
  forcedId?: string | null;
}): string {
  const known = (id: string | null | undefined): id is string => !!id && id !== "all" && input.creators.some((creator) => creator.id === id);
  if (known(input.forcedId)) return input.forcedId;
  if (known(input.sharedId)) return input.sharedId;
  return input.creators.find((creator) => creator.id !== "all")?.id ?? "";
}

/**
 * Creadora inicial al abrir el editor. alreadyLocked conserva la del duplicado o atajo
 * hasta que el chip o el carril piden un cambio (con confirmación si el borrador está sucio).
 */
export function lockedMassCreator(input: {
  sharedId: string | null | undefined;
  creators: ReadonlyArray<{ id: string }>;
  forcedId?: string | null;
  alreadyLocked?: string | null;
}): string {
  if (input.alreadyLocked) return resolveMassCreator({ ...input, forcedId: input.alreadyLocked });
  return resolveMassCreator(input);
}

/** El aviso «(la de la columna izquierda)» solo si el editor aún no ha fijado una creadora. */
export function massCreatorRailHint(forcedId: string | null | undefined): string | null {
  return forcedId ? null : "(la de la columna izquierda)";
}

/** Clave de react-query para las listas y «Todos los fans» de una creadora. */
export function massFanListsQueryKey(creatorId: string): readonly ["mass-fan-lists", string] {
  return ["mass-fan-lists", creatorId];
}

export const CHANGE_CREATOR_CONFIRM =
  "Se quitan las listas, «Todos los fans», los medios de la bóveda y los precios, porque son de otra cuenta. Si había un borrador guardado, no se reasigna: se empieza uno nuevo para esta creadora.";

/** Hay audiencia o medios de esta cuenta: al cambiar de creadora hay que avisar y resetear. */
export function massAudienceOrVaultDirty(wizard: Pick<MassWizard, "audience" | "messages">): boolean {
  if (wizard.audience.all) return true;
  if (wizard.audience.include.length > 0 || wizard.audience.exclude.length > 0) return true;
  return wizard.messages.some((piece) => piece.vaultIds.length > 0 || piece.ppvVaultIds.length > 0 || Object.keys(piece.prices).length > 0);
}

/** Quita listas, «Todos los fans», medios de la bóveda y precios al pasar a otra creadora. */
export function resetMassForCreatorChange(wizard: MassWizard): MassWizard {
  return {
    ...wizard,
    audience: { ...wizard.audience, all: false, include: [], exclude: [] },
    messages: wizard.messages.map((piece) => ({ ...piece, vaultIds: [], ppvVaultIds: [], prices: {} })),
  };
}
