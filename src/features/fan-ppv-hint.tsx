import { useEffect, useState } from "react";
import { loadFanPpv } from "@/lib/smart-lists-api";
import { dollars, type PpvOrigin, type PpvSuggestion } from "@/lib/ppv-suggest";

type State = { key: string; suggestion: PpvSuggestion | null; origin: PpvOrigin | null; segment: string | null };

/** Lee el PPV sugerido: compras del fan, si no las de su segmento y si no las de la creadora. */
export function useFanPpv(creatorId: string | null, fanKey: string | null): State | null {
  const [state, setState] = useState<State | null>(null);
  const key = creatorId && fanKey ? `${creatorId}:${fanKey}` : null;

  useEffect(() => {
    if (!creatorId || !fanKey || !key) return;
    let alive = true;
    loadFanPpv({ data: { creatorId, fanKey } })
      .then((result) => alive && setState({ key, suggestion: result.suggestion, origin: result.origin, segment: result.segment }))
      .catch(() => alive && setState({ key, suggestion: null, origin: null, segment: null }));
    return () => {
      alive = false;
    };
  }, [creatorId, fanKey, key]);

  return key && state?.key === key ? state : null;
}

export function ppvOriginLabel(state: Pick<State, "origin" | "segment">): string {
  if (state.origin === "fan") return "según sus compras";
  if (state.origin === "segmento") return `según su segmento${state.segment ? ` ${state.segment}` : ""}`;
  return "según la creadora";
}

/**
 * PPV sugerido con compras reales. Sin ninguna (ni del fan, ni de su segmento, ni de la creadora): «Sin compras todavía».
 * `onUse` pone el botón «Usar» (en la ficha solo se informa).
 */
export function FanPpvHint({ creatorId, fanKey, onUse }: { creatorId: string | null; fanKey: string | null; onUse?: (cents: number) => void }) {
  const state = useFanPpv(creatorId, fanKey);
  if (!creatorId || !fanKey) return <p className="text-sm text-[#6d7585]">Sin datos</p>;
  if (!state) return <p className="text-sm text-[#6d7585]">Cargando…</p>;
  const s = state.suggestion;
  if (!s) {
    return (
      <p className="text-sm text-[#6d7585]" data-testid="fan-ppv-hint" title="Ni este fan, ni su segmento, ni la creadora tienen PPV pagados guardados">
        Sin compras todavía
      </p>
    );
  }
  return (
    <div className="space-y-1 text-sm" data-testid="fan-ppv-hint">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong>{dollars(s.cents)}</strong>
          <span className="ml-1 text-[11px] text-[#6d7585]" data-testid="fan-ppv-origin">{ppvOriginLabel(state)}</span>
        </span>
        {onUse ? <button type="button" className="text-xs text-[#2456c7] underline" onClick={() => onUse(s.cents)}>Usar</button> : null}
      </div>
      <p className="text-xs text-[#6d7585]">máx. {dollars(s.maxCents)} · media {dollars(s.meanCents)} ({s.sample} {s.sample === 1 ? "compra" : "compras"})</p>
    </div>
  );
}
