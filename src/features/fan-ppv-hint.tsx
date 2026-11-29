import { useEffect, useState } from "react";
import { loadFanPpv } from "@/lib/smart-lists-api";
import { dollars, type PpvSuggestion } from "@/lib/ppv-suggest";

/** PPV sugerido para este fan con lo que ha pagado de verdad. Sin compras: «Sin datos». */
export function FanPpvHint({ creatorId, fanKey, onUse }: { creatorId: string; fanKey: string | null; onUse: (cents: number) => void }) {
  const [state, setState] = useState<{ key: string; suggestion: PpvSuggestion | null } | null>(null);
  const key = fanKey ? `${creatorId}:${fanKey}` : null;

  useEffect(() => {
    if (!fanKey || !key) return;
    let alive = true;
    loadFanPpv({ data: { creatorId, fanKey } })
      .then((result) => alive && setState({ key, suggestion: result.suggestion }))
      .catch(() => alive && setState({ key, suggestion: null }));
    return () => {
      alive = false;
    };
  }, [creatorId, fanKey, key]);

  if (!key || state?.key !== key) return null;
  const s = state.suggestion;
  return (
    <p className="mb-1 flex flex-wrap items-center gap-2 text-xs text-[#4b5565]" data-testid="fan-ppv-hint">
      {s ? (
        <>
          <span>PPV sugerido <strong>{dollars(s.cents)}</strong> · máx. {dollars(s.maxCents)} · media {dollars(s.meanCents)} ({s.sample} {s.sample === 1 ? "compra" : "compras"})</span>
          <button type="button" className="text-[#2456c7] underline" onClick={() => onUse(s.cents)}>Usar</button>
        </>
      ) : (
        <span>PPV sugerido: Sin datos</span>
      )}
    </p>
  );
}
