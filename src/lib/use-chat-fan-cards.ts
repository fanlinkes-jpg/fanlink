import { useCallback, useEffect, useRef, useState } from "react";
import { listChatFanCards } from "@/lib/of-sessions";
import { sessionErrorText } from "@/lib/use-creator-sessions";
import { fanThreadsForCards, isLatestFanCardRequest, type ChatFanCard } from "@/lib/chat-fan-cards";

/** Pide solo los hilos visibles. Si la lista no cambia, la petición sigue siendo esa lista. */
export function useChatFanCards(threads: ReadonlyArray<{ creatorId: string; fanKey: string | null }>) {
  const [fans, setFans] = useState<ChatFanCard[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** Ya contestó la primera lectura de fichas (bien o mal). */
  const [loaded, setLoaded] = useState(false);
  const requested = fanThreadsForCards(threads);
  const signature = requested.map((thread) => `${thread.creatorId}\u001f${thread.fanKey}`).join("\u001e");
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const ticket = ++request.current;
    if (!signature) {
      if (isLatestFanCardRequest(ticket, request.current)) {
        setFans([]);
        setError(null);
        setLoaded(true);
      }
      return;
    }
    const current = signature.split("\u001e").flatMap((item) => {
      const [creatorId, fanKey] = item.split("\u001f");
      if (!creatorId || !fanKey) return [];
      return [{ creatorId, fanKey }];
    });
    try {
      const result = await listChatFanCards({ data: { threads: current } });
      if (!isLatestFanCardRequest(ticket, request.current)) return;
      setFans(result.fans);
      setError(null);
    } catch (err) {
      if (!isLatestFanCardRequest(ticket, request.current)) return;
      setError(sessionErrorText(err));
    } finally {
      if (isLatestFanCardRequest(ticket, request.current)) setLoaded(true);
    }
  }, [signature]);

  useEffect(() => {
    void refresh();
    if (!signature) return;
    // Con la app en segundo plano (iPhone) no se sigue pidiendo; al volver se refresca al momento.
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void refresh();
    }, 15_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, signature]);

  return { fans, error, refresh, loaded };
}
