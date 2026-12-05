import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { loadAlertFeedFn } from "@/lib/smart-lists-api";
import { useCrm } from "@/lib/crm";
import { writeInboxCreator } from "@/lib/inbox-scope";
import { rememberOpenThread } from "@/lib/open-thread";
import { ALERT_KINDS, ALERT_LABELS, ALERT_PREFS_KEY, alertTitle, freshAlerts, parseAlertPrefs, summarizeAlerts, type AlertEvent, type AlertPrefs } from "@/lib/live-alerts";
import { playAlertSound, unlockAlertSound } from "@/lib/alert-sound";

const POLL_MS = 20_000;
const POLL_HIDDEN_MS = 60_000;
const RECENT_MAX = 15;

/** Registro del service worker (public/sw.js). Sin él, los avisos del sistema salen igual con la pestaña abierta. */
async function systemWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !window.isSecureContext) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js");
  } catch {
    return null;
  }
}

/**
 * Campana de avisos de la cabecera: fan escribe, compra, suscripción nueva y propina.
 * Lee cada 20 s lo que el CRM ya sincronizó de OnlyFans (no es instantáneo) y solo de las creadoras del usuario.
 * El aviso de whale en línea sale cuando el CRM lee «En línea» (cortes, intervalo opcional o el panel de fans en línea).
 * Pantalla, sonido y notificación del sistema se eligen aquí; las preferencias se guardan en este navegador.
 */
export function LiveAlerts() {
  const navigate = useNavigate();
  const creators = useCrm((s) => s.creators);
  const setCreator = useCrm((s) => s.setCreator);
  const [prefs, setPrefs] = useState<AlertPrefs>(() => parseAlertPrefs(typeof localStorage === "undefined" ? null : localStorage.getItem(ALERT_PREFS_KEY)));
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<AlertEvent[]>([]);
  const [unread, setUnread] = useState(0);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const seen = useRef(new Set<string>());
  const worker = useRef<ServiceWorkerRegistration | null>(null);
  const since = useRef<string | null>(null);

  useEffect(() => {
    // En iOS, touchstart no siempre desbloquea el audio; valen touchend, clic y tecla.
    const onGesture = () => { void unlockAlertSound(); };
    window.addEventListener("touchend", onGesture, { passive: true });
    window.addEventListener("click", onGesture);
    window.addEventListener("keydown", onGesture);
    const onVisible = () => {
      if (document.visibilityState === "visible") void unlockAlertSound();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("touchend", onGesture);
      window.removeEventListener("click", onGesture);
      window.removeEventListener("keydown", onGesture);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  function nameOf(creatorId: string): string {
    return creators.find((creator) => creator.id === creatorId)?.name ?? "";
  }

  function openChat(event: AlertEvent) {
    writeInboxCreator(typeof window === "undefined" ? null : window.localStorage, event.creatorId);
    setCreator(event.creatorId);
    rememberOpenThread({ creatorId: event.creatorId, threadKey: event.threadKey, fanKey: event.fanKey });
    void navigate({ to: "/mensajes" });
    setOpen(false);
  }


  // Con el permiso dado, el aviso del sistema sale por el service worker: también con la pestaña en segundo plano
  // y al pulsarlo abre el chat. Solo con la app abierta en algún navegador: no es un push con la app cerrada.
  useEffect(() => {
    if (!prefs.system) return;
    let alive = true;
    void systemWorker().then((registration) => { if (alive) worker.current = registration; });
    const onMessage = (message: MessageEvent) => {
      const data = message.data as { type?: string; creatorId?: string | null; threadKey?: string | null; fanKey?: string | null } | null;
      if (data?.type !== "fanlink:open-chat" || !data.creatorId) return;
      writeInboxCreator(typeof window === "undefined" ? null : window.localStorage, data.creatorId);
      setCreator(data.creatorId);
      rememberOpenThread({ creatorId: data.creatorId, threadKey: data.threadKey ?? null, fanKey: data.fanKey ?? null });
      void navigate({ to: "/mensajes" });
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => {
      alive = false;
      navigator.serviceWorker?.removeEventListener("message", onMessage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.system]);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function pull() {
      try {
        const feed = await loadAlertFeedFn({ data: { since: since.current } });
        if (stop) return;
        const first = since.current == null;
        since.current = feed.now;
        if (first) return; // La primera lectura es la línea base: no avisa de lo que ya había.
        const fresh = freshAlerts(seen.current, feed.events, prefsRef.current);
        if (fresh.length === 0) return;
        setRecent((current) => [...fresh.reverse(), ...current].slice(0, RECENT_MAX));
        setUnread((count) => count + fresh.length);
        if (prefsRef.current.sound) playAlertSound(true);
        for (const item of summarizeAlerts(fresh.slice().reverse())) {
          toast(item.title, item.event ? { description: nameOf(item.event.creatorId) || undefined, action: { label: "Abrir chat", onClick: () => openChat(item.event!) } } : undefined);
          if (prefsRef.current.system && typeof Notification !== "undefined" && Notification.permission === "granted") {
            const body = item.event ? nameOf(item.event.creatorId) : undefined;
            const data = item.event ? { creatorId: item.event.creatorId, threadKey: item.event.threadKey, fanKey: item.event.fanKey } : undefined;
            if (worker.current) void worker.current.showNotification(item.title, { body, tag: item.event?.id, data });
            else new Notification(item.title, { body, tag: item.event?.id });
          }
        }
      } catch {
        // Sin sesión o sin red: se vuelve a intentar en el siguiente ciclo.
      } finally {
        if (!stop) timer = setTimeout(() => void pull(), document.visibilityState === "hidden" ? POLL_HIDDEN_MS : POLL_MS);
      }
    }
    void pull();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function update(next: AlertPrefs) {
    setPrefs(next);
    localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(next));
  }

  async function enableSystem() {
    if (typeof Notification === "undefined") {
      toast.error("Este navegador no admite notificaciones del sistema");
      return;
    }
    const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    update({ ...prefs, system: permission === "granted" });
    if (permission !== "granted") toast.error("El navegador no ha dado permiso");
  }

  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Avisos"
        title="Avisos en tiempo real"
        data-testid="live-alerts-button"
        onClick={() => { setOpen(!open); setUnread(0); }}
        className="relative grid h-8 w-8 place-items-center rounded-lg bg-raised text-muted hover:text-fg"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 ? <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-[#e5484d] px-1 text-center text-[10px] font-semibold leading-4 text-white" data-testid="live-alerts-unread">{unread}</span> : null}
      </button>
      {open ? (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-xl max-md:fixed max-md:inset-x-2 max-md:top-[76px] max-md:mt-0 max-md:max-h-[calc(100dvh-140px)] max-md:w-auto max-md:overflow-y-auto border border-[#e6e8ee] bg-white p-3 text-sm text-[#1c2333] shadow-lg" data-testid="live-alerts-panel">
          <p className="font-semibold">Avisos</p>
          <p className="mb-2 text-xs text-[#6d7585]">Se leen cada 20 s de lo que el CRM sincroniza de OnlyFans. Solo de tus creadoras.</p>
          <div className="space-y-1">
            {ALERT_KINDS.map((kind) => (
              <label key={kind} className="flex items-center gap-2">
                <input type="checkbox" checked={prefs.kinds[kind]} onChange={(event) => update({ ...prefs, kinds: { ...prefs.kinds, [kind]: event.target.checked } })} />
                {ALERT_LABELS[kind]}
              </label>
            ))}
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={prefs.sound} onChange={(event) => {
                  const sound = event.target.checked;
                  update({ ...prefs, sound });
                  if (sound) void unlockAlertSound().then(() => { playAlertSound(true, { force: true }); });
                }} />
                Sonido
              </label>
              <button
                type="button"
                className="shrink-0 text-xs text-[#2456c7] underline"
                data-testid="live-alerts-test-sound"
                onClick={() => { void unlockAlertSound().then(() => { playAlertSound(true, { force: true }); }); }}
              >
                Probar sonido
              </button>
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={prefs.system} onChange={(event) => (event.target.checked ? void enableSystem() : update({ ...prefs, system: false }))} />
              Notificación del navegador
            </label>
          </div>
          <p className="mb-1 mt-3 text-xs font-medium text-[#6d7585]">Últimos avisos</p>
          <ul className="max-h-64 space-y-1 overflow-auto">
            {recent.map((event) => (
              <li key={event.id} className="flex items-center justify-between gap-2 rounded-md bg-[#f4f6fa] px-2 py-1">
                <span className="min-w-0 text-xs">
                  <span className="block truncate">{alertTitle(event)}</span>
                  <span className="block text-[#6d7585]">{nameOf(event.creatorId)}{event.excerpt ? ` · ${event.excerpt}` : ""}</span>
                </span>
                <button type="button" className="shrink-0 text-xs text-[#2456c7] underline" onClick={() => openChat(event)}>Abrir chat</button>
              </li>
            ))}
            {recent.length === 0 ? <li className="text-xs text-[#6d7585]">Sin avisos desde que abriste la app.</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
