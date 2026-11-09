import type { Page } from "playwright";
import { parseVaultBundle } from "./vault-model.ts";

export type VaultFile = {
  id: string;
  title: string;
  kind: "foto" | "video" | "audio" | null;
};

/** Lee el JSON que la propia página pide al abrir el vault. No llama a api2. */
export function parseVaultPayload(payload: unknown): VaultFile[] {
  const list = vaultList(payload);
  const out: VaultFile[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = textOf(row.id ?? row.mediaId);
    if (!id) continue;
    const title = (textOf(row.title ?? row.name ?? row.fileName) ?? id).slice(0, 80);
    const type = (textOf(row.type ?? row.kind) ?? "").toLowerCase();
    const kind = type.includes("video")
      ? "video" as const
      : type.includes("audio")
        ? "audio" as const
        : type.includes("photo") || type.includes("image") || type.includes("foto")
          ? "foto" as const
          : null;
    out.push({ id, title, kind });
  }
  return out;
}

export const VAULT_LIST_CAP = 100;
export const VAULT_MEDIA_CAP = 40;
/** Tope de la lectura paginada: como mucho 2.000 medios de una carpeta. */
export const VAULT_OFFSET_CAP = 2_000;
/** Entre dos lecturas de la bóveda de la misma cuenta, al menos 4 s. */
export const VAULT_READ_GAP_MS = 4_000;

export type VaultPageRead = { payloads: unknown[]; failed: boolean; reason: string | null };

const VAULT_API_FAILED = "OnlyFans no ha devuelto la bóveda (api2). No se ha pulsado nada en la página: vuelve a intentarlo en unos segundos.";
const VAULT_OFFSET_REACHED = `Tope de la bóveda: se leen como mucho ${VAULT_OFFSET_CAP} medios por carpeta.`;
const VAULT_TOO_SOON = "La bóveda se acaba de leer. Espera unos segundos antes de pedir más.";

const lastVaultRead = globalVaultReads();

function globalVaultReads(): Map<string, number> {
  const holder = globalThis as typeof globalThis & { __fanlinkVaultReads?: Map<string, number> };
  holder.__fanlinkVaultReads ??= new Map();
  return holder.__fanlinkVaultReads;
}

/**
 * Tope por clic: una lectura cada VAULT_READ_GAP_MS por cuenta y nada más allá de
 * VAULT_OFFSET_CAP. Devuelve el motivo si no toca leer; null si se puede.
 */
export function vaultReadGate(accountKey: string, offset: number, now = Date.now(), reads: Map<string, number> = lastVaultRead): string | null {
  if (Number.isFinite(offset) && offset >= VAULT_OFFSET_CAP) return VAULT_OFFSET_REACHED;
  const last = reads.get(accountKey);
  if (last != null && now - last < VAULT_READ_GAP_MS) return VAULT_TOO_SOON;
  reads.set(accountKey, now);
  return null;
}

/**
 * Una página por clic: como mucho 100 carpetas y 40 medios, por api2 y en solo lectura.
 * Si api2 falla, devuelve el error y para. No hay plan B que pulse botones de la página.
 */
export async function readVaultFromPage(page: Pick<Page, "url" | "goto" | "evaluate">, listId = "all", offset = 0): Promise<VaultPageRead> {
  const cleanOffset = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  if (cleanOffset >= VAULT_OFFSET_CAP) return { payloads: [], failed: false, reason: VAULT_OFFSET_REACHED };
  const cleanList = listId.trim().slice(0, 80) || "all";
  if (!page.url().includes("onlyfans.com/")) {
    await page.goto("https://onlyfans.com/my/chats", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
  }
  const pulled = await page.evaluate(async ({ listId, offset, listCap, mediaCap }) => {
    let failed = false;
    async function pull(path: string): Promise<unknown | null> {
      try {
        const response = await fetch(path, { credentials: "include", headers: { accept: "application/json" } });
        if (!response.ok) {
          failed = true;
          return null;
        }
        return await response.json();
      } catch {
        failed = true;
        return null;
      }
    }
    const out: unknown[] = [];
    if (offset === 0) {
      const lists = await pull(`/api2/v2/vault/lists?view=main&offset=0&limit=${listCap}`);
      if (lists) out.push(lists);
    }
    const media = await pull(`/api2/v2/vault/media?limit=${mediaCap}&offset=${offset}&field=recent&sort=desc&list=${encodeURIComponent(listId)}`);
    if (media) out.push(media);
    return { out, failed };
  }, { listId: cleanList, offset: cleanOffset, listCap: VAULT_LIST_CAP, mediaCap: VAULT_MEDIA_CAP }).catch(() => ({ out: [] as unknown[], failed: true }));
  const parsed = pulled.out.map((payload) => parseVaultBundle(payload));
  const folders = new Set(parsed.flatMap((bundle) => bundle.lists.map((list) => list.id)));
  const files = new Set(parsed.flatMap((bundle) => bundle.items.map((item) => item.id)));
  console.info(`[fanlink:vault] pagina lista=${cleanList} offset=${cleanOffset} carpetas=${folders.size} medios=${files.size} fallo=${pulled.failed ? "si" : "no"}`);
  if (pulled.failed) return { payloads: [], failed: true, reason: VAULT_API_FAILED };
  return { payloads: pulled.out, failed: false, reason: null };
}

function vaultList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const row = payload as Record<string, unknown>;
  for (const key of ["list", "items", "media", "files"]) {
    if (Array.isArray(row[key])) return row[key] as unknown[];
  }
  return [];
}

function textOf(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}
