/**
 * Traducción del chat desde el navegador: siempre por el servidor (/api/translate, Google). Solo si el
 * servidor no tiene clave se usa el Translator de Chrome. Sin ninguno de los dos: «unsupported», que el
 * chatter ve como un aviso sin nada técnico. Sin probar contra Google ni OnlyFans.
 */
import {
  TranslateError,
  baseLanguage,
  browserHost,
  fanLanguageOf,
  isTranslateLanguage,
  translateMany,
  translateText,
  translatorSupported,
  type ProgressFn,
  type Translation,
} from "./translator.ts";

type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; credentials?: "same-origin" }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

let fetcher: Fetcher = (url, init) => fetch(url, init);
let configured: boolean | null = null;
let checking: Promise<boolean> | null = null;
let checkedAt = 0;
const statusListeners = new Set<() => void>();
const results = new Map<string, { text: string; source: string }>();

/** Solo para pruebas. */
export function setTranslateFetcher(next: Fetcher): void {
  fetcher = next;
  configured = null;
  checking = null;
  checkedAt = 0;
  results.clear();
}

export function onServerStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** null mientras no se sabe. */
export function serverConfigured(): boolean | null {
  return configured;
}

/** ¿Tiene clave el servidor? Se pregunta una vez; un fallo se vuelve a preguntar al minuto. */
export function checkServer(): Promise<boolean> {
  if (configured === true) return Promise.resolve(true);
  if (configured === false && Date.now() - checkedAt < 60_000) return Promise.resolve(false);
  if (checking) return checking;
  checking = fetcher("/api/translate", { method: "GET", credentials: "same-origin" })
    .then(async (response) => (response.ok ? Boolean(((await response.json()) as { configured?: unknown })?.configured) : false))
    .catch(() => false)
    .then((value) => {
      configured = value;
      checkedAt = Date.now();
      checking = null;
      for (const listener of statusListeners) listener();
      return value;
    });
  return checking;
}

/** Hay algún traductor: el del servidor o, si no tiene clave, el de Chrome. */
export function anyTranslator(): boolean {
  return configured === true || translatorSupported(browserHost());
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  let response: Awaited<ReturnType<Fetcher>>;
  try {
    response = await fetcher("/api/translate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  } catch {
    throw new TranslateError("failed");
  }
  if (response.status === 503) {
    configured = false;
    checkedAt = Date.now();
    for (const listener of statusListeners) listener();
    throw new TranslateError("unsupported");
  }
  if (response.status === 429) throw new TranslateError("rate-limit");
  if (!response.ok) throw new TranslateError("failed");
  return ((await response.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
}

type ManyOptions = { source: string | null; fallbackSource?: string | null; target: string; gesture?: boolean; onProgress?: ProgressFn };

/** Traduce varios párrafos con el servidor; con Chrome solo si el servidor no tiene clave. */
export async function translateManyAuto(texts: readonly string[], options: ManyOptions): Promise<{ texts: string[]; source: string; same: boolean }> {
  if (await checkServer()) {
    const target = baseLanguage(options.target);
    const source = options.source ? baseLanguage(options.source) : null;
    const keys = texts.map((text) => `${source ?? "auto"}>${target}\u0000${text.trim()}`);
    if (texts.every((text, index) => !text.trim() || results.has(keys[index]!))) {
      const hits = texts.map((text, index) => (text.trim() ? results.get(keys[index]!)! : { text, source: source ?? target }));
      return { texts: hits.map((hit) => hit.text), source: hits.find((_, index) => texts[index]!.trim())?.source ?? target, same: hits.every((hit, index) => !texts[index]!.trim() || hit.source === target) };
    }
    try {
      const data = await post({ texts: [...texts], target, source });
      const out = Array.isArray(data.texts) ? data.texts.map(String) : null;
      if (!out || out.length !== texts.length) throw new TranslateError("failed");
      const sources = Array.isArray(data.sources) ? data.sources.map(String) : [];
      out.forEach((text, index) => {
        if (texts[index]!.trim()) results.set(keys[index]!, { text, source: sources[index] ?? String(data.source ?? target) });
      });
      return { texts: out, source: String(data.source ?? target), same: Boolean(data.same) };
    } catch (error) {
      if (!(error instanceof TranslateError && error.code === "unsupported")) throw error;
      // El servidor perdió la clave: se sigue con Chrome si lo hay.
    }
  }
  if (!translatorSupported(browserHost())) throw new TranslateError("unsupported");
  return translateMany(browserHost(), texts, options);
}

export async function translateTextAuto(text: string, options: ManyOptions): Promise<Translation> {
  if (await checkServer()) {
    const done = await translateManyAuto([text], options).catch((error: unknown) => {
      if (error instanceof TranslateError && error.code === "unsupported" && translatorSupported(browserHost())) return null;
      throw error;
    });
    if (done) return { text: done.texts[0] ?? text, source: done.source, target: baseLanguage(options.target), same: done.same };
  }
  if (!translatorSupported(browserHost())) throw new TranslateError("unsupported");
  return translateText(browserHost(), text, options);
}

/** Idioma habitual del fan (últimos 6 mensajes), con la detección del servidor o, sin clave, la de Chrome. */
export async function fanLanguageAuto(fanTexts: readonly string[]): Promise<string | null> {
  const recent = fanTexts.slice(-6).filter((text) => text.trim());
  if (recent.length === 0) return null;
  if (await checkServer()) {
    try {
      const data = await post({ mode: "detect", texts: recent });
      const list = Array.isArray(data.languages) ? (data.languages as Array<{ language?: unknown; confidence?: unknown }>) : [];
      const votes = new Map<string, number>();
      list.forEach((item, index) => {
        const language = typeof item.language === "string" ? baseLanguage(item.language) : "";
        if (!isTranslateLanguage(language)) return;
        const confidence = typeof item.confidence === "number" && item.confidence > 0 ? item.confidence : 0.5;
        votes.set(language, (votes.get(language) ?? 0) + recent[index]!.trim().length * confidence);
      });
      let best: string | null = null;
      let score = 0;
      for (const [language, value] of votes) if (value > score) [best, score] = [language, value];
      return best;
    } catch {
      if (configured) return null;
    }
  }
  return fanLanguageOf(browserHost(), fanTexts);
}
