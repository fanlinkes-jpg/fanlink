import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { enhanceCopy, enhanceStatus } from "@/lib/mass-enhance-api";
import { ENHANCE_CATEGORIES, ENHANCE_CLIENT_TIMEOUT_MS, ENHANCE_MAX_VARIANTS, enhanceClientError, isEnhanceCategory, withEnhanceTimeout, type EnhanceCategoryId, type EnhanceContext, type EnhanceLanguage } from "@/lib/mass/enhance";
import { TIER_ORDER, tierLabel } from "@/lib/mass-plan";
import type { MassPiece } from "@/lib/mass/wizard";

/** Lo que cada editor aporta del segmento. El precio, los medios y el PPV los saca el panel de la propia pieza. */
export type EnhanceBase = Omit<EnhanceContext, "tierPrices" | "ppv" | "mediaCount" | "customIncluded" | "customExcluded"> & { customIncluded?: number; customExcluded?: number };

const CATEGORY_KEY = "fanlink:ia:categoria";
const LANGUAGE_KEY = "fanlink:ia:idioma";

function remembered(): { category: EnhanceCategoryId | null; language: EnhanceLanguage } {
  if (typeof window === "undefined") return { category: null, language: "es" };
  try {
    const category = window.localStorage.getItem(CATEGORY_KEY);
    return { category: isEnhanceCategory(category) ? category : null, language: window.localStorage.getItem(LANGUAGE_KEY) === "en" ? "en" : "es" };
  } catch {
    return { category: null, language: "es" };
  }
}

function remember(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Sin almacenamiento: simplemente no se recuerda.
  }
}

// Una sola consulta por carga de página. Si falla se vuelve a probar la próxima vez que se abra un editor.
let statusPromise: Promise<boolean> | null = null;
function iaEnabled(): Promise<boolean> {
  statusPromise ??= enhanceStatus()
    .then((status) => status.enabled)
    .catch(() => {
      statusPromise = null;
      return false;
    });
  return statusPromise;
}

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; variants: string[]; scrubbed: boolean };

function withName(text: string) {
  return text.split(/(\{name\})/g).map((part, index) => (part === "{name}" ? <span key={index} className="rounded bg-primary/10 px-1 font-semibold text-primary">{part}</span> : <Fragment key={index}>{part}</Fragment>));
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * «Mejorar con IA»: categoría, botón y hasta 3 variantes con «Usar». No guarda ni envía nada: solo cambia el texto del editor.
 * Sin XAI_API_KEY en el servidor no se pinta nada. Atajos: Ctrl/⌘+Intro mejora; Alt+1, Alt+2 y Alt+3 usan la variante.
 */
export function EnhancePanel({ creatorId, piece, base, onApply }: { creatorId: string; piece: MassPiece; base: EnhanceBase; onApply: (body: string) => void }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [category, setCategory] = useState<EnhanceCategoryId | null>(() => remembered().category);
  const [language, setLanguage] = useState<EnhanceLanguage>(() => remembered().language);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [used, setUsed] = useState<{ note: string; variants: string[] } | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const turn = useRef(0);
  const latest = useRef({ piece, base, creatorId, category, language, state, onApply });
  latest.current = { piece, base, creatorId, category, language, state, onApply };

  useEffect(() => {
    let alive = true;
    void iaEnabled().then((value) => alive && setEnabled(value));
    return () => {
      alive = false;
      turn.current += 1;
    };
  }, []);

  const generate = useCallback(async (forced?: EnhanceCategoryId) => {
    const now = latest.current;
    const chosen = forced ?? now.category;
    if (!chosen || now.state.kind === "loading") return;
    const mine = ++turn.current;
    setUsed(null);
    setState({ kind: "loading" });
    const tierPrices = TIER_ORDER.flatMap((tier) => {
      const cents = now.piece.prices[tier];
      return typeof cents === "number" ? [{ label: tierLabel(tier), usd: cents / 100 }] : [];
    });
    try {
      const result = await withEnhanceTimeout(enhanceCopy({
        data: {
          creatorId: now.creatorId,
          category: chosen,
          draft: now.piece.body,
          variants: ENHANCE_MAX_VARIANTS,
          language: now.language,
          context: { ...now.base, customIncluded: now.base.customIncluded ?? 0, customExcluded: now.base.customExcluded ?? 0, tierPrices, ppv: now.piece.ppvVaultIds.length > 0, mediaCount: now.piece.vaultIds.length },
        },
      }), ENHANCE_CLIENT_TIMEOUT_MS);
      if (mine !== turn.current) return;
      setState(result.ok ? { kind: "ready", variants: result.variants, scrubbed: result.scrubbed } : { kind: "error", message: result.message });
    } catch (error) {
      if (mine !== turn.current) return;
      setState({ kind: "error", message: enhanceClientError(error) });
    }
  }, []);

  const chooseVariant = useCallback((index: number) => {
    const now = latest.current;
    if (now.state.kind !== "ready") return;
    const text = now.state.variants[index];
    if (text == null) return;
    setHistory((items) => (now.piece.body === text ? items : [...items, now.piece.body]));
    now.onApply(text);
    setUsed({ note: "Texto cambiado. Puedes seguir editándolo.", variants: now.state.variants });
    setState({ kind: "idle" });
  }, []);

  function undo() {
    if (!history.length) return;
    latest.current.onApply(history[history.length - 1]);
    setHistory((items) => items.slice(0, -1));
    setUsed((current) => (current ? { ...current, note: "Has vuelto al texto anterior." } : current));
  }

  function pick(id: EnhanceCategoryId) {
    setCategory(id);
    remember(CATEGORY_KEY, id);
    // Con variantes o un error a la vista, cambiar de categoría ya vuelve a generar: un clic menos.
    if (latest.current.state.kind === "ready" || latest.current.state.kind === "error") void generate(id);
  }

  useEffect(() => {
    const host = anchor.current?.parentElement;
    if (!host || !enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void generate();
      } else if (event.altKey && /^Digit[1-3]$/.test(event.code)) {
        event.preventDefault();
        chooseVariant(Number(event.code.slice(5)) - 1);
      }
    };
    host.addEventListener("keydown", onKey);
    return () => host.removeEventListener("keydown", onKey);
  }, [enabled, generate, chooseVariant]);

  if (!enabled) return <div ref={anchor} hidden />;

  const loading = state.kind === "loading";
  const mod = isMac() ? "⌘" : "Ctrl";
  const hasDraft = piece.body.trim().length > 0;

  return (
    <div ref={anchor} className="space-y-2" data-testid="mejorar-ia">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Categoría del mensaje">
        {ENHANCE_CATEGORIES.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={category === item.id}
            disabled={loading}
            onClick={() => pick(item.id)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-60 ${category === item.id ? "border-primary bg-primary text-white" : "border-line bg-white text-muted hover:border-primary/50"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="soft"
          type="button"
          disabled={loading || !category}
          onClick={() => void generate()}
          title={category ? `${mod} + Intro` : "Elige primero una categoría"}
          data-testid="mejorar-ia-boton"
        >
          {loading ? "Generando…" : "✨ Mejorar con IA"}
        </Button>
        <span className="text-xs text-muted" aria-live="polite">
          {loading ? "Esto tarda unos segundos." : !category ? "Elige una categoría." : hasDraft ? "Mejora lo que has escrito." : "Está vacío: te escribe uno desde cero."}
        </span>
        <span className="ml-auto flex gap-1 rounded-full bg-raised p-0.5" role="group" aria-label="Idioma">
          {(["es", "en"] as const).map((code) => (
            <button
              key={code}
              type="button"
              aria-pressed={language === code}
              disabled={loading}
              onClick={() => {
                setLanguage(code);
                remember(LANGUAGE_KEY, code);
              }}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${language === code ? "bg-white text-fg shadow" : "text-muted"}`}
            >
              {code === "es" ? "Español" : "English"}
            </button>
          ))}
        </span>
      </div>

      {loading ? (
        <div className="grid gap-2 md:grid-cols-3" aria-busy="true" data-testid="mejorar-ia-cargando">
          {Array.from({ length: ENHANCE_MAX_VARIANTS }, (_, index) => (
            <div key={index} className="space-y-2 rounded-[12px] border border-line bg-white p-3">
              <div className="h-3 w-5/6 animate-pulse rounded bg-raised" />
              <div className="h-3 w-full animate-pulse rounded bg-raised" />
              <div className="h-3 w-2/3 animate-pulse rounded bg-raised" />
            </div>
          ))}
        </div>
      ) : null}

      {state.kind === "error" ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-red-50 px-3 py-2 text-xs text-danger" data-testid="mejorar-ia-error">
          <span>{state.message}</span>
          <Button variant="ghost" type="button" className="px-3 py-1 text-xs" onClick={() => void generate()}>Reintentar</Button>
        </div>
      ) : null}

      {state.kind === "ready" ? (
        <div className="space-y-2" data-testid="mejorar-ia-variantes">
          <div className="grid gap-2 md:grid-cols-3">
            {state.variants.map((text, index) => (
              <div key={index} className="flex flex-col justify-between gap-2 rounded-[12px] border border-line bg-white p-3 shadow-sm">
                <p className="whitespace-pre-wrap break-words text-sm">{withName(text)}</p>
                <Button type="button" className="py-1.5 text-xs" onClick={() => chooseVariant(index)} title={`Alt + ${index + 1}`} data-testid="mejorar-ia-usar">
                  Usar{state.variants.length > 1 ? ` ${index + 1}` : ""}
                </Button>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted">
            {state.scrubbed ? "Se han quitado del borrador enlaces, correos, teléfonos o @usuarios antes de pedir las ideas. " : ""}
            Elige una y edítala si quieres. Revísala antes de guardar. Atajo: Alt + 1, 2 o 3.
          </p>
        </div>
      ) : null}

      {used ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-primary/5 px-3 py-2 text-xs" data-testid="mejorar-ia-usado">
          <span className="text-fg">{used.note}</span>
          {history.length ? <Button variant="ghost" type="button" className="px-3 py-1 text-xs" onClick={undo} data-testid="mejorar-ia-deshacer">Deshacer</Button> : null}
          <Button variant="ghost" type="button" className="px-3 py-1 text-xs" onClick={() => { setState({ kind: "ready", variants: used.variants, scrubbed: false }); setUsed(null); }}>Ver las otras ideas</Button>
        </div>
      ) : null}
    </div>
  );
}
