/**
 * Traductor del servidor: Google Cloud Translation Basic v2 (NMT) con caché en la base por texto + idioma
 * destino. Módulo puro: `fetch`, la caché y la clave llegan por parámetro para probarlo con Google simulado.
 * Sin probar contra Google ni OnlyFans.
 */
import { createHash } from "node:crypto";

export const GOOGLE_TRANSLATE_URL = "https://translation.googleapis.com/language/translate/v2";
export const GOOGLE_DETECT_URL = "https://translation.googleapis.com/language/translate/v2/detect";
export const MAX_TEXTS = 50;
export const MAX_CHARS = 5000;
/** Marca de la caché para filas que solo guardan la detección. */
export const DETECT_TARGET = "_detect";

export type CacheRow = { text_hash: string; target: string; translated: string | null; source_lang: string; confidence: number | null };
export type TranslateCache = {
  get: (hashes: string[], target: string) => Promise<CacheRow[]>;
  put: (rows: CacheRow[]) => Promise<void>;
};
export type GoogleFetch = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
export type TranslateDeps = { apiKey: string | undefined; fetch: GoogleFetch; cache: TranslateCache; log?: (line: string) => void; sleep?: (ms: number) => Promise<void> };

/** Esperas antes de repetir una petición a Google que dio 429, 5xx o un corte. */
export const GOOGLE_RETRY_DELAYS_MS = [300, 1_000];

export type TranslateResult =
  | { ok: true; texts: string[]; sources: string[]; source: string; same: boolean; cached: number }
  | { ok: false; error: "sin-clave" | "fallo" | "saturado" };
export type DetectResult =
  | { ok: true; languages: Array<{ language: string; confidence: number }>; cached: number }
  | { ok: false; error: "sin-clave" | "fallo" | "saturado" };

export function hashText(text: string): string {
  return createHash("sha256").update(text.trim()).digest("hex");
}

/** Código del CRM (el de Chrome) → código de Google. */
export function toGoogle(code: string): string {
  const clean = code.trim();
  if (clean === "zh-Hant") return "zh-TW";
  if (clean.toLowerCase() === "zh") return "zh-CN";
  return clean.toLowerCase();
}

/** Código de Google → código del CRM. `zh-TW` → `zh-Hant`, `iw` → `he`, `pt-PT` → `pt`. */
export function fromGoogle(code: string): string {
  const clean = code.trim().replace(/_/g, "-");
  if (/^zh-(tw|hk|mo|hant)/i.test(clean)) return "zh-Hant";
  const base = clean.toLowerCase().split("-")[0] ?? "";
  if (base === "iw") return "he";
  if (base === "nb" || base === "nn") return "no";
  return base;
}

/** Google devuelve entidades HTML aunque se pida `format: text` en algunos casos; las básicas se deshacen. */
export function decodeEntities(text: string): string {
  return text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function validTexts(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TEXTS) return null;
  if (!value.every((item) => typeof item === "string" && item.length <= MAX_CHARS)) return null;
  return value as string[];
}

export function validLanguage(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z]{2,3}(-[A-Za-z]{2,4})?$/.test(value.trim()) ? value.trim() : null;
}

type GoogleCall = { ok: true; json: unknown } | { ok: false; status: number };

function failFromGoogle(status: number): { ok: false; error: "saturado" | "fallo" } {
  return { ok: false, error: status === 429 ? "saturado" : "fallo" };
}

/** La clave va en cabecera, no en la URL, para que un log de la petición no la deje ver. */
async function callGoogleOnce(deps: TranslateDeps, url: string, body: Record<string, unknown>): Promise<GoogleCall> {
  try {
    const response = await deps.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": deps.apiKey ?? "" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      deps.log?.(`[fanlink:translate] google status=${response.status}`);
      return { ok: false, status: response.status };
    }
    return { ok: true, json: await response.json() };
  } catch (error) {
    deps.log?.(`[fanlink:translate] google error=${error instanceof Error ? error.name : "desconocido"}`);
    return { ok: false, status: 0 };
  }
}

/** Un 429, un 5xx o un corte puntual de Google se repiten con espera; un 4xx (petición mala, clave) no. */
async function callGoogle(deps: TranslateDeps, url: string, body: Record<string, unknown>): Promise<GoogleCall> {
  const wait = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last = await callGoogleOnce(deps, url, body);
  for (const delay of GOOGLE_RETRY_DELAYS_MS) {
    if (last.ok || !(last.status === 429 || last.status >= 500 || last.status === 0)) break;
    await wait(delay);
    last = await callGoogleOnce(deps, url, body);
  }
  return last;
}

/**
 * Traduce `texts` a `target`. Los vacíos no se mandan. Lo que ya está en la caché no se paga. Si el
 * idioma detectado es el destino, se devuelve el original (same).
 */
export async function translateWithGoogle(deps: TranslateDeps, input: { texts: string[]; target: string; source?: string | null }): Promise<TranslateResult> {
  if (!deps.apiKey) return { ok: false, error: "sin-clave" };
  const target = fromGoogle(input.target);
  const source = input.source ? fromGoogle(input.source) : null;
  const out: Array<string | null> = input.texts.map((text) => (text.trim() ? null : text));
  const sources: Array<string | null> = input.texts.map((text) => (text.trim() ? null : source ?? target));
  if (source === target) {
    return { ok: true, texts: [...input.texts], sources: input.texts.map(() => target), source: target, same: true, cached: 0 };
  }
  const hashes = input.texts.map(hashText);
  const pending = input.texts.map((_, index) => index).filter((index) => out[index] === null);
  let cached = 0;
  if (pending.length > 0) {
    const rows = await deps.cache.get([...new Set(pending.map((index) => hashes[index]!))], target).catch(() => [] as CacheRow[]);
    const byHash = new Map(rows.filter((row) => row.translated != null).map((row) => [row.text_hash, row]));
    for (const index of pending) {
      const row = byHash.get(hashes[index]!);
      if (!row) continue;
      out[index] = row.source_lang === target ? input.texts[index]! : row.translated!;
      sources[index] = row.source_lang;
      cached += 1;
    }
  }
  const missing = input.texts.map((_, index) => index).filter((index) => out[index] === null);
  if (missing.length > 0) {
    const body: Record<string, unknown> = { q: missing.map((index) => input.texts[index]!), target: toGoogle(target), format: "text", model: "nmt" };
    if (source) body.source = toGoogle(source);
    const called = await callGoogle(deps, GOOGLE_TRANSLATE_URL, body);
    if (!called.ok) return failFromGoogle(called.status);
    const list = (called.json as { data?: { translations?: Array<{ translatedText?: unknown; detectedSourceLanguage?: unknown }> } } | null)?.data?.translations;
    if (!Array.isArray(list) || list.length !== missing.length) {
      deps.log?.("[fanlink:translate] respuesta inesperada");
      return { ok: false, error: "fallo" };
    }
    const fresh: CacheRow[] = [];
    missing.forEach((index, position) => {
      const item = list[position]!;
      const detected = typeof item.detectedSourceLanguage === "string" ? fromGoogle(item.detectedSourceLanguage) : source ?? "und";
      const translated = typeof item.translatedText === "string" ? decodeEntities(item.translatedText) : input.texts[index]!;
      out[index] = detected === target ? input.texts[index]! : translated;
      sources[index] = detected;
      fresh.push({ text_hash: hashes[index]!, target, translated, source_lang: detected, confidence: null });
    });
    const unique = [...new Map(fresh.map((row) => [row.text_hash, row])).values()];
    await deps.cache.put(unique).catch(() => deps.log?.("[fanlink:translate] cache=no-guardo"));
  }
  const finalSources = sources.map((item) => item ?? target);
  const main = mostCommon(input.texts.map((text, index) => (text.trim() ? finalSources[index]! : null)).filter((item): item is string => item != null)) ?? target;
  const same = input.texts.every((text, index) => !text.trim() || finalSources[index] === target);
  deps.log?.(`[fanlink:translate] textos=${input.texts.length} cache=${cached} google=${missing.length} destino=${target}`);
  return { ok: true, texts: out.map((item, index) => item ?? input.texts[index]!), sources: finalSources, source: main, same, cached };
}

/** Detecta el idioma de cada texto (Google /detect), con la misma caché. */
export async function detectWithGoogle(deps: TranslateDeps, texts: string[]): Promise<DetectResult> {
  if (!deps.apiKey) return { ok: false, error: "sin-clave" };
  const result: Array<{ language: string; confidence: number } | null> = texts.map((text) => (text.trim() ? null : { language: "und", confidence: 0 }));
  const hashes = texts.map(hashText);
  const pending = texts.map((_, index) => index).filter((index) => result[index] === null);
  let cached = 0;
  if (pending.length > 0) {
    const rows = await deps.cache.get([...new Set(pending.map((index) => hashes[index]!))], DETECT_TARGET).catch(() => [] as CacheRow[]);
    const byHash = new Map(rows.map((row) => [row.text_hash, row]));
    for (const index of pending) {
      const row = byHash.get(hashes[index]!);
      if (!row) continue;
      result[index] = { language: row.source_lang, confidence: row.confidence ?? 0 };
      cached += 1;
    }
  }
  const missing = texts.map((_, index) => index).filter((index) => result[index] === null);
  if (missing.length > 0) {
    const called = await callGoogle(deps, GOOGLE_DETECT_URL, { q: missing.map((index) => texts[index]!) });
    if (!called.ok) return failFromGoogle(called.status);
    const list = (called.json as { data?: { detections?: Array<Array<{ language?: unknown; confidence?: unknown }>> } } | null)?.data?.detections;
    if (!Array.isArray(list) || list.length !== missing.length) return { ok: false, error: "fallo" };
    const fresh: CacheRow[] = [];
    missing.forEach((index, position) => {
      const best = (list[position] ?? [])[0];
      const language = typeof best?.language === "string" ? fromGoogle(best.language) : "und";
      const confidence = typeof best?.confidence === "number" ? best.confidence : 0;
      result[index] = { language, confidence };
      fresh.push({ text_hash: hashes[index]!, target: DETECT_TARGET, translated: null, source_lang: language, confidence });
    });
    await deps.cache.put([...new Map(fresh.map((row) => [row.text_hash, row])).values()]).catch(() => deps.log?.("[fanlink:translate] cache=no-guardo"));
  }
  return { ok: true, languages: result.map((item) => item ?? { language: "und", confidence: 0 }), cached };
}

function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | null = null;
  let score = 0;
  for (const [value, count] of counts) if (count > score) [best, score] = [value, count];
  return best;
}
