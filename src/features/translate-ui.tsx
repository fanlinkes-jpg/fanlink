import { useEffect, useRef, useState } from "react";
import { ChevronDown, Info, Languages, Loader2 } from "lucide-react";
import {
  setAutoTranslate,
  setComposerLanguage,
  setTranslateMode,
  useAutoTranslate,
  useComposerLanguage,
  useTranslateMode,
} from "@/lib/ui-prefs";
import {
  TRANSLATE_LANGUAGES,
  TranslateError,
  browserHost,
  downloadDetector,
  isTranslateLanguage,
  languageLabel,
  translateNotice,
  type TranslateErrorCode,
} from "@/lib/translator";
import { useFanLanguage, useTranslatorStatus, useTranslatorSupport } from "@/lib/use-translator";
import { fanLanguageAuto, serverConfigured, translateTextAuto } from "@/lib/translate-client";

/** Spinner pequeño de un mensaje mientras se traduce o se descarga el modelo la primera vez. */
export function TranslateSpinner({ progress }: { progress: number | null }) {
  return (
    <span role="status" aria-label="Traduciendo" className="inline-flex items-center gap-1 text-[#6d7585]">
      <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
      {progress != null && progress > 0 && progress < 1 ? <span>{Math.round(progress * 100)} %</span> : null}
    </span>
  );
}

/** Aviso de un fallo de traducción. */
export function TranslateNotice({ code, source, target }: { code: TranslateErrorCode; source: string | null; target: string | null }) {
  const text = translateNotice(code, source, target);
  if (!text) return null;
  return (
    <span role="status" className="inline-flex max-w-full items-start gap-1.5 rounded-xl bg-[#f3f6ff] px-2.5 py-1 text-left text-[12px] leading-snug text-[#3b4a6b] ring-1 ring-inset ring-[#dbe4ff]">
      <Info className="mt-px h-3.5 w-3.5 shrink-0 text-[#3b6cff]" aria-hidden />
      <span className="min-w-0">{text}</span>
    </span>
  );
}

/** Popover de la barra superior: idioma de destino y si se oculta el original. Se guardan solos. */
export function TranslateMenu() {
  const language = useComposerLanguage();
  const mode = useTranslateMode();
  const hideOriginal = mode === "replace";
  return (
    <div role="dialog" aria-label="Traducir mensajes de fans" className="absolute right-0 z-30 mt-1 w-72 rounded-xl border border-[#e6e8ee] bg-white p-4 text-[#1c2333] shadow-lg">
      <p className="text-sm font-semibold">Traducir mensajes de fans a</p>
      <select
        aria-label="Idioma de destino"
        value={language}
        onChange={(event) => { if (isTranslateLanguage(event.target.value)) setComposerLanguage(event.target.value); }}
        className="mt-2 block h-9 w-full rounded-lg border border-[#e6e8ee] bg-white px-2 text-sm"
      >
        {TRANSLATE_LANGUAGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Ocultar texto original</p>
          <p className="text-xs text-[#6d7585]">Mostrar solo el texto traducido</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={hideOriginal}
          aria-label="Ocultar texto original"
          onClick={() => setTranslateMode(hideOriginal ? "below" : "replace")}
          className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${hideOriginal ? "bg-[#00aff0]" : "bg-[#d5d9e0]"}`}
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${hideOriginal ? "left-[18px]" : "left-0.5"}`} />
        </button>
      </div>
    </div>
  );
}

/**
 * Un solo control en la barra superior, como en Infloww: botón partido. El icono de traducir activa o
 * desactiva la traducción automática (fondo blanco si está activa) y la flecha abre el popover.
 */
export function TranslateControl() {
  const auto = useAutoTranslate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className="relative" ref={box}>
      <div className="flex h-8 overflow-hidden rounded-lg border border-line bg-raised">
        <button
          type="button"
          role="switch"
          aria-checked={auto}
          aria-label="Traducción automática"
          title="Traducción automática"
          onClick={() => setAutoTranslate(!auto)}
          className={`grid w-8 place-items-center ${auto ? "bg-white text-fg shadow-[0_2px_8px_rgba(15,23,42,0.12)]" : "text-muted"}`}
        >
          <Languages className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Ajustes de traducción"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className={`grid w-6 place-items-center border-l border-line ${open ? "bg-white text-fg" : "text-muted"}`}
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
      </div>
      {open ? <TranslateMenu /> : null}
    </div>
  );
}

/** Icono de traducir de un mensaje del fan. */
export function MessageTranslateButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Traducir mensaje"
      aria-pressed={active}
      title={active ? "Ocultar traducción" : "Traducir"}
      onClick={onClick}
      className={`inline-grid h-6 w-6 place-items-center rounded-full ${active ? "bg-[#e7f3ff] text-[#2456c7]" : "text-[#8b909a] hover:bg-[#f1f3f7]"}`}
    >
      <Languages className="h-3.5 w-3.5" />
    </button>
  );
}

/** Panel Translation del compositor: traduce lo que escribe el chatter al idioma del fan. Nunca envía. */
export function ComposerTranslationPanel({
  draft,
  fanTexts,
  fanChoice,
  onFanChoice,
  onTranslated,
  canUndo,
  onUndo,
}: {
  draft: string;
  fanTexts: readonly string[];
  fanChoice: string;
  onFanChoice: (value: string) => void;
  onTranslated: (text: string, original: string) => void;
  canUndo: boolean;
  onUndo: () => void;
}) {
  const own = useComposerLanguage();
  const supported = useTranslatorSupport();
  const status = useTranslatorStatus();
  const detected = useFanLanguage(fanTexts, supported && fanChoice === "auto");
  // Idioma que encontró el clic en «Traducir mi mensaje» cuando la detección automática aún no tenía.
  const fanKey = JSON.stringify(fanTexts.slice(-6));
  const [clicked, setClicked] = useState<{ key: string; language: string } | null>(null);
  const target = fanChoice === "auto" ? detected ?? (clicked?.key === fanKey ? clicked.language : null) : fanChoice;
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [problem, setProblem] = useState<{ code: TranslateErrorCode; source: string | null; target: string | null } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const empty = draft.trim() === "";

  async function translate() {
    if (empty) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    setProgress(null);
    try {
      let to = target;
      if (!to) {
        // CDF-51: sin idioma del fan el botón estaba desactivado y no hacía nada. El clic es el gesto que
        // Chrome pide para bajar el detector: se baja aquí y se vuelve a mirar en los mensajes del fan.
        if (serverConfigured() !== true) await downloadDetector(browserHost(), setProgress).catch(() => false);
        to = await fanLanguageAuto(fanTexts);
        if (!to) {
          setProblem({ code: "detect-failed", source: null, target: null });
          return;
        }
        setClicked({ key: fanKey, language: to });
      }
      const result = await translateTextAuto(draft, { source: null, fallbackSource: own, target: to, gesture: true, onProgress: setProgress });
      if (result.same) {
        setDone(`El texto ya está en ${languageLabel(to)}.`);
      } else {
        onTranslated(result.text, draft);
        setDone(`Traducido de ${languageLabel(result.source)} a ${languageLabel(to)}.`);
      }
    } catch (error) {
      const code = error instanceof TranslateError ? error.code : "failed";
      setProblem({ code, source: error instanceof TranslateError ? error.source : null, target: error instanceof TranslateError ? error.target : target ?? null });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <div className="space-y-2 text-xs text-[#6d7585]">
      {status === "unavailable" ? (
        <div role="status" className="flex items-start gap-2.5 rounded-xl border border-[#dbe4ff] bg-[#f5f8ff] px-3 py-2.5 text-[13px] leading-snug text-[#3b4a6b]">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white text-[#3b6cff] shadow-[0_1px_2px_rgba(29,36,51,0.08)]"><Languages className="h-3.5 w-3.5" aria-hidden /></span>
          <div className="min-w-0">
            <p className="font-display text-[13px] font-semibold text-[#1c2333]">Traducción no disponible</p>
            <p>{translateNotice("unsupported")}</p>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">Idioma del fan
          <select aria-label="Lengua del fan" value={fanChoice} onChange={(event) => onFanChoice(event.target.value)} className="mt-1 block h-8 rounded border border-[#e6e8ee] px-2 text-sm text-[#1c2333]">
            <option value="auto">{detected ? `Detectado: ${languageLabel(detected)}` : "Detectar de sus mensajes"}</option>
            {TRANSLATE_LANGUAGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!supported || busy || empty} className="rounded border border-[#e6e8ee] px-2 py-1 font-medium text-[#1c2333] disabled:opacity-50" onMouseDown={(event) => event.preventDefault()} onClick={() => void translate()}>
          {busy ? (progress != null ? `Descargando ${Math.round(progress * 100)} %` : "Traduciendo…") : target ? `Traducir mi mensaje a ${languageLabel(target)}` : "Traducir mi mensaje"}
        </button>
        {canUndo ? <button type="button" className="rounded border border-[#e6e8ee] px-2 py-1" onMouseDown={(event) => event.preventDefault()} onClick={onUndo}>Volver al original</button> : null}
      </div>
      {supported && !target && fanChoice === "auto" && !problem ? <p>Aún no sé el idioma del fan. Pulsa «Traducir mi mensaje» para detectarlo o elígelo en el selector.</p> : null}
      {done ? <p role="status" className="text-[#1a7f45]">{done}</p> : null}
      {problem ? <TranslateNotice code={problem.code} source={problem.source} target={problem.target} /> : null}
    </div>
  );
}
