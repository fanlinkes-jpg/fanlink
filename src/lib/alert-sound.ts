/**
 * Timbre de la campana de avisos: dos notas ascendentes, tipo campanita/marimba.
 * El AudioContext se reutiliza y se desbloquea en el primer gesto del usuario
 * (Chrome y Safari lo exigen; si no, el oscilador arranca en silencio).
 */
export const ALERT_SOUND_GAP_MS = 1_500;

/** Duración total del timbre, incluida la cola de la segunda nota. */
export const ALERT_CHIME_DURATION_S = 0.44;

export const ALERT_CHIME_NOTES = [
  { freq: 783.99, start: 0, duration: 0.24, peak: 0.13 },
  { freq: 1046.5, start: 0.14, duration: 0.3, peak: 0.15 },
] as const;

const ATTACK_S = 0.01;
const FLOOR = 0.0001;
const HARMONIC_GAIN = 0.2;
const SHIMMER_GAIN = 0.06;

export type AlertSoundDecision = "play" | "disabled" | "too-soon";

export function decideAlertSound(opts: {
  enabled: boolean;
  now: number;
  lastPlayedAt: number | null;
  gapMs?: number;
  force?: boolean;
}): AlertSoundDecision {
  if (!opts.enabled) return "disabled";
  if (!opts.force && !canPlayAlertSound(opts.now, opts.lastPlayedAt, opts.gapMs ?? ALERT_SOUND_GAP_MS)) return "too-soon";
  return "play";
}

export function canPlayAlertSound(now: number, lastPlayedAt: number | null, gapMs = ALERT_SOUND_GAP_MS): boolean {
  if (lastPlayedAt == null) return true;
  return now - lastPlayedAt >= gapMs;
}

/** Mismo id que la campana: `m:` + (`creadora:messageKey` recortado a 120). */
export function fanMessageAlertId(creatorId: string, messageKey: string): string {
  return `m:${`${creatorId}:${messageKey}`.slice(0, 120)}`;
}

const heardAlertIds = new Set<string>();
const HEARD_ALERT_MAX = 400;

/** Marca ids ya avisados. Devuelve los que aún no habían sonado (campana y chat lo comparten). */
export function claimAlertIds(ids: readonly string[]): string[] {
  const fresh: string[] = [];
  for (const id of ids) {
    if (heardAlertIds.has(id)) continue;
    heardAlertIds.add(id);
    fresh.push(id);
  }
  if (heardAlertIds.size > HEARD_ALERT_MAX) {
    const extra = heardAlertIds.size - HEARD_ALERT_MAX;
    let dropped = 0;
    for (const id of heardAlertIds) {
      heardAlertIds.delete(id);
      if (++dropped >= extra) break;
    }
  }
  return fresh;
}

function triangle(t: number, freq: number): number {
  const phase = (t * freq) % 1;
  return phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
}

function envelope(t: number, start: number, duration: number, peak: number): number {
  if (t < start || t > start + duration) return 0;
  const u = t - start;
  if (u <= ATTACK_S) return FLOOR * (peak / FLOOR) ** (u / ATTACK_S);
  return peak * (FLOOR / peak) ** ((u - ATTACK_S) / (duration - ATTACK_S));
}

/** Misma forma de onda que oye el usuario, para el preview y para Web Audio. */
export function renderAlertChimePcm(sampleRate: number): Float32Array {
  const rate = Math.max(1, sampleRate);
  const length = Math.max(1, Math.ceil(ALERT_CHIME_DURATION_S * rate));
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    let sample = 0;
    for (const note of ALERT_CHIME_NOTES) {
      const fundamental = envelope(t, note.start, note.duration, note.peak);
      if (fundamental <= 0) continue;
      sample += fundamental * triangle(t - note.start, note.freq);
      const harmonic = envelope(t, note.start, note.duration * 0.55, note.peak * HARMONIC_GAIN);
      if (harmonic > 0) sample += harmonic * Math.sin(2 * Math.PI * note.freq * 2 * (t - note.start));
      const shimmer = envelope(t, note.start, note.duration * 0.35, note.peak * SHIMMER_GAIN);
      if (shimmer > 0) sample += shimmer * Math.sin(2 * Math.PI * note.freq * 3 * (t - note.start));
    }
    data[i] = sample;
  }
  let peak = 0;
  for (const value of data) {
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
  }
  if (peak > 0.35) {
    const scale = 0.35 / peak;
    for (let i = 0; i < data.length; i++) data[i] *= scale;
  }
  return data;
}

type AudioContextLike = AudioContext;

let ctx: AudioContextLike | null = null;
let lastPlayedAt: number | null = null;
let resumePending = false;

function AudioContextCtor(): (typeof AudioContext) | undefined {
  if (typeof window === "undefined") return undefined;
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
}

function getContext(): AudioContextLike | null {
  const Ctor = AudioContextCtor();
  if (!Ctor) return null;
  if (!ctx || ctx.state === "closed") {
    try {
      ctx = new Ctor({ latencyHint: "interactive" });
    } catch {
      try {
        ctx = new Ctor();
      } catch {
        ctx = null;
      }
    }
  }
  return ctx;
}

/**
 * Hay que llamarlo en un clic, toque o tecla. En iOS, además, un AudioContext
 * nuevo o en segundo plano vuelve a suspenderse: por eso se reintenta en cada gesto.
 */
export async function unlockAlertSound(): Promise<boolean> {
  const audio = getContext();
  if (!audio) return false;
  try {
    if (audio.state === "suspended") await audio.resume();
    const buffer = audio.createBuffer(1, 1, audio.sampleRate);
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    source.start(0);
    if (audio.state === "suspended") await audio.resume();
    return audio.state === "running";
  } catch {
    return false;
  }
}

function scheduleAlertChime(audio: AudioContextLike, when = audio.currentTime): void {
  const pcm = renderAlertChimePcm(audio.sampleRate);
  const buffer = audio.createBuffer(1, pcm.length, audio.sampleRate);
  buffer.getChannelData(0).set(pcm);
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  source.start(when);
  source.stop(when + buffer.duration);
}

export function playAlertSound(enabled: boolean, opts?: { force?: boolean; now?: number }): boolean {
  const now = opts?.now ?? Date.now();
  if (decideAlertSound({ enabled, now, lastPlayedAt, force: opts?.force }) !== "play") return false;
  const audio = getContext();
  if (!audio) return false;

  const go = () => {
    try {
      scheduleAlertChime(audio);
      lastPlayedAt = Date.now();
      return true;
    } catch {
      return false;
    }
  };

  if (audio.state === "running") return go();
  if (resumePending) return false;
  resumePending = true;
  void audio.resume().then(() => {
    resumePending = false;
    if (audio.state === "running") go();
  }).catch(() => {
    resumePending = false;
    // El navegador ha bloqueado el audio: el aviso en pantalla sigue saliendo.
  });
  return false;
}
