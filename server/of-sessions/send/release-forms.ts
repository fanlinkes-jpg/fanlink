/**
 * Release forms (etiquetas de personas) de un medio de la bóveda de OnlyFans.
 *
 * Del bundle del cliente web (static/prod/f/202611271546-053fafb120):
 * - Al adjuntar medios de la bóveda al chat, `addVaultFiles` junta los `releaseForms` de cada medio
 *   (`getReleaseFormsFromVaultImages`: concatena y deja uno por `id`).
 * - `rfTag`/`rfGuest`/`rfPartner` salen de ahí por `type`: `user` → rfTag, `guest` → rfGuest,
 *   `link` y `document` → rfPartner (módulo 14562 de app.js).
 * - Los `releaseForms` de un medio de la bóveda se leen con GET /api2/v2/vault/media/{id}/release-forms
 *   (la lista de la bóveda los trae vacíos).
 * Sin probar contra OnlyFans: la forma de la respuesta es la que lee el cliente web (lista con `id` y `type`).
 */

export type ReleaseFormType = "user" | "guest" | "link" | "document";
export type ReleaseFormRef = { id: number; type: ReleaseFormType };

export const RELEASE_FORMS_UNREADABLE =
  "No se pudieron leer las etiquetas del contenido en OnlyFans. Inténtalo de nuevo en un momento.";

const TYPES: ReadonlySet<string> = new Set(["user", "guest", "link", "document"]);

function numericId(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d{1,15}$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** Filas con `id` y `type` conocidos, sin repetir id. Cualquier otra cosa (no es lista, tipo raro) se ignora. */
export function releaseFormRefs(raw: unknown): ReleaseFormRef[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: ReleaseFormRef[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const record = row as Record<string, unknown>;
    const id = numericId(record.id);
    const type = typeof record.type === "string" ? record.type : "";
    if (id == null || !TYPES.has(type) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, type: type as ReleaseFormType });
  }
  return out;
}

export function mergeReleaseFormRefs(lists: readonly (readonly ReleaseFormRef[])[]): ReleaseFormRef[] {
  const seen = new Set<number>();
  const out: ReleaseFormRef[] = [];
  for (const list of lists) {
    for (const ref of list) {
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      out.push(ref);
    }
  }
  return out;
}

/** Igual que el cliente web: usuario → rfTag, invitado → rfGuest, enlace y documento → rfPartner. */
export function releaseFormFields(refs: readonly ReleaseFormRef[]): { rfTag: number[]; rfGuest: number[]; rfPartner: number[] } {
  const ids = (type: ReleaseFormType) => refs.filter((ref) => ref.type === type).map((ref) => ref.id);
  return { rfTag: ids("user"), rfGuest: ids("guest"), rfPartner: [...ids("link"), ...ids("document")] };
}

export function releaseFormsPath(mediaId: string): string | null {
  return /^\d{1,18}$/.test(mediaId) ? `/api2/v2/vault/media/${mediaId}/release-forms` : null;
}

export type ReleaseFormsLoad = { ok: true; forms: ReleaseFormRef[] } | { ok: false; reason: string };

/**
 * Una lectura por medio (sin repetir ids), una detrás de otra. Si una falla (no 200, 429, corte),
 * no se sigue y el envío no sale: mandar sin las etiquetas del medio sería peor que esperar.
 * Un 200 que no es lista cuenta como «sin etiquetas», como hace el cliente web.
 */
export async function loadMediaReleaseForms(
  mediaIds: readonly string[],
  get: (path: string) => Promise<{ status: number; json: unknown; retryAfterMs: number }>,
): Promise<ReleaseFormsLoad> {
  const lists: ReleaseFormRef[][] = [];
  for (const id of [...new Set(mediaIds)]) {
    const path = releaseFormsPath(id);
    if (!path) return { ok: false, reason: RELEASE_FORMS_UNREADABLE };
    let response: Awaited<ReturnType<typeof get>>;
    try {
      response = await get(path);
    } catch {
      return { ok: false, reason: RELEASE_FORMS_UNREADABLE };
    }
    if (response.status !== 200 || response.retryAfterMs > 0) return { ok: false, reason: RELEASE_FORMS_UNREADABLE };
    lists.push(releaseFormRefs(response.json));
  }
  return { ok: true, forms: mergeReleaseFormRefs(lists) };
}
