import { useEffect, useRef, useState } from "react";
import { ChevronDown, Languages, Loader2 } from "lucide-react";
import {
  setAutoTranslate,
  setComposerLanguage,
  setFanChoice,
  setTranslateMode,
  useAutoTranslate,
  useComposerLanguage,
  useFanChoice,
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
import { useFanLanguage, useTranslatorSupport } from "@/lib/use-translator";
import { anyTranslator } from "@/lib/translate-client";
import { checkServer, fanLanguageAuto, serverConfigured, translateTextAuto } from "@/lib/translate-client";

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
    <span role="status" className="inline-flex flex-wrap items-center gap-2 text-[11px] text-[#8a5a12]">
      {text}
    </span>
  );
}

/** Popover de la barra superior: idioma de destino y si se oculta el original. Se guardan solos. */
export function TranslateMenu() {
  const language = useComposerLanguage();
  const mode = useTranslateMode();
  const auto = useAutoTranslate();
  const fan = useFanChoice();
  const hideOriginal = mode === "replace";
  return (
    <div role="dialog" aria-label="Traducir mensajes de fans" className="absolute right-0 z-30 mt-1 w-72 rounded-xl border border-[#e6e8ee] bg-white p-4 text-[#1c2333] shadow-lg">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Traducir la conversación</p>
          <p className="text-xs text-[#6d7585]">Traduce todos los mensajes del fan</p>
        </div>
        <Switch label="Traducir la conversación" on={auto} onToggle={() => setAutoTranslate(!auto)} />
      </div>
      <p className="mt-4 text-sm font-semibold">Traducir mensajes de fans a</p>
      <select
        aria-label="Idioma de destino"
        value={language}
        onChange={(event) => { if (isTranslateLanguage(event.target.value)) setComposerLanguage(event.target.value); }}
        className="mt-2 block h-9 w-full rounded-lg border border-[#e6e8ee] bg-white px-2 text-sm"
      >
        {TRANSLATE_LANGUAGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <p className="mt-4 text-sm font-semibold">Lo que escribo se traduce a</p>
      <select
        aria-label="Idioma al que escribo a los fans"
        value={fan}
        onChange={(event) => setFanChoice(event.target.value)}
        className="mt-2 block h-9 w-full rounded-lg border border-[#e6e8ee] bg-white px-2 text-sm"
      >
        <option value="auto">El idioma del fan (detectado)</option>
        {TRANSLATE_LANGUAGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Ocultar texto original</p>
          <p className="text-xs text-[#6d7585]">Mostrar solo el texto traducido</p>
        </div>
        <Switch label="Ocultar texto original" on={hideOriginal} onToggle={() => setTranslateMode(hideOriginal ? "below" : "replace")} />
      </div>
    </div>
  );
}

function Switch({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${on ? "bg-[#00aff0]" : "bg-[#d5d9e0]"}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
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
  const [hint, setHint] = useState(false);
  useEffect(() => {
    if (!empty) setHint(false);
  }, [empty]);

  async function translate() {
    // El botón siempre se puede pulsar. Con el cuadro vacío no es un botón muerto: dice qué falta.
    if (empty) {
      setHint(true);
      setDone(null);
      setProblem(null);
      return;
    }
    setHint(false);
    setBusy(true);
    setProblem(null);
    setDone(null);
    setProgress(null);
    try {
      // Si la primera consulta al servidor falló, se vuelve a preguntar en este clic.
      if (serverConfigured() !== true) await checkServer();
      if (!anyTranslator()) {
        setProblem({ code: "unsupported", source: null, target: null });
        return;
      }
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
        setDone(`Traducido a ${languageLabel(to)}. Revísalo y envíalo cuando quieras.`);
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
      {!supported && serverConfigured() === false ? <p role="alert" className="rounded bg-[#fff6e5] px-2 py-1.5 text-[#8a5a12]">{translateNotice("unsupported")}</p> : null}
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">Idioma del fan
          <select aria-label="Lengua del fan" value={fanChoice} onChange={(event) => onFanChoice(event.target.value)} className="mt-1 block h-8 rounded border border-[#e6e8ee] px-2 text-sm text-[#1c2333]">
            <option value="auto">{detected ? `Detectado: ${languageLabel(detected)}` : "Detectar de sus mensajes"}</option>
            {TRANSLATE_LANGUAGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} className="rounded border border-[#e6e8ee] px-2 py-1 font-medium text-[#1c2333] disabled:opacity-50" onMouseDown={(event) => event.preventDefault()} onClick={() => void translate()}>
          {busy ? (progress != null ? `Descargando ${Math.round(progress * 100)} %` : "Traduciendo…") : target ? `Traducir mi mensaje a ${languageLabel(target)}` : "Traducir mi mensaje"}
        </button>
        {canUndo ? <button type="button" className="rounded border border-[#e6e8ee] px-2 py-1" onMouseDown={(event) => event.preventDefault()} onClick={onUndo}>Volver al original</button> : null}
      </div>
      {supported && !target && fanChoice === "auto" && !problem ? <p>Aún no sé el idioma del fan. Pulsa «Traducir mi mensaje» para detectarlo o elígelo en el selector.</p> : null}
      {hint ? <p role="status" className="text-[#6d7585]">Escribe tu mensaje en el cuadro y pulsa de nuevo: lo traduzco y lo dejo ahí para que lo revises antes de enviar.</p> : null}
      {done ? <p role="status" className="text-[#1a7f45]">{done}</p> : null}
      {problem ? <TranslateNotice code={problem.code} source={problem.source} target={problem.target} /> : null}
    </div>
  );
}
