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

type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; credentials?: "same-origin"; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; headers?: { get: (name: string) => string | null } }>;

let fetcher: Fetcher = (url, init) => fetch(url, init);
let configured: boolean | null = null;
let checking: Promise<boolean> | null = null;
let checkedAt = 0;
const statusListeners = new Set<() => void>();
const results = new Map<string, { text: string; source: string }>();
/** Traducciones en vuelo por texto e idioma: el mismo texto no se pide dos veces a la vez. */
const inflight = new Map<string, Promise<{ text: string; source: string }>>();
/** Detección del idioma del fan por los mismos textos: una petición, aunque la pidan la página y el cuadro. */
const detections = new Map<string, Promise<string | null>>();

/** Textos más cortos que esto no se traducen (ni se piden). */
export const MIN_TRANSLATE_CHARS = 2;
/** Los mensajes del hilo que piden traducción en este margen salen juntos en una sola petición. */
export const BATCH_WINDOW_MS = 30;
/** Máximo de textos por petición (el servidor acepta 50). */
const BATCH_MAX = 50;
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 60_000;
/** Tras un 429 no sale ninguna petición hasta esta hora; luego una sola tanda de reintento. */
let blockedUntil = 0;
let backoffMs = BACKOFF_FIRST_MS;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
type Job = { text: string; key: string; resolve: (value: { text: string; source: string }) => void; reject: (error: unknown) => void };
const queues = new Map<string, Job[]>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Solo para pruebas. */
export function setTranslateFetcher(next: Fetcher): void {
  fetcher = next;
  configured = null;
  checking = null;
  checkedAt = 0;
  results.clear();
  inflight.clear();
  detections.clear();
  queues.clear();
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  blockedUntil = 0;
  backoffMs = BACKOFF_FIRST_MS;
}

/** ¿Está el traductor en pausa por un 429? Mientras tanto no se pide nada. */
export function translateBlocked(now = Date.now()): boolean {
  return now < blockedUntil;
}

function noteRateLimit(retryAfterSeconds: number | null): void {
  const wait = Math.min(BACKOFF_MAX_MS, Math.max(backoffMs, (retryAfterSeconds ?? 0) * 1000));
  blockedUntil = Date.now() + wait;
  backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs * 2);
  // Un único aviso al acabar la pausa: los mensajes con error vuelven a intentarlo una vez, en una tanda.
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    for (const listener of statusListeners) listener();
  }, wait);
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

async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  // En pausa por un 429: no sale nada, el recuadro enseña el aviso de «ocupado».
  if (translateBlocked()) throw new TranslateError("rate-limit");
  let response: Awaited<ReturnType<Fetcher>>;
  try {
    response = await fetcher("/api/translate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin", ...(signal ? { signal } : {}) });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new TranslateError("failed");
  }
  if (response.status === 503) {
    configured = false;
    checkedAt = Date.now();
    for (const listener of statusListeners) listener();
    throw new TranslateError("unsupported");
  }
  if (response.status === 429) {
    const header = Number(response.headers?.get("retry-after") ?? "");
    noteRateLimit(Number.isFinite(header) && header > 0 ? header : null);
    throw new TranslateError("rate-limit");
  }
  if (!response.ok) throw new TranslateError("failed");
  backoffMs = BACKOFF_FIRST_MS;
  return ((await response.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
}

type ManyOptions = { source: string | null; fallbackSource?: string | null; target: string; gesture?: boolean; onProgress?: ProgressFn; signal?: AbortSignal };

function translatable(text: string): boolean {
  return text.trim().length >= MIN_TRANSLATE_CHARS;
}

/** Manda juntas, en una o pocas peticiones, las traducciones que llegaron en la misma ventana. */
function flushQueues(): void {
  flushTimer = null;
  const all = [...queues.entries()];
  queues.clear();
  for (const [pair, jobs] of all) {
    const [source, target] = pair.split(">") as [string, string];
    for (let start = 0; start < jobs.length; start += BATCH_MAX) {
      const chunk = jobs.slice(start, start + BATCH_MAX);
      void post({ texts: chunk.map((job) => job.text), target, source: source === "auto" ? null : source }).then((data) => {
        const out = Array.isArray(data.texts) ? data.texts.map(String) : null;
        if (!out || out.length !== chunk.length) throw new TranslateError("failed");
        const sources = Array.isArray(data.sources) ? data.sources.map(String) : [];
        chunk.forEach((job, index) => {
          const hit = { text: out[index]!, source: sources[index] ?? String(data.source ?? target) };
          results.set(job.key, hit);
          job.resolve(hit);
        });
      }).catch((error: unknown) => {
        for (const job of chunk) job.reject(error);
      }).finally(() => {
        for (const job of chunk) inflight.delete(job.key);
      });
    }
  }
}

/** Una traducción por texto e idioma: caché, en vuelo o a la tanda siguiente. */
function translateQueued(text: string, source: string | null, target: string): Promise<{ text: string; source: string }> {
  const key = `${source ?? "auto"}>${target}\u0000${text.trim()}`;
  const hit = results.get(key);
  if (hit) return Promise.resolve(hit);
  const running = inflight.get(key);
  if (running) return running;
  if (translateBlocked()) return Promise.reject(new TranslateError("rate-limit"));
  const promise = new Promise<{ text: string; source: string }>((resolve, reject) => {
    const pair = `${source ?? "auto"}>${target}`;
    const list = queues.get(pair) ?? [];
    list.push({ text, key, resolve, reject });
    queues.set(pair, list);
    if (!flushTimer) flushTimer = setTimeout(flushQueues, BATCH_WINDOW_MS);
  });
  inflight.set(key, promise);
  return promise;
}

/** Traduce varios párrafos con el servidor; con Chrome solo si el servidor no tiene clave. */
export async function translateManyAuto(texts: readonly string[], options: ManyOptions): Promise<{ texts: string[]; source: string; same: boolean }> {
  if (await checkServer()) {
    const target = baseLanguage(options.target);
    const source = options.source ? baseLanguage(options.source) : null;
    try {
      // Cada párrafo sale por la cola común: caché en memoria, sin duplicados en vuelo y en tanda con el resto del hilo.
      const hits = await Promise.all(texts.map((text) => (translatable(text) ? translateQueued(text, source, target) : Promise.resolve({ text, source: source ?? target }))));
      const real = hits.filter((_, index) => translatable(texts[index]!));
      return {
        texts: hits.map((hit) => hit.text),
        source: real[0]?.source ?? source ?? target,
        same: real.every((hit) => baseLanguage(hit.source) === target),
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
    if (options.signal) {
      // Cuadro de escribir: petición propia, que se cancela si el texto cambia antes de que llegue.
      const target = baseLanguage(options.target);
      const source = options.source ? baseLanguage(options.source) : null;
      const key = `${source ?? "auto"}>${target}\u0000${text.trim()}`;
      const hit = results.get(key);
      if (hit) return { text: hit.text, source: hit.source, target, same: baseLanguage(hit.source) === target };
      try {
        const data = await post({ texts: [text], target, source }, options.signal);
        const out = Array.isArray(data.texts) ? String(data.texts[0] ?? text) : null;
        if (out == null) throw new TranslateError("failed");
        const found = Array.isArray(data.sources) && data.sources[0] != null ? String(data.sources[0]) : String(data.source ?? target);
        results.set(key, { text: out, source: found });
        return { text: out, source: found, target, same: Boolean(data.same) };
      } catch (error) {
        if (!(error instanceof TranslateError && error.code === "unsupported" && translatorSupported(browserHost()))) throw error;
      }
      return translateText(browserHost(), text, options);
    }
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
  const key = JSON.stringify(recent);
  const known = detections.get(key);
  if (known) return known;
  const promise = detectFanLanguage(fanTexts, recent);
  detections.set(key, promise);
  // Un fallo no se guarda: la próxima vez se vuelve a preguntar (tras la pausa del 429, si la hay).
  promise.then((value) => { if (value == null) detections.delete(key); }, () => detections.delete(key));
  return promise;
}

async function detectFanLanguage(fanTexts: readonly string[], recent: string[]): Promise<string | null> {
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
