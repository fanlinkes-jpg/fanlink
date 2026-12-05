/**
 * Timbre de la campana de avisos: dos notas ascendentes, tipo campanita/marimba.
 * En el móvil la vía principal es un HTMLAudioElement (un archivo en public/),
 * porque en iOS Safari el Web Audio queda en silencio con el interruptor de
 * silencio y a menudo pasa a «interrupted». El AudioContext queda de respaldo.
 * Hay que desbloquearlo en un gesto del usuario (touchend, clic o tecla).
 */
export const ALERT_SOUND_GAP_MS = 1_500;

/** Duración total del timbre, incluida la cola de la segunda nota. */
export const ALERT_CHIME_DURATION_S = 0.44;

export const ALERT_CHIME_NOTES = [
  { freq: 783.99, start: 0, duration: 0.24, peak: 0.13 },
  { freq: 1046.5, start: 0.14, duration: 0.3, peak: 0.15 },
] as const;

const CHIME_M4A = "/aviso.m4a";
const CHIME_MP3 = "/aviso.mp3";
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

/** Misma forma de onda que el archivo de public/ y el respaldo de Web Audio. */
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

let element: HTMLAudioElement | null = null;
let ctx: AudioContextLike | null = null;
let lastPlayedAt: number | null = null;
let resumePending = false;

function setPlaybackSession(): void {
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = "playback";
  } catch {
    // Sin la API (antes de iOS 16.4) o si el navegador la rechaza.
  }
}

function chimeSrc(audio: HTMLAudioElement): string {
  const m4a = audio.canPlayType('audio/mp4; codecs="mp4a.40.2"') || audio.canPlayType("audio/mp4") || audio.canPlayType("audio/aac");
  return m4a ? CHIME_M4A : CHIME_MP3;
}

function getElement(): HTMLAudioElement | null {
  if (typeof Audio === "undefined") return null;
  if (element) return element;
  try {
    const audio = new Audio();
    audio.preload = "auto";
    audio.setAttribute("playsinline", "true");
    audio.setAttribute("webkit-playsinline", "true");
    audio.src = chimeSrc(audio);
    // En iOS Safari un Audio fuera del DOM a veces no desbloquea.
    if (typeof document !== "undefined" && document.body) {
      audio.setAttribute("hidden", "true");
      audio.style.position = "absolute";
      audio.style.width = "0";
      audio.style.height = "0";
      document.body.appendChild(audio);
    }
    audio.load();
    element = audio;
    return audio;
  } catch {
    return null;
  }
}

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

function contextNeedsResume(audio: AudioContextLike): boolean {
  const state = audio.state as string;
  return state === "suspended" || state === "interrupted";
}

async function resumeContext(): Promise<boolean> {
  const audio = getContext();
  if (!audio) return false;
  try {
    if (contextNeedsResume(audio)) await audio.resume();
    if (audio.state === "closed") return false;
    if (contextNeedsResume(audio)) await audio.resume();
    return audio.state === "running";
  } catch {
    return false;
  }
}

/**
 * Hay que llamarlo en touchend, clic o tecla. En iOS, touchstart no siempre
 * desbloquea el audio; por eso no se usa.
 */
export async function unlockAlertSound(): Promise<boolean> {
  setPlaybackSession();
  let unlocked = false;
  const el = getElement();
  if (el) {
    try {
      el.muted = false;
      el.volume = 0;
      el.currentTime = 0;
      const play = el.play();
      if (play) await play;
      el.pause();
      el.currentTime = 0;
      el.volume = 1;
      unlocked = true;
    } catch {
      try {
        el.pause();
        el.currentTime = 0;
        el.volume = 1;
      } catch {
        // El elemento puede no estar listo todavía.
      }
    }
  }
  const contextOk = await resumeContext();
  return unlocked || contextOk;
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

function playWebAudioFallback(): boolean {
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

function playHtmlAudio(el: HTMLAudioElement): boolean {
  try {
    setPlaybackSession();
    el.pause();
    el.muted = false;
    el.volume = 1;
    el.currentTime = 0;
    const play = el.play();
    if (play) {
      void play.catch(() => {
        playWebAudioFallback();
      });
    }
    lastPlayedAt = Date.now();
    return true;
  } catch {
    return playWebAudioFallback();
  }
}

export function playAlertSound(enabled: boolean, opts?: { force?: boolean; now?: number }): boolean {
  const now = opts?.now ?? Date.now();
  if (decideAlertSound({ enabled, now, lastPlayedAt, force: opts?.force }) !== "play") return false;
  setPlaybackSession();
  const el = getElement();
  if (el) return playHtmlAudio(el);
  return playWebAudioFallback();
}
