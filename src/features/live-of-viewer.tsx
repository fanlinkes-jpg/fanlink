import { useEffect, useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { ComingSoonPage } from "@/features/coming-soon-page";
import { createMoveThrottle, type MoveThrottle } from "@/lib/move-throttle";
import { containedCanvasPoint } from "@/lib/live-pointer";
import { paintFrameOnCanvas } from "@/lib/frame-canvas";
import { openLiveView } from "@/lib/of-sessions";

type LiveStatus = { type: "status"; role: "control" | "view"; send: boolean };

export function LiveOfViewer({ creatorId, section, page = null }: { creatorId: string; section: "notifications"; page?: string | null }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const statusRef = useRef<LiveStatus | null>(null);
  const [message, setMessage] = useState("Preparando el navegador…");
  const [notice, setNotice] = useState("");
  const [ready, setReady] = useState(false);
  const [full, setFull] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let generation = 0;
    let closedByServer = false;
    // Fallos seguidos sin ver un fotograma. Cada reinicio del servidor empieza de cero: solo un
    // fotograma pintado demuestra que la conexión funciona (no basta con abrir el socket).
    let failures = 0;
    const logical = { current: null as { width: number; height: number } | null };
    const paint = {
      busy: false,
      pending: null as ArrayBuffer | null,
      draw: async function draw(data: ArrayBuffer): Promise<void> {
        paint.busy = true;
        try {
          const bitmap = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
          const canvas = canvasRef.current;
          if (canvas && !cancelled) {
            // Buffer estable (2x del viewport): el 1x se escala y la captura nítida va nativa. Sin vaciar el canvas al alternar.
            logical.current = paintFrameOnCanvas(canvas, bitmap, logical.current);
            if (!readyOnce.current) {
              readyOnce.current = true;
              failures = 0;
              setReady(true);
              setMessage((current) => (openingMessage(current) ? "" : current));
            }
          }
          bitmap.close();
        } catch {
          // Un JPEG a medias no se pinta.
        }
        paint.busy = false;
        const next = paint.pending;
        paint.pending = null;
        if (next) void draw(next);
      },
    };
    const readyOnce = { current: false };

    const disconnect = () => {
      socket?.close();
      socket = null;
      socketRef.current = null;
    };

    const retryLater = (): boolean => {
      if (failures >= 5) return false;
      failures += 1;
      // 0,8 s, 1,6 s, 2,4 s… (12 s en total): da tiempo a un reinicio del servidor.
      reconnectTimer = setTimeout(() => void start(), 800 * failures);
      return true;
    };

    const start = async () => {
      const gen = ++generation;
      closedByServer = false;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      disconnect();
      if (cancelled) return;
      readyOnce.current = false;
      setReady(false);
      setNotice("");
      setMessage("Preparando el navegador…");
      const result = await openLiveView({ data: { creatorId, section, page } }).catch(() => ({
        ok: false as const,
        ticket: null,
        reason: "No se ha podido abrir la vista nativa.",
      }));
      if (cancelled || gen !== generation) return;
      if (!result.ok || !result.ticket) {
        if (retryLater()) {
          setMessage("Reconectando…");
          return;
        }
        setMessage(explainLiveReason(result.reason));
        return;
      }
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${protocol}//${window.location.host}/api/live-view`);
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;
      socket.addEventListener("open", () => {
        if (cancelled || gen !== generation || !socket) return;
        socket.send(JSON.stringify({ type: "auth", ticket: result.ticket }));
        publishSize();
      });
      socket.addEventListener("message", (event) => {
        if (cancelled || gen !== generation) return;
        if (typeof event.data === "string") {
          try {
            const payload = JSON.parse(event.data) as { type?: string; reason?: string; name?: string; role?: "control" | "view"; send?: boolean };
            if (payload.type === "bye") {
              closedByServer = true;
              setReady(false);
              setMessage(payload.reason || "La vista nativa se ha cerrado.");
              return;
            }
            if (payload.type === "phase" && !readyOnce.current) {
              setMessage(phaseMessage(payload.name));
              return;
            }
            if (payload.type === "notice") {
              const text = payload.reason?.trim() || "";
              setNotice(text);
              if (!readyOnce.current && text.startsWith("Preparando")) setMessage(text);
              return;
            }
            if (payload.type === "status" && payload.role) {
              statusRef.current = { type: "status", role: payload.role, send: Boolean(payload.send) };
            }
          } catch {
            // Un estado irreconocible no se enseña ni se registra.
          }
          return;
        }
        if (!(event.data instanceof ArrayBuffer)) return;
        const buffer = event.data;
        if (paint.busy) {
          paint.pending = buffer;
          return;
        }
        void paint.draw(buffer);
      });
      socket.addEventListener("close", () => {
        if (cancelled || gen !== generation) return;
        setReady(false);
        if (closedByServer) return;
        if (retryLater()) {
          setMessage((current) => current || "Reconectando…");
          return;
        }
        setMessage((current) => current || "La conexión con la vista nativa se ha cerrado.");
      });
    };

    const box = boxRef.current;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const publishSize = () => {
      if (!box || !socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) return;
      // Se mide el canvas, no la caja: así el viewport coincide con el área visible y el
      // fotograma se pinta 1:1 en CSS (sin reescalado fraccionario que emborrona el texto).
      const area = canvasRef.current ?? box;
      const width = Math.floor(area.clientWidth);
      const height = Math.floor(area.clientHeight);
      if (width < 320 || height < 240) return;
      socketRef.current.send(JSON.stringify({ type: "resize", width, height }));
    };
    const scheduleSize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(publishSize, 120);
    };
    const observer = box ? new ResizeObserver(() => scheduleSize()) : null;
    if (box && observer) observer.observe(box);
    if (canvasRef.current && observer) observer.observe(canvasRef.current);
    void start().then(() => publishSize());
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      observer?.disconnect();
      disconnect();
    };
  }, [creatorId, section, page]);

  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement === boxRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const rawSend = (payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload));
  };
  const throttleRef = useRef<MoveThrottle | null>(null);
  if (!throttleRef.current) throttleRef.current = createMoveThrottle((payload) => rawSend(payload));
  useEffect(() => () => throttleRef.current?.cancel(), []);
  const sendInput = (payload: Record<string, unknown>) => throttleRef.current?.send(payload);
  const sendMove = (payload: Record<string, unknown>) => throttleRef.current?.move(payload);

  const point = (event: MouseEvent<HTMLCanvasElement> | WheelEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    return containedCanvasPoint(
      event.nativeEvent.offsetX,
      event.nativeEvent.offsetY,
      { width: canvas.clientWidth, height: canvas.clientHeight },
      { width: canvas.width, height: canvas.height },
    );
  };

  const solving = notice.length > 0;
  const canType = solving || statusRef.current?.role !== "view";

  const toggleFull = () => {
    const node = boxRef.current;
    if (!node) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void node.requestFullscreen();
  };

  if (!ready && message && !openingMessage(message)) {
    return <ComingSoonPage title="Operaciones" hint={message} />;
  }

  return (
    <div ref={boxRef} className="relative flex min-h-0 flex-1 flex-col bg-[#0c100f]">
      <div className="absolute top-2 right-2 z-10 flex gap-2">
        <button
          type="button"
          onClick={toggleFull}
          className="rounded-md bg-black/60 px-2 py-1 text-xs text-white hover:bg-black/80"
        >
          {full ? "Salir" : "Pantalla completa"}
        </button>
      </div>
      {notice ? (
        <p className="shrink-0 border-b border-amber-500/40 bg-amber-950/90 px-4 py-3 text-sm text-amber-100" role="alert">
          {notice}
        </p>
      ) : message ? (
        <p className="shrink-0 px-4 py-2 text-sm text-white/80">{message}</p>
      ) : null}
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="Página de OnlyFans"
        className="min-h-0 w-full flex-1 cursor-default bg-black object-contain outline-none"
        onMouseDown={(event) => {
          event.preventDefault();
          event.currentTarget.focus();
          sendInput({ type: "mouse", action: "down", button: "left", ...point(event) });
        }}
        onMouseUp={(event) => sendInput({ type: "mouse", action: "up", button: "left", ...point(event) })}
        onMouseMove={(event) => {
          if (event.buttons === 0) {
            sendMove({ type: "mouse", action: "move", ...point(event) });
            return;
          }
          sendMove({ type: "mouse", action: "move", button: "left", ...point(event) });
        }}
        onWheel={(event) => {
          event.preventDefault();
          sendInput({ type: "wheel", deltaX: event.deltaX, deltaY: event.deltaY, ...point(event) });
        }}
        onKeyDown={(event) => {
          if (!canType) return;
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          sendInput({ type: "key", key: event.key, code: event.code, down: true });
        }}
        onKeyUp={(event) => {
          if (!canType) return;
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          sendInput({ type: "key", key: event.key, code: event.code, down: false });
        }}
      />
    </div>
  );
}

function openingMessage(text: string): boolean {
  return text.startsWith("Preparando") || text.startsWith("Reconectando") || text.startsWith("Esperando") || text.startsWith("Cargando");
}

function phaseMessage(name: string | undefined): string {
  if (name === "perfil") return "Esperando el perfil…";
  if (name === "carga") return "Cargando la página…";
  if (name === "listo") return "";
  return "Preparando el navegador…";
}

function explainLiveReason(reason: string | null | undefined): string {
  if (!reason || reason === "Vista en directo desactivada") {
    return "La vista nativa está apagada. Activa FANLINK_LIVE_VIEW_ENABLED para ver la página real de OnlyFans.";
  }
  if (reason === "Esta cuenta no tiene sesión guardada.") {
    return "Esta creadora no tiene sesión guardada. Conéctala antes de abrir la vista.";
  }
  return reason;
}
