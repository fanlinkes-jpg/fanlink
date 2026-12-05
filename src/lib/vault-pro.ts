/**
 * Vault Pro: reglas compartidas entre el navegador y el servidor.
 * Sin red y sin secretos. Lo que OnlyFans no da sale como «Sin datos».
 */

export const GB = 1024 * 1024 * 1024;
export const MB = 1024 * 1024;

/** Límites que enseña OnlyFans al subir: vídeo y audio hasta 14 GB, imagen hasta 100 MB, de 16 a 10.000 px. */
export const UPLOAD_LIMITS = {
  videoBytes: 14 * GB,
  audioBytes: 14 * GB,
  imageBytes: 100 * MB,
  minPx: 16,
  maxPx: 10_000,
  maxFiles: 40,
} as const;

/** Precio mínimo de un mensaje de pago en OnlyFans y el tope del compositor. */
export const PPV_MIN_CENTS = 300;
export const PPV_MAX_CENTS = 20_000;

export type UploadKind = "foto" | "video" | "audio" | "gif";

const VIDEO_EXT = ["mp4", "mov", "m4v", "webm", "avi", "mkv", "wmv", "3gp", "mpeg", "mpg"];
const AUDIO_EXT = ["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"];
const IMAGE_EXT = ["jpg", "jpeg", "png", "webp", "heic", "heif", "bmp", "tif", "tiff"];

export function extensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]{1,6})$/.exec(name.trim());
  return match ? (match[1] ?? "").toLowerCase() : "";
}

/** Tipo del archivo por el MIME y, si no viene, por la extensión. */
export function uploadKindOf(name: string, mime: string | null | undefined): UploadKind | null {
  const type = (mime ?? "").toLowerCase();
  const ext = extensionOf(name);
  if (type === "image/gif" || ext === "gif") return "gif";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("image/")) return "foto";
  if (VIDEO_EXT.includes(ext)) return "video";
  if (AUDIO_EXT.includes(ext)) return "audio";
  if (IMAGE_EXT.includes(ext)) return "foto";
  return null;
}

export function sizeLimitOf(kind: UploadKind): number {
  if (kind === "video") return UPLOAD_LIMITS.videoBytes;
  if (kind === "audio") return UPLOAD_LIMITS.audioBytes;
  return UPLOAD_LIMITS.imageBytes;
}

export type UploadCheck = { ok: true; kind: UploadKind } | { ok: false; reason: string };

/**
 * Valida un archivo antes de subirlo. `width`/`height` son opcionales:
 * el navegador los mide y el servidor solo comprueba tipo y tamaño.
 */
export function checkUpload(input: { name: string; type?: string | null; size: number; width?: number | null; height?: number | null }): UploadCheck {
  const kind = uploadKindOf(input.name, input.type);
  if (!kind) return { ok: false, reason: "Tipo no admitido: solo foto, vídeo, GIF o audio" };
  if (!Number.isFinite(input.size) || input.size <= 0) return { ok: false, reason: "El archivo está vacío" };
  const limit = sizeLimitOf(kind);
  if (input.size > limit) {
    return { ok: false, reason: kind === "video" || kind === "audio" ? "Supera 14 GB" : "Supera 100 MB" };
  }
  if (kind !== "audio") {
    const { width, height } = input;
    if (width != null && height != null) {
      if (Math.min(width, height) < UPLOAD_LIMITS.minPx) return { ok: false, reason: "Menos de 16 px" };
      if (Math.max(width, height) > UPLOAD_LIMITS.maxPx) return { ok: false, reason: "Más de 10.000 px" };
    }
  }
  return { ok: true, kind };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "Sin datos";
  if (bytes >= GB) return `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1).replace(".", ",")} GB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(bytes >= 10 * MB ? 0 : 1).replace(".", ",")} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** «Gratis» (vacío o 0) o un precio entre 3 $ y 200 $. Devuelve céntimos. */
export function parsePriceInput(raw: string): { ok: true; cents: number | null } | { ok: false; reason: string } {
  const text = raw.trim().replace(/\$/g, "").replace(",", ".");
  if (!text) return { ok: true, cents: null };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return { ok: false, reason: "Precio no válido" };
  const cents = Math.round(value * 100);
  if (cents === 0) return { ok: true, cents: null };
  if (cents < PPV_MIN_CENTS) return { ok: false, reason: "Mínimo 3 $ o gratis" };
  if (cents > PPV_MAX_CENTS) return { ok: false, reason: "Máximo 200 $" };
  return { ok: true, cents };
}

export function moneyLabel(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return "Sin datos";
  const value = cents / 100;
  return `${value.toLocaleString("es-ES", { minimumFractionDigits: value % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })} $`;
}

export function pctLabel(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return "Sin datos";
  return `${Math.round(pct)} %`;
}

export function countLabel(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "Sin datos";
  return value.toLocaleString("es-ES");
}

export function durationLabel(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Estadística de un medio o de una categoría. `null` es «Sin datos», no cero. */
export type VaultStat = {
  sent: number | null;
  /** Envíos de pago (precio > 0). Base del % de desbloqueo. */
  ppvSent: number | null;
  bought: number | null;
  /** Solo la dueña lo ve. Al chatter le llega `null`. */
  earnedCents: number | null;
};

export function unlockPct(stat: Pick<VaultStat, "ppvSent" | "bought"> | null | undefined): number | null {
  if (!stat || stat.ppvSent == null || stat.bought == null || stat.ppvSent <= 0) return null;
  return Math.min(100, (stat.bought / stat.ppvSent) * 100);
}

/** Sistema de OnlyFans → nombre en español. Las listas propias se quedan como están. */
const SYSTEM_LISTS: Record<string, string> = {
  messages: "Mensajes",
  mensajes: "Mensajes",
  posts: "Publicaciones",
  publicaciones: "Publicaciones",
  stories: "Historias",
  historias: "Historias",
  streams: "Directos",
  directos: "Directos",
  uploads: "Subidas",
  subidas: "Subidas",
  "uploaded media": "Subidas",
};

export function systemListName(name: string): string | null {
  return SYSTEM_LISTS[name.trim().toLowerCase()] ?? null;
}

/** Orden fijo: Subidas, Historias, Mensajes, Publicaciones, Directos. */
export function systemListRank(name: string): number {
  const label = systemListName(name);
  const order = ["Subidas", "Historias", "Mensajes", "Publicaciones", "Directos"];
  const index = label ? order.indexOf(label) : -1;
  return index < 0 ? 99 : index;
}

/** Nombre de categoría nueva: 1–64 caracteres, sin repetir (sin distinguir mayúsculas). */
export function checkCategoryName(raw: string, existing: readonly string[]): { ok: true; name: string } | { ok: false; reason: string } {
  const name = raw.replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, reason: "Escribe un nombre" };
  if (name.length > 64) return { ok: false, reason: "Máximo 64 caracteres" };
  if (systemListName(name)) return { ok: false, reason: "Ese nombre es de OnlyFans" };
  const lower = name.toLowerCase();
  if (existing.some((item) => item.trim().toLowerCase() === lower)) return { ok: false, reason: "Ya existe" };
  return { ok: true, name };
}

/** Alterna un id en la selección y conserva el orden en que se marcó. */
export function toggleSelection(current: readonly string[], id: string): string[] {
  return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
}

/** Ids de OnlyFans: solo dígitos. Lo demás no sale hacia api2. */
export function ofMediaIds(ids: readonly string[]): number[] {
  return [...new Set(ids.map((id) => id.trim()).filter((id) => /^\d{1,18}$/.test(id)))].map(Number);
}

export type ComposedMessage = {
  id: string;
  text: string;
  priceRaw: string;
  tagHandle: string;
  fileIds: string[];
};

/** Cada mensaje del paso 3 necesita texto, al menos un archivo y un precio válido. */
export function checkMessage(message: ComposedMessage): { ok: true; priceCents: number | null } | { ok: false; reason: string } {
  if (!message.text.trim()) return { ok: false, reason: "Escribe el texto del mensaje" };
  if (message.fileIds.length === 0) return { ok: false, reason: "Añade al menos un archivo" };
  const price = parsePriceInput(message.priceRaw);
  if (!price.ok) return price;
  const tag = message.tagHandle.trim().replace(/^@/, "");
  if (tag && !/^[A-Za-z0-9._]{2,40}$/.test(tag)) return { ok: false, reason: "Etiqueta no válida" };
  return { ok: true, priceCents: price.cents };
}

/** Archivos que no están en ningún mensaje. Todos tienen que salir. */
export function unassignedFiles(fileIds: readonly string[], messages: readonly ComposedMessage[]): string[] {
  const used = new Set(messages.flatMap((message) => message.fileIds));
  return fileIds.filter((id) => !used.has(id));
}

export type ProList = {
  id: string;
  name: string;
  photos: number | null;
  videos: number | null;
  gifs: number | null;
  audios: number | null;
  /** Hasta 4 portadas que ya da la API por lista (miniatura de la carpeta en móvil). */
  covers?: Array<{ id: string; kind: string | null }>;
};

export type ProListRow = ProList & { label: string; system: boolean; stat: VaultStat | null; total: number | null };

export type CategorySort = "nombre" | "enviados" | "ganado" | "medios";

function totalOf(list: ProList): number | null {
  const parts = [list.photos, list.videos, list.gifs, list.audios];
  if (parts.every((part) => part == null)) return null;
  return parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
}

/** Columna izquierda: listas de OnlyFans arriba (Subidas, Historias…) y las propias debajo. */
export function categoryRows(
  lists: readonly ProList[],
  stats: ReadonlyMap<string, VaultStat>,
  options: { search: string; sort: CategorySort },
): { system: ProListRow[]; custom: ProListRow[] } {
  const needle = options.search.trim().toLowerCase();
  const rows = lists
    .filter((list) => list.id !== "all")
    .map((list) => {
      const system = systemListName(list.name);
      return { ...list, label: system ?? list.name, system: system != null, stat: stats.get(list.id) ?? null, total: totalOf(list) };
    })
    .filter((row) => !needle || row.label.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle));
  const system = rows.filter((row) => row.system).sort((left, right) => systemListRank(left.name) - systemListRank(right.name));
  const custom = rows.filter((row) => !row.system).sort((left, right) => compareRows(left, right, options.sort));
  return { system, custom };
}

function compareRows(left: ProListRow, right: ProListRow, sort: CategorySort): number {
  const byName = left.label.localeCompare(right.label, "es", { sensitivity: "base", numeric: true });
  const desc = (a: number | null | undefined, b: number | null | undefined) => (b ?? -1) - (a ?? -1);
  if (sort === "enviados") return desc(left.stat?.sent, right.stat?.sent) || byName;
  if (sort === "ganado") return desc(left.stat?.earnedCents, right.stat?.earnedCents) || byName;
  if (sort === "medios") return desc(left.total, right.total) || byName;
  return byName;
}

export type ItemSort = "recientes" | "antiguos" | "mas-enviados" | "mas-ganado" | "mejor-desbloqueo" | "precio" | "duracion";

export const ITEM_SORTS: ReadonlyArray<{ id: ItemSort; label: string }> = [
  { id: "recientes", label: "Recientes" },
  { id: "antiguos", label: "Antiguos" },
  { id: "mas-enviados", label: "Más enviados" },
  { id: "mas-ganado", label: "Más ganado" },
  { id: "mejor-desbloqueo", label: "Mejor % desbloqueo" },
  { id: "precio", label: "Precio" },
  { id: "duracion", label: "Duración" },
];

export type ProItem = {
  id: string;
  title: string;
  kind: UploadKind | null;
  seconds: number | null;
  tags: string[];
  dateLabel?: string | null;
  uploadedAt?: string | null;
  priceLabel?: string | null;
};

function priceOf(label: string | null | undefined): number {
  if (!label) return -1;
  const value = Number(label.replace(/[^0-9.]/g, ""));
  return Number.isFinite(value) ? value : -1;
}

/** Orden de la cuadrícula. El servidor ya da «Recientes»; el resto usa las estadísticas. */
export function sortItems<T extends ProItem>(items: readonly T[], sort: ItemSort, stats: ReadonlyMap<string, VaultStat>): T[] {
  const indexed = items.map((item, index) => ({ item, index }));
  const desc = (a: number | null | undefined, b: number | null | undefined) => (b ?? -1) - (a ?? -1);
  indexed.sort((left, right) => {
    const a = stats.get(left.item.id);
    const b = stats.get(right.item.id);
    switch (sort) {
      case "antiguos":
        return right.index - left.index;
      case "mas-enviados":
        return desc(a?.sent, b?.sent) || left.index - right.index;
      case "mas-ganado":
        return desc(a?.earnedCents, b?.earnedCents) || left.index - right.index;
      case "mejor-desbloqueo":
        return desc(unlockPct(a ?? null), unlockPct(b ?? null)) || left.index - right.index;
      case "precio":
        return priceOf(right.item.priceLabel) - priceOf(left.item.priceLabel) || left.index - right.index;
      case "duracion":
        return (right.item.seconds ?? -1) - (left.item.seconds ?? -1) || left.index - right.index;
      default:
        return left.index - right.index;
    }
  });
  return indexed.map((row) => row.item);
}

/** Buscador «Etiqueta»: solo mira las etiquetas del medio. */
export function matchesTag(item: Pick<ProItem, "tags">, text: string): boolean {
  const needle = text.trim().replace(/^[@#]/, "").toLowerCase();
  if (!needle) return true;
  return item.tags.some((tag) => tag.toLowerCase().includes(needle));
}

export function kindCounts(items: readonly Pick<ProItem, "kind">[]): { photos: number; videos: number; gifs: number; audios: number } {
  return {
    photos: items.filter((item) => item.kind === "foto").length,
    videos: items.filter((item) => item.kind === "video").length,
    gifs: items.filter((item) => item.kind === "gif").length,
    audios: items.filter((item) => item.kind === "audio").length,
  };
}

/** Dos mensajes con el mismo texto y precio al mismo fan se tomarían por un doble envío. */
export function duplicateMessage(messages: readonly ComposedMessage[]): string | null {
  const seen = new Set<string>();
  for (const message of messages) {
    const key = `${message.text.replace(/\s+/g, " ").trim().toLowerCase()}\n${message.priceRaw.trim()}`;
    if (seen.has(key)) return "Dos mensajes iguales: cambia el texto o el precio";
    seen.add(key);
  }
  return null;
}
