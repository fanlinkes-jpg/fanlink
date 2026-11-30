import { useEffect, useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { containedCanvasPoint } from "@/lib/live-pointer";
import { openLoginView } from "@/lib/of-sessions";

/**
 * Login de OnlyFans embebido en la ficha Conectar: la pestaña de login del
 * Chrome del servidor se ve aquí y responde al ratón y al teclado (captcha y
 * doble factor incluidos). No abre ventanas ni pestañas en este navegador.
 * Cuando el servidor da el login por terminado, la vista se cierra sola.
 */
export function LoginView({ creatorId, onClosed }: { creatorId: string; onClosed: (reason: "done" | "error", message?: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
    const paint = {
      busy: false,
      pending: null as ArrayBuffer | null,
      async draw(data: ArrayBuffer): Promise<void> {
        paint.busy = true;
        try {
          const bitmap = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
          const canvas = canvasRef.current;
          if (canvas && !cancelled) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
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

  const sendInput = (payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload));
  };

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (document.activeElement !== canvasRef.current) return;
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (!text) return;
      event.preventDefault();
      sendInput({ type: "text", text: text.slice(0, 500) });
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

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
    <div className="overflow-hidden rounded-xl border border-line bg-black">
      {(!ready || message) && <p className="px-3 py-2 text-xs text-white/80">{message || "Cargando OnlyFans…"}</p>}
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="Inicio de sesión de OnlyFans"
        className="block aspect-[16/10] w-full cursor-default bg-black outline-none focus:ring-2 focus:ring-[#ff7a2f]"
        onContextMenu={(event) => event.preventDefault()}
        onMouseDown={(event) => {
          event.preventDefault();
          event.currentTarget.focus();
          sendInput({ type: "mouse", action: "down", button: event.button === 2 ? "right" : "left", ...point(event) });
        }}
        onMouseUp={(event) => sendInput({ type: "mouse", action: "up", button: event.button === 2 ? "right" : "left", ...point(event) })}
        onMouseMove={(event) => {
          if (event.buttons === 0) sendInput({ type: "mouse", action: "move", ...point(event) });
          else sendInput({ type: "mouse", action: "move", button: "left", ...point(event) });
        }}
        onWheel={(event) => sendInput({ type: "wheel", deltaX: event.deltaX, deltaY: event.deltaY, ...point(event) })}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          sendInput({ type: "key", key: event.key, code: event.code, down: true });
        }}
        onKeyUp={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          sendInput({ type: "key", key: event.key, code: event.code, down: false });
        }}
      />
    </div>
  );
}
