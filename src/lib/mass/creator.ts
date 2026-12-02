/**
 * Creadora de un masivo. No se elige en el editor: es la que está seleccionada en la columna izquierda CREADORAS.
 * Solo un masivo que se duplica, o un atajo con creadora propia (forcedId), conserva la suya.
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
