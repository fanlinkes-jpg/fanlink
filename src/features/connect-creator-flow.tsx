import { useEffect, useRef, useState, type ReactNode } from "react";
import { ImagePlus, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import { Field, Select } from "@/components/ui";
import { LoginView } from "@/features/login-view";
import { useCrm, type Creator } from "@/lib/crm";
import { assignCreatorDedicatedProxy, cancelLogin, ensureCreatorOfSession, setCreatorProxy } from "@/lib/of-sessions";
import { sessionErrorText, useCreatorSessions } from "@/lib/use-creator-sessions";

/**
 * Alta y conexión de una creadora en modales, sin salir del CRM:
 * datos → plataforma → proxy → login de OnlyFans embebido.
 * Reconectar salta los datos y la plataforma.
 */
type Step = "creator" | "platform" | "proxy" | "login";

const BLUE = "bg-[#3b6cff] text-white hover:bg-[#2f5ae0] disabled:opacity-50";
const GREY = "bg-raised text-fg hover:bg-line";
const GHOST = "border border-line bg-surface text-fg hover:bg-raised disabled:opacity-50";
const BTN = "rounded-xl px-4 py-2.5 text-sm font-medium transition-colors";

const GENDERS = [
  { value: "", label: "Sin indicar" },
  { value: "mujer", label: "Mujer" },
  { value: "hombre", label: "Hombre" },
  { value: "otro", label: "Otro" },
] as const;

const PLATFORM_OPTIONS = [
  { id: "OnlyFans", label: "OnlyFans", short: "OF", badge: "bg-[#00aff0]", ready: true },
  { id: "Fansly", label: "Fansly", short: "FS", badge: "bg-[#2699f7]/50", ready: false },
  { id: "MYM", label: "MYM", short: "MYM", badge: "bg-[#e8355a]/50", ready: false },
  { id: "Fanvue", label: "Fanvue", short: "FV", badge: "bg-[#16a34a]/50", ready: false },
] as const;

function Radio({ on }: { on: boolean }) {
  return (
    <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border-2 ${on ? "border-[#3b6cff]" : "border-line"}`} aria-hidden>
      {on && <span className="h-2 w-2 rounded-full bg-[#3b6cff]" />}
    </span>
  );
}

export function ConnectCreatorFlow({
  mode,
  creator,
  onClose,
}: {
  mode: "new" | "reconnect";
  creator?: Creator | null;
  onClose: () => void;
}) {
  const sessions = useCreatorSessions();
  const addCreator = useCrm((state) => state.addCreator);
  const [creatorId, setCreatorId] = useState<string | null>(creator?.id ?? null);
  const live = creatorId ? sessions.byCreator.get(creatorId) : undefined;
  const [step, setStep] = useState<Step>(mode === "new" ? "creator" : "proxy");
  const creators = useCrm((state) => state.creators);
  const current = creators.find((item) => item.id === creatorId) ?? creator ?? null;

  // Reconectar con proxy ya asignado va directo al login.
  const skipped = useRef(false);
  useEffect(() => {
    if (skipped.current || mode !== "reconnect" || !sessions.ready) return;
    skipped.current = true;
    if (live?.proxyLabel || live?.loginInProgress) setStep("login");
  }, [mode, sessions.ready, live?.proxyLabel, live?.loginInProgress]);

  if (step === "creator") {
    return (
      <CreatorStep
        onClose={onClose}
        onSave={(input, next) => {
          const id = addCreator({ ...input, nick: input.name, handle: "", platform: "OnlyFans", city: "España", tag: "" });
          setCreatorId(id);
          if (next) setStep("platform");
          else {
            toast.success("Creadora añadida");
            onClose();
          }
        }}
      />
    );
  }
  if (step === "platform") {
    return <PlatformStep onClose={onClose} onNext={() => setStep("proxy")} />;
  }
  if (step === "proxy" && creatorId) {
    return (
      <ProxyStep
        creatorId={creatorId}
        label={(current?.name ?? "Creadora").trim().slice(0, 80)}
        assigned={live?.proxyLabel ?? null}
        onClose={onClose}
        onSaved={() => void sessions.refresh?.()}
        onNext={() => setStep("login")}
      />
    );
  }
  if (step === "login" && creatorId && current) {
    return (
      <LoginStep
        creator={current}
        alreadyRunning={Boolean(live?.loginInProgress)}
        active={live?.status === "active" && !live?.loginInProgress}
        onClose={onClose}
      />
    );
  }
  return null;
}

function StepDots({ current, total }: { current: number; total: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="flex gap-1" aria-hidden>
        {Array.from({ length: total }, (_, index) => (
          <span key={index} className={`h-1.5 rounded-full ${index + 1 === current ? "w-4 bg-[#3b6cff]" : "w-1.5 bg-line"}`} />
        ))}
      </span>
      Paso {current} de {total}
    </span>
  );
}

function Modal({ title, step, onClose, wide, children, footer }: { title: string; step?: ReactNode; onClose: () => void; wide?: boolean; children: ReactNode; footer: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !wide) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, wide]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`flex max-h-[94dvh] w-full flex-col rounded-2xl border border-line bg-surface shadow-xl ${wide ? "max-w-[min(1488px,98vw)]" : "max-w-md"}`}>
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            {step && <div className="mb-1 text-xs font-medium text-[#3b6cff]">{step}</div>}
            <h2 className="font-display text-lg font-semibold">{title}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="rounded p-1 text-muted hover:bg-raised">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}

/** Foto reducida a 256 px para que la ficha no cargue imágenes enormes. */
function shrinkPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se ha podido leer la foto."));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("Esa imagen no se puede usar."));
      image.onload = () => {
        const side = 256;
        const canvas = document.createElement("canvas");
        canvas.width = side;
        canvas.height = side;
        const scale = Math.max(side / image.width, side / image.height);
        const w = image.width * scale;
        const h = image.height * scale;
        canvas.getContext("2d")?.drawImage(image, (side - w) / 2, (side - h) / 2, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function CreatorStep({ onClose, onSave }: { onClose: () => void; onSave: (input: { name: string; gender: string; photoUrl: string }, next: boolean) => void }) {
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const input = useRef<HTMLInputElement | null>(null);
  const save = (next: boolean) => {
    if (!name.trim()) {
      toast.error("Escribe el nombre de la creadora.");
      return;
    }
    onSave({ name: name.trim(), gender, photoUrl }, next);
  };
  return (
    <Modal
      title="Añadir creadora"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={`${BTN} ${GREY}`} onClick={() => save(false)}>Hecho</button>
          <button type="button" className={`${BTN} ${BLUE}`} onClick={() => save(true)}>Siguiente: vincular su cuenta</button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-4">
          <div className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-full bg-raised text-muted">
            {photoUrl ? <img src={photoUrl} alt="" className="h-full w-full object-cover" /> : <ImagePlus className="h-6 w-6" aria-hidden />}
          </div>
          <div>
            <button type="button" className={`${BTN} ${GHOST} py-1.5`} onClick={() => input.current?.click()}>
              {photoUrl ? "Cambiar foto" : "Subir foto"}
            </button>
            <p className="mt-1 text-xs text-muted">Opcional. JPG o PNG.</p>
          </div>
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void shrinkPhoto(file).then(setPhotoUrl).catch((error: Error) => toast.error(error.message));
            }}
          />
        </div>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">Nombre de la creadora</span>
          <Field value={name} onChange={(event) => setName(event.target.value)} autoFocus aria-label="Nombre de la creadora" />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">Género</span>
          <Select value={gender} onChange={(event) => setGender(event.target.value)} aria-label="Género" className="w-full">
            {GENDERS.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </Select>
        </label>
      </div>
    </Modal>
  );
}

function PlatformStep({ onClose, onNext }: { onClose: () => void; onNext: () => void }) {
  return (
    <Modal
      title="Vincular la cuenta de la creadora"
      onClose={onClose}
      footer={<button type="button" className={`${BTN} ${BLUE}`} onClick={onNext}>Siguiente</button>}
    >
      <div className="space-y-2" role="radiogroup" aria-label="Plataforma">
        {PLATFORM_OPTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={item.ready}
            disabled={!item.ready}
            className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left text-sm ${item.ready ? "border-[#3b6cff] bg-[#3b6cff]/5" : "border-line text-muted"}`}
          >
            <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-[10px] font-bold text-white ${item.badge}`} aria-hidden>
              {item.short}
            </span>
            <span className="flex-1 font-medium">{item.label}</span>
            {item.ready ? <Radio on /> : <span className="text-xs">Próximamente</span>}
          </button>
        ))}
      </div>
    </Modal>
  );
}

function ProxyStep({ creatorId, label, assigned, onClose, onSaved, onNext }: { creatorId: string; label: string; assigned: string | null; onClose: () => void; onSaved: () => void; onNext: () => void }) {
  const [choice, setChoice] = useState<"fanlink" | "custom">("fanlink");
  const [server, setServer] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const saved = useRef(onSaved);
  saved.current = onSaved;
  useEffect(() => {
    let cancelled = false;
    void ensureCreatorOfSession({ data: { creatorId, label } })
      .then(() => {
        if (!cancelled) saved.current();
      })
      .catch((error) => {
        if (!cancelled) toast.error(sessionErrorText(error));
      });
    return () => {
      cancelled = true;
    };
  }, [creatorId, label]);
  const canGo = choice === "fanlink" || server.trim().length > 0;
  const next = async () => {
    setSaving(true);
    try {
      if (choice === "fanlink") {
        await assignCreatorDedicatedProxy({ data: { creatorId, label } });
      } else {
        await setCreatorProxy({ data: { creatorId, label, proxy: { server: server.trim(), username, password } } });
        setPassword("");
      }
      onSaved();
      onNext();
    } catch (error) {
      toast.error(sessionErrorText(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title="Proxy de la cuenta"
      step={<StepDots current={1} total={2} />}
      onClose={onClose}
      footer={
        <button type="button" className={`${BTN} ${BLUE}`} disabled={!canGo || saving} onClick={() => void next()}>
          {saving ? (choice === "fanlink" ? "Asignando…" : "Guardando…") : "Conectar OnlyFans"}
        </button>
      }
    >
      <p className="mb-3 text-sm text-muted">OnlyFans verá siempre la misma IP para esta cuenta, también cuando trabaja el equipo.</p>
      <div className="space-y-3">
        <ChoiceCard
          selected={choice === "fanlink"}
          onSelect={() => setChoice("fanlink")}
          icon={<ShieldCheck className="h-5 w-5" aria-hidden />}
          title="Proxy seguro de Fanlink"
          text={assigned ? `IP dedicada asignada: ${assigned}` : "Al conectar se le asignará la primera IP dedicada libre del servidor."}
        />
        <ChoiceCard
          selected={choice === "custom"}
          onSelect={() => setChoice("custom")}
          icon={<SlidersHorizontal className="h-5 w-5" aria-hidden />}
          title="Proxy personalizado"
          text="Escribe el servidor y, si hace falta, usuario y contraseña. Se guardan cifrados."
        />
        {choice === "custom" && (
          <div className="grid gap-2 rounded-xl border border-line p-3">
            <Field value={server} onChange={(event) => setServer(event.target.value)} placeholder="http://host:puerto" aria-label="Servidor del proxy" />
            <Field value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Usuario" aria-label="Usuario del proxy" autoComplete="off" />
            <Field value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Contraseña" aria-label="Contraseña del proxy" type="password" autoComplete="new-password" />
          </div>
        )}
      </div>
    </Modal>
  );
}

function ChoiceCard({ selected, onSelect, icon, title, text }: { selected: boolean; onSelect: () => void; icon: ReactNode; title: string; text: string }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      role="radio"
      aria-checked={selected}
      className={`flex w-full items-start gap-3 rounded-xl border p-4 text-left text-sm ${selected ? "border-[#3b6cff] bg-[#3b6cff]/5" : "border-line hover:bg-raised"}`}
    >
      <span className={selected ? "text-[#3b6cff]" : "text-muted"}>{icon}</span>
      <span>
        <span className="block font-medium">{title}</span>
        <span className="mt-0.5 block text-muted">{text}</span>
      </span>
      <span className="ml-auto pt-0.5"><Radio on={selected} /></span>
    </button>
  );
}

function LoginStep({ creator, alreadyRunning, active, onClose }: { creator: Creator; alreadyRunning: boolean; active: boolean; onClose: () => void }) {
  const sessions = useCreatorSessions();
  const [started, setStarted] = useState(alreadyRunning);
  const [error, setError] = useState<string | null>(null);
  const begun = useRef(false);

  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    if (alreadyRunning) return;
    sessions
      .connect({ creatorId: creator.id, label: creator.name.trim().slice(0, 80) || "Creadora", platform: "OnlyFans" })
      .then(() => setStarted(true))
      .catch((reason) => setError(sessionErrorText(reason)));
  }, [alreadyRunning, creator.id, creator.name, sessions]);

  const cancel = () => {
    void cancelLogin({ data: { creatorId: creator.id } }).catch(() => undefined).finally(() => void sessions.refresh?.());
    onClose();
  };

  return (
    <Modal
      wide
      title={`Vincular OnlyFans · ${creator.name}`}
      step={<StepDots current={2} total={2} />}
      onClose={cancel}
      footer={
        <>
          <button type="button" className={`${BTN} ${GHOST}`} onClick={cancel}>Cancelar</button>
          <button type="button" className={`${BTN} ${BLUE}`} disabled={!active} onClick={onClose}>Hecho</button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">Inicia sesión en OnlyFans aquí abajo, con el captcha y el código si te los pide. Fanlink no guarda tu contraseña.</p>
      {error ? (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">{error}</p>
      ) : started ? (
        <LoginView
          creatorId={creator.id}
          onClosed={(reason, message) => {
            void sessions.refresh?.().then(() => undefined);
            if (reason === "done") {
              toast.success(`OnlyFans de ${creator.name} conectado`);
              onClose();
              return;
            }
            setError(message ?? "No se ha podido terminar el inicio de sesión. Vuelve a intentarlo.");
          }}
        />
      ) : (
        <div className="grid aspect-[16/10] w-full place-items-center rounded-xl border border-line bg-black text-sm text-white/80">Cargando OnlyFans…</div>
      )}
    </Modal>
  );
}
