import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Languages, Loader2, X } from "lucide-react";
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
    <div role="dialog" aria-label="Traducir mensajes de fans" className="absolute right-0 z-30 mt-1 w-72 rounded-xl max-md:fixed max-md:inset-x-2 max-md:top-[76px] max-md:mt-0 max-md:max-h-[calc(100dvh-140px)] max-md:w-auto max-md:overflow-y-auto border border-[#e6e8ee] bg-white p-4 text-[#1c2333] shadow-lg">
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

/** Pausa antes de traducir lo que se escribe, para no pedir una traducción por cada tecla. */
export const COMPOSER_TRANSLATE_DEBOUNCE_MS = 500;

type LiveTranslation =
  | { status: "loading"; text: string | null }
  | { status: "done"; text: string; draft: string }
  | { status: "same"; language: string }
  | { status: "error"; code: TranslateErrorCode; source: string | null; target: string | null };

/**
 * Traducción en vivo del cuadro de escribir, como en Infloww: recuadro con la traducción y chips debajo.
 * Nunca envía sola: «Enviar traducción» pasa el texto traducido por el mismo camino de envío y el botón
 * Enviar normal sigue enviando el original. Si falla, solo avisa; el original se puede enviar igual.
 */
export function ComposerTranslation({
  draft,
  fanTexts,
  fanChoice,
  onFanChoice,
  onUse,
  onSend,
  sendBlocked,
  canUndo,
  onUndo,
}: {
  draft: string;
  fanTexts: readonly string[];
  fanChoice: string;
  onFanChoice: (value: string) => void;
  onUse: (text: string, original: string) => void;
  onSend: (text: string) => void;
  sendBlocked: string | null;
  canUndo: boolean;
  onUndo: () => void;
}) {
  const own = useComposerLanguage();
  const supported = useTranslatorSupport();
  const detected = useFanLanguage(fanTexts, supported);
  const target = fanChoice === "auto" ? detected : fanChoice;
  const fanKey = JSON.stringify(fanTexts.slice(-6));
  const [hidden, setHidden] = useState(false);
  const [live, setLive] = useState<LiveTranslation>({ status: "loading", text: null });
  const sent = useRef(false);
  const text = draft.trim();

  useEffect(() => {
    sent.current = false;
    if (hidden || !supported || text === "") return;
    let stop = false;
    setLive((current) => ({ status: "loading", text: current.status === "done" ? current.text : null }));
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const to = target ?? (await fanLanguageAuto(fanTexts));
          if (stop) return;
          if (!to) {
            setLive({ status: "error", code: "detect-failed", source: null, target: null });
            return;
          }
          const result = await translateTextAuto(text, { source: null, fallbackSource: own, target: to, gesture: false });
          if (stop) return;
          setLive(result.same ? { status: "same", language: to } : { status: "done", text: result.text, draft: text });
        } catch (error) {
          if (stop) return;
          const code = error instanceof TranslateError ? error.code : "failed";
          setLive({ status: "error", code, source: error instanceof TranslateError ? error.source : null, target: error instanceof TranslateError ? error.target : target ?? null });
        }
      })();
    }, COMPOSER_TRANSLATE_DEBOUNCE_MS);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, target, fanKey, hidden, supported]);

  if (hidden) {
    return canUndo ? (
      <div className="mt-2 flex">
        <button type="button" className="h-10 rounded-full bg-[#eceff3] px-4 text-sm font-medium text-[#1c2333]" onMouseDown={(event) => event.preventDefault()} onClick={onUndo}>Volver al original</button>
      </div>
    ) : null;
  }

  const ready = live.status === "done" && live.draft === text ? live : null;
  const send = () => {
    if (!ready || sent.current || sendBlocked) return;
    sent.current = true;
    onSend(ready.text);
  };
  return (
    <div data-composer-translation className="mt-2 space-y-2">
      <div role="status" aria-live="polite" className="rounded-xl bg-[#f3f5f9] px-3 py-2 text-sm leading-relaxed text-[#1c2333] max-md:text-base">
        {!supported ? <span className="text-[#8a5a12]">{translateNotice("unsupported")}</span> : null}
        {supported && live.status === "loading" && live.text == null ? <span className="inline-flex items-center gap-1.5 text-[#6d7585]"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Traduciendo…</span> : null}
        {supported && live.status === "loading" && live.text != null ? <span className="whitespace-pre-wrap break-words opacity-60" data-translation-text>{live.text}</span> : null}
        {supported && live.status === "done" ? <span className="whitespace-pre-wrap break-words" data-translation-text>{live.text}</span> : null}
        {supported && live.status === "same" ? <span className="text-[#6d7585]">El texto ya está en {languageLabel(live.language)}.</span> : null}
        {supported && live.status === "error" ? <TranslateNotice code={live.code} source={live.source} target={live.target} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!ready || sendBlocked != null} title={sendBlocked ?? undefined} className="h-10 rounded-full bg-[#3b6cff] px-4 text-sm font-semibold text-white disabled:opacity-50" onMouseDown={(event) => event.preventDefault()} onClick={send}>Enviar traducción</button>
        <button type="button" disabled={!ready} className="h-10 rounded-full bg-[#e7f0ff] px-4 text-sm font-semibold text-[#2456c7] disabled:opacity-50" onMouseDown={(event) => event.preventDefault()} onClick={() => { if (ready) { onUse(ready.text, draft); setHidden(true); } }}>Usar traducción</button>
        <LanguageChip target={target} detected={detected} choice={fanChoice} onChoice={onFanChoice} />
        <button type="button" aria-label="Ocultar traducción" title="Ocultar traducción" className="ml-auto grid h-10 w-10 place-items-center rounded-full bg-[#eceff3] text-[#6d7585] hover:bg-[#e2e6ec]" onMouseDown={(event) => event.preventDefault()} onClick={() => setHidden(true)}><X className="h-4 w-4" aria-hidden /></button>
      </div>
    </div>
  );
}

/** Chip gris con el idioma de destino y «›»: abre una lista pequeña anclada al chip, con el idioma detectado del fan por defecto. */
function LanguageChip({ target, detected, choice, onChoice }: { target: string | null; detected: string | null; choice: string; onChoice: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  function toggle() {
    if (!open && box.current) setAlignRight(box.current.getBoundingClientRect().left + 208 > window.innerWidth - 8);
    setOpen((value) => !value);
  }
  const options = [
    ...(detected ? [{ id: "auto", label: `Detectado: ${languageLabel(detected)}` }] : []),
    ...TRANSLATE_LANGUAGES.map((item) => ({ id: item.id, label: item.label })),
  ];
  const selected = choice === "auto" && detected ? "auto" : choice === "auto" ? null : choice;
  return (
    <div className="relative" ref={box}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label="Idioma de destino de la traducción" className="inline-flex h-10 items-center gap-1 rounded-full bg-[#eceff3] px-4 text-sm font-medium text-[#1c2333]" onMouseDown={(event) => event.preventDefault()} onClick={toggle}>
        {target ? languageLabel(target) : "Idioma"}<ChevronRight className="h-4 w-4 text-[#6d7585]" aria-hidden />
      </button>
      {open ? (
        <div role="menu" aria-label="Idioma de la traducción" className={`absolute bottom-full z-30 mb-2 max-h-60 w-52 overflow-y-auto rounded-xl border border-[#e6e8ee] bg-white p-1 text-sm shadow-lg ${alignRight ? "right-0" : "left-0"}`}>
          {options.map((item) => (
            <button key={item.id} type="button" role="menuitemradio" aria-checked={selected === item.id} className={`flex min-h-10 w-full items-center rounded-lg px-3 text-left hover:bg-[#f3f5f9] ${selected === item.id ? "bg-[#e7f0ff] font-semibold text-[#2456c7]" : "text-[#1c2333]"}`} onMouseDown={(event) => event.preventDefault()} onClick={() => { onChoice(item.id); setOpen(false); }}>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
