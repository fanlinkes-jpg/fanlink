import { useEffect, useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { createMoveThrottle, type MoveThrottle } from "@/lib/move-throttle";
import { containedCanvasPoint } from "@/lib/live-pointer";
import { paintFrameOnCanvas } from "@/lib/frame-canvas";
import { classifyKey, textFromComposition, textFromInput } from "@/lib/login-keys";
import { openLoginView } from "@/lib/of-sessions";

/**
 * Login de OnlyFans embebido en la ficha Conectar: la pestaña de login del
 * Chrome del servidor se ve aquí y responde al ratón y al teclado (captcha y
 * doble factor incluidos). No abre ventanas ni pestañas en este navegador.
 * Cuando el servidor da el login por terminado, la vista se cierra sola.
 */
export function LoginView({ creatorId, onClosed }: { creatorId: string; onClosed: (reason: "done" | "error", message?: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const keysRef = useRef<HTMLTextAreaElement | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const closedRef = useRef(onClosed);
  closedRef.current = onClosed;
  const [message, setMessage] = useState("Cargando OnlyFans…");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let finished = false;
    let socket: WebSocket | null = null;
    const finish = (reason: "done" | "error", text?: string) => {
      if (finished || cancelled) return;
      finished = true;
      closedRef.current(reason, text);
    };
    const logical = { current: null as { width: number; height: number } | null };
    const paint = {
      busy: false,
      pending: null as ArrayBuffer | null,
      async draw(data: ArrayBuffer): Promise<void> {
        paint.busy = true;
        try {
          const bitmap = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
          const canvas = canvasRef.current;
          if (canvas && !cancelled) {
            // Buffer estable (2x del viewport): el 1x se escala y la captura nítida va nativa. Sin vaciar el canvas al alternar.
            logical.current = paintFrameOnCanvas(canvas, bitmap, logical.current);
            setReady(true);
          }
          bitmap.close();
        } catch {
          // Un JPEG a medias no se pinta.
        }
        paint.busy = false;
        const next = paint.pending;
        paint.pending = null;
        if (next) void paint.draw(next);
      },
    };

    const start = async (attempt: number) => {
      const result = await openLoginView({ data: { creatorId } }).catch(() => ({
        ok: false as const,
        ticket: null,
        reason: "No se ha podido abrir OnlyFans aquí.",
      }));
      if (cancelled) return;
      if (!result.ok || !result.ticket) {
        // Justo después de pulsar, el login puede tardar un instante en registrarse.
        if (attempt < 5) {
          setTimeout(() => void start(attempt + 1), 800);
          return;
        }
        finish("error", result.reason ?? undefined);
        return;
      }
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${protocol}//${window.location.host}/api/login-view`);
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;
      socket.addEventListener("open", () => {
        socket?.send(JSON.stringify({ type: "auth", ticket: result.ticket }));
      });
      socket.addEventListener("message", (event) => {
        if (event.data instanceof ArrayBuffer) {
          if (paint.busy) paint.pending = event.data;
          else void paint.draw(event.data);
          return;
        }
        let payload: { type?: string; name?: string; reason?: string; ok?: boolean } = {};
        try {
          payload = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (payload.type === "phase") setMessage(payload.name === "listo" ? "" : "Cargando OnlyFans…");
        if (payload.type === "done") {
          if (payload.ok === false) finish("error", "No se ha completado el inicio de sesión. Pulsa Reconectar para intentarlo otra vez.");
          else finish("done");
        }
        if (payload.type === "bye") finish("error", payload.reason);
      });
      socket.addEventListener("close", () => {
        if (!cancelled && !finished) finish("error", "Se ha cortado la conexión con el servidor. Pulsa Reconectar.");
      });
      socket.addEventListener("error", () => {
        if (!cancelled && !finished) setMessage("Se ha cortado la conexión con el servidor.");
      });
    };
    void start(0);
    return () => {
      cancelled = true;
      socket?.close();
      socketRef.current = null;
    };
  }, [creatorId]);

  const rawSend = (payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload));
  };
  const throttleRef = useRef<MoveThrottle | null>(null);
  if (!throttleRef.current) throttleRef.current = createMoveThrottle((payload) => rawSend(payload));
  useEffect(() => () => throttleRef.current?.cancel(), []);
  // Todo lo que no es movimiento sale ya, detrás del último movimiento pendiente.
  const sendInput = (payload: Record<string, unknown>) => throttleRef.current?.send(payload);
  const sendMove = (payload: Record<string, unknown>) => throttleRef.current?.move(payload);
  const [actual, setActual] = useState(false);

  const point = (event: MouseEvent<HTMLCanvasElement> | WheelEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    return containedCanvasPoint(
      event.nativeEvent.offsetX,
      event.nativeEvent.offsetY,
      { width: canvas.clientWidth, height: canvas.clientHeight },
      { width: canvas.width, height: canvas.height },
    );
  };

  return (
    <div className="relative overflow-hidden rounded-xl border border-line bg-black">
      {/* El teclado va a este campo oculto: así llegan @ (Option+2), AltGr, ñ, € y las tildes compuestas. */}
      <textarea
        ref={keysRef}
        aria-label="Teclado de OnlyFans"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        className="pointer-events-none absolute top-0 left-0 h-px w-px resize-none opacity-0"
        onKeyDown={(event) => {
          const verdict = classifyKey(event.nativeEvent, true);
          if (verdict.kind === "key") {
            event.preventDefault();
            sendInput(verdict.payload);
          }
        }}
        onKeyUp={(event) => {
          const verdict = classifyKey(event.nativeEvent, false);
          if (verdict.kind === "key") {
            event.preventDefault();
            sendInput(verdict.payload);
          }
        }}
        onInput={(event) => {
          const native = event.nativeEvent as InputEvent;
          const text = textFromInput({ inputType: native.inputType, data: native.data, isComposing: native.isComposing });
          if (text) sendInput({ type: "text", text });
          if (!native.isComposing) event.currentTarget.value = "";
        }}
        onCompositionEnd={(event) => {
          const text = textFromComposition(event.data);
          if (text) sendInput({ type: "text", text });
          event.currentTarget.value = "";
        }}
        onPaste={(event) => {
          const text = event.clipboardData.getData("text/plain");
          event.preventDefault();
          if (text) sendInput({ type: "text", text: text.slice(0, 500) });
        }}
      />
      {(!ready || message) && <p className="px-3 py-2 text-xs text-white/80">{message || "Cargando OnlyFans…"}</p>}
      <button
        type="button"
        onClick={() => setActual((value) => !value)}
        className="absolute top-2 right-2 z-10 rounded-md bg-black/60 px-2 py-1 text-xs text-white hover:bg-black/80"
      >
        {actual ? "Ajustar" : "Tamaño real"}
      </button>
      <div className={actual ? "max-h-[78dvh] overflow-auto" : ""}>
      <canvas
        ref={canvasRef}
        aria-label="Inicio de sesión de OnlyFans"
        // 1440x900 CSS como la pantalla de OnlyFans. "Tamaño real" = 1:1 con scroll; "Ajustar" = cabe en el modal.
        style={actual ? { width: 1440, height: 900 } : { width: "min(100%, 1440px, calc((94dvh - 150px) * 1.6))" }}
        className="mx-auto block aspect-[16/10] cursor-default bg-black outline-none"
        onContextMenu={(event) => event.preventDefault()}
        onMouseDown={(event) => {
          event.preventDefault();
          keysRef.current?.focus({ preventScroll: true });
          sendInput({ type: "mouse", action: "down", button: event.button === 2 ? "right" : "left", ...point(event) });
        }}
        onMouseUp={(event) => sendInput({ type: "mouse", action: "up", button: event.button === 2 ? "right" : "left", ...point(event) })}
        onMouseMove={(event) => {
          if (event.buttons === 0) sendMove({ type: "mouse", action: "move", ...point(event) });
          else sendMove({ type: "mouse", action: "move", button: "left", ...point(event) });
        }}
        onWheel={(event) => sendInput({ type: "wheel", deltaX: event.deltaX, deltaY: event.deltaY, ...point(event) })}
      />
      </div>
    </div>
  );
}
