/**
 * Release forms (etiquetas de personas) de un medio de la bóveda de OnlyFans.
 *
 * Del bundle del cliente web (static/prod/f/202611271546-053fafb120):
 * - Al adjuntar medios de la bóveda al chat, `addVaultFiles` junta los `releaseForms` de cada medio
 *   (`getReleaseFormsFromVaultImages`: concatena y deja uno por `id`).
 * - `rfTag`/`rfGuest`/`rfPartner` salen de ahí por `type`: `user` → rfTag, `guest` → rfGuest,
 *   `link` y `document` → rfPartner (módulo 14562 de app.js).
 * - Al pulsar «añadir a mensaje» en la bóveda, el cliente llama a `fetchReleaseFormsByVaultMedia` (módulo 796713):
 *   GET /api2/v2/vault/media/release-forms?media_ids=id1,id2 (UNA lectura para todos los medios elegidos,
 *   `media_ids` separado por comas) y pasa la respuesta tal cual a `setReleaseFormsStore`. Si esa lectura falla,
 *   el cliente cae a los `releaseForms` que traiga cada medio de la lista (`getReleaseFormsFromVaultImages`).
 * - Los medios que no llevan a nadie etiquetado no aportan formularios: `rfTag`, `rfGuest` y `rfPartner` van vacíos.
 * Sin probar contra OnlyFans: la forma exacta de la respuesta (el cliente la usa como lista con `id` y `type`).
 * Lo que no sea una lista reconocible NO se manda en silencio: el envío se para y el log dice las claves.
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

/** Tope del GET de las etiquetas. Es una lectura: no entra en la cuenta de los POST de envío. */
export const RELEASE_FORMS_GET_TIMEOUT_MS = 30_000;

/** Tope de ids por lectura. El cliente web manda todos los elegidos juntos; aquí se parte por prudencia. */
export const RELEASE_FORMS_BATCH = 50;

/** GET de los release forms de varios medios (una lectura). `null` si algún id no es numérico o no hay ids. */
export function releaseFormsBatchPath(mediaIds: readonly string[]): string | null {
  if (mediaIds.length === 0 || mediaIds.some((id) => !/^\d{1,18}$/.test(id))) return null;
  return `/api2/v2/vault/media/release-forms?media_ids=${mediaIds.join(",")}`;
}

/** Se mantiene para lecturas sueltas del contrato del cliente (GET por medio). El envío usa el lote. */
export function releaseFormsPath(mediaId: string): string | null {
  return /^\d{1,18}$/.test(mediaId) ? `/api2/v2/vault/media/${mediaId}/release-forms` : null;
}

export type ReleaseFormsLoad = { ok: true; forms: ReleaseFormRef[] } | { ok: false; reason: string; detail?: string };

function flattenForms(rows: readonly unknown[]): unknown[] {
  return rows.flatMap((row) => {
    if (row && typeof row === "object" && !Array.isArray(row)) {
      const nested = (row as Record<string, unknown>).releaseForms;
      if (Array.isArray(nested) && !("type" in (row as Record<string, unknown>))) return nested;
    }
    return [row];
  });
}

/**
 * Lee la respuesta del lote. Lista → sus formularios (los que traen `id` y `type` conocidos).
 * `null`, lista vacía u objeto vacío → sin etiquetas. Cualquier otra forma (lista con filas que no se
 * entienden, objeto con claves) → no se sabe: devuelve el motivo para no enviar sin etiquetas por error.
 * Solo claves en el detalle, nunca valores.
 */
export function parseReleaseFormsResponse(json: unknown): { ok: true; forms: ReleaseFormRef[] } | { ok: false; detail: string } {
  if (json == null) return { ok: true, forms: [] };
  if (Array.isArray(json)) {
    const rows = flattenForms(json);
    const forms = releaseFormRefs(rows);
    if (rows.length > 0 && forms.length === 0) {
      const keys = new Set<string>();
      for (const row of rows.slice(0, 3)) {
        if (row && typeof row === "object" && !Array.isArray(row)) for (const key of Object.keys(row)) keys.add(key);
      }
      return { ok: false, detail: `lista sin id/type reconocibles, claves=${[...keys].slice(0, 12).join(",") || "ninguna"}` };
    }
    return { ok: true, forms };
  }
  if (typeof json === "object") {
    const keys = Object.keys(json as Record<string, unknown>);
    if (keys.length === 0) return { ok: true, forms: [] };
    return { ok: false, detail: `objeto, claves=${keys.slice(0, 12).join(",")}` };
  }
  return { ok: false, detail: `tipo ${typeof json}` };
}

/**
 * Una lectura por lote de medios (sin repetir ids), como el cliente web. Si falla (no 200, 429, corte,
 * forma que no se entiende), el envío no sale: mandar sin las etiquetas del medio sería peor que esperar.
 */
export async function loadMediaReleaseForms(
  mediaIds: readonly string[],
  get: (path: string) => Promise<{ status: number; json: unknown; retryAfterMs: number }>,
): Promise<ReleaseFormsLoad> {
  const ids = [...new Set(mediaIds)];
  if (ids.length === 0) return { ok: true, forms: [] };
  const lists: ReleaseFormRef[][] = [];
  for (let at = 0; at < ids.length; at += RELEASE_FORMS_BATCH) {
    const path = releaseFormsBatchPath(ids.slice(at, at + RELEASE_FORMS_BATCH));
    if (!path) return { ok: false, reason: RELEASE_FORMS_UNREADABLE, detail: "id de medio no numérico" };
    let response: Awaited<ReturnType<typeof get>>;
    try {
      response = await get(path);
    } catch {
      return { ok: false, reason: RELEASE_FORMS_UNREADABLE, detail: "corte de red" };
    }
    if (response.status !== 200 || response.retryAfterMs > 0) {
      return { ok: false, reason: RELEASE_FORMS_UNREADABLE, detail: `estado ${response.status}` };
    }
    const parsed = parseReleaseFormsResponse(response.json);
    if (!parsed.ok) return { ok: false, reason: RELEASE_FORMS_UNREADABLE, detail: parsed.detail };
    lists.push(parsed.forms);
  }
  return { ok: true, forms: mergeReleaseFormRefs(lists) };
}
