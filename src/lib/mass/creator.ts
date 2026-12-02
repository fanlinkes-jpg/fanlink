/**
 * Creadora de un masivo. Al abrir el editor se fija (columna izquierda, o la del duplicado/atajo).
 * Cambiar la columna izquierda después no cambia el destino ni hace que el servidor descarte las listas propias.
 * Con «Todas» seleccionado (sharedId vacío o "all") se usa la primera creadora y el editor la enseña con su nombre.
 */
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
 * Creadora que queda fijada al abrir. Si ya hay una fijada, un cambio de la columna izquierda no la sustituye.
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
