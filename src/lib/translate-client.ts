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

type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; credentials?: "same-origin" }) => Promise<{ ok: boolean; status: number; headers?: { get: (name: string) => string | null }; json: () => Promise<unknown> }>;

let fetcher: Fetcher = (url, init) => fetch(url, init);
let configured: boolean | null = null;
let checking: Promise<boolean> | null = null;
let checkedAt = 0;
const statusListeners = new Set<() => void>();
type Entry = { text: string; source: string };
const RESULTS_MAX = 3000;
const results = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();
type Queued = { key: string; source: string | null; target: string; text: string; resolve: (entry: Entry) => void; reject: (error: unknown) => void };
const queue: Queued[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** Un lote son como mucho 50 textos (tope del servidor) y 20 000 caracteres. */
const BATCH_TEXTS = 50;
const BATCH_CHARS = 20_000;
/** Peticiones al servidor a la vez. */
const CONCURRENT = 2;
let running = 0;
const waiting: Array<() => void> = [];

/** Solo para pruebas. */
export function setTranslateFetcher(next: Fetcher): void {
  fetcher = next;
  configured = null;
  checking = null;
  checkedAt = 0;
  results.clear();
  inflight.clear();
  queue.length = 0;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
}

/**
 * Reintento automático: cuando el servidor dice «ritmo» (429) o falla un momento (5xx, red), se espera y se
 * vuelve a pedir sin que el chatter vea nada. Solo un fallo que persiste después de todos los intentos llega
 * a la pantalla. `setTranslateTiming` cambia los tiempos solo en las pruebas.
 */
export const RETRY_DELAYS_MS = [800, 1_600, 3_200, 6_400];
let retryDelays: readonly number[] = RETRY_DELAYS_MS;
let sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let batchWindowMs = 30;

export function setTranslateTiming(next: { delays?: readonly number[]; sleep?: (ms: number) => Promise<void>; windowMs?: number }): void {
  retryDelays = next.delays ?? RETRY_DELAYS_MS;
  sleep = next.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  batchWindowMs = next.windowMs ?? 30;
}

export function onServerStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** null mientras no se sabe. */
export function serverConfigured(): boolean | null {
  return configured;
}

/** Pregunta si hay clave. Un fallo de red o un 5xx se reintenta antes de dar el servidor por sin clave. */
async function askServer(): Promise<boolean> {
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    try {
      const response = await fetcher("/api/translate", { method: "GET", credentials: "same-origin" });
      if (response.ok) return Boolean(((await response.json()) as { configured?: unknown })?.configured);
      if (response.status < 500 && response.status !== 429) return false;
    } catch {
      // se reintenta
    }
    if (attempt < 2) await sleep(retryDelays[attempt] ?? 800);
  }
  return false;
}

/** ¿Tiene clave el servidor? Se pregunta una vez; un fallo se vuelve a preguntar al minuto. */
export function checkServer(): Promise<boolean> {
  if (configured === true) return Promise.resolve(true);
  if (configured === false && Date.now() - checkedAt < 60_000) return Promise.resolve(false);
  if (checking) return checking;
  checking = askServer()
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

async function postOnce(body: Record<string, unknown>): Promise<{ data: Record<string, unknown> } | { retry: TranslateError; afterMs: number | null }> {
  let response: Awaited<ReturnType<Fetcher>>;
  try {
    response = await fetcher("/api/translate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  } catch {
    return { retry: new TranslateError("failed"), afterMs: null };
  }
  if (response.status === 503) {
    configured = false;
    checkedAt = Date.now();
    for (const listener of statusListeners) listener();
    throw new TranslateError("unsupported");
  }
  if (response.status === 429 || response.status >= 500) {
    const seconds = Number(response.headers?.get("retry-after") ?? "");
    return { retry: new TranslateError(response.status === 429 ? "rate-limit" : "failed"), afterMs: Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 10) * 1000 : null };
  }
  if (!response.ok) throw new TranslateError("failed");
  return { data: ((await response.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
}

/** POST con reintentos automáticos y espera creciente (o la que pida Retry-After). */
async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  let last = new TranslateError("failed");
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    const done = await postOnce(body);
    if ("data" in done) return done.data;
    last = done.retry;
    if (attempt < retryDelays.length) await sleep(Math.max(retryDelays[attempt]!, done.afterMs ?? 0));
  }
  throw last;
}

async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (running >= CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await run();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

function remember(key: string, entry: Entry): void {
  results.set(key, entry);
  if (results.size > RESULTS_MAX) results.delete(results.keys().next().value as string);
}

async function sendBatch(group: Queued[]): Promise<void> {
  const first = group[0]!;
  try {
    const data = await slot(() => post({ texts: group.map((item) => item.text), target: first.target, source: first.source }));
    const out = Array.isArray(data.texts) ? data.texts.map(String) : null;
    if (!out || out.length !== group.length) throw new TranslateError("failed");
    const sources = Array.isArray(data.sources) ? data.sources.map(String) : [];
    group.forEach((item, index) => {
      const entry = { text: out[index]!, source: sources[index] ?? String(data.source ?? first.target) };
      remember(item.key, entry);
      item.resolve(entry);
    });
  } catch (error) {
    for (const item of group) item.reject(error);
  }
}

/** Reparte lo acumulado en lotes por par de idiomas: la pantalla pide mensaje a mensaje, el servidor recibe pocas peticiones. */
function flush(): void {
  flushTimer = null;
  const taken = queue.splice(0);
  const byPair = new Map<string, Queued[]>();
  for (const item of taken) {
    const pair = `${item.source ?? "auto"}>${item.target}`;
    byPair.set(pair, [...(byPair.get(pair) ?? []), item]);
  }
  for (const items of byPair.values()) {
    let group: Queued[] = [];
    let chars = 0;
    for (const item of items) {
      if (group.length > 0 && (group.length >= BATCH_TEXTS || chars + item.text.length > BATCH_CHARS)) {
        void sendBatch(group);
        group = [];
        chars = 0;
      }
      group.push(item);
      chars += item.text.length;
    }
    if (group.length > 0) void sendBatch(group);
  }
}

function requestOne(source: string | null, target: string, text: string): Promise<Entry> {
  const key = `${source ?? "auto"}>${target}\u0000${text.trim()}`;
  const hit = results.get(key);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(key);
  if (pending) return pending;
  const promise = new Promise<Entry>((resolve, reject) => {
    queue.push({ key, source, target, text, resolve, reject });
  });
  const clear = () => {
    inflight.delete(key);
  };
  promise.then(clear, clear);
  inflight.set(key, promise);
  if (!flushTimer) flushTimer = setTimeout(flush, batchWindowMs);
  return promise;
}

type ManyOptions = { source: string | null; fallbackSource?: string | null; target: string; gesture?: boolean; onProgress?: ProgressFn };

/** Traduce varios párrafos con el servidor; con Chrome solo si el servidor no tiene clave. */
export async function translateManyAuto(texts: readonly string[], options: ManyOptions): Promise<{ texts: string[]; source: string; same: boolean }> {
  if (await checkServer()) {
    const target = baseLanguage(options.target);
    const source = options.source ? baseLanguage(options.source) : null;
    try {
      const entries = await Promise.all(texts.map((text) => (text.trim() ? requestOne(source, target, text) : Promise.resolve<Entry>({ text, source: source ?? target }))));
      const firstFilled = texts.findIndex((text) => text.trim());
      return {
        texts: entries.map((entry) => entry.text),
        source: firstFilled >= 0 ? entries[firstFilled]!.source : target,
        same: entries.every((entry, index) => !texts[index]!.trim() || entry.source === target),
      };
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
