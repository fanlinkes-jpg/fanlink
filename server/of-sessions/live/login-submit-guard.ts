/**
 * Bloqueo de doble envío del login embebido y log mínimo de inputs.
 * El estado es por cuenta, así lo comparten dos sockets abiertos a la vez.
 * Se descartan solo los eventos de bajada (mouse down, Enter down); los de subida pasan.
 * El bloqueo se arma al ACEPTAR un clic o Enter (ventana de 500 ms hasta que llega la
 * petición) y luego dura mientras haya un POST a users/login en vuelo. Cada POST se
 * sigue por su objeto Request y se libera en response, requestfailed o requestfinished;
 * un tope de 30 s y el reset al empezar el login o cerrar la pestaña impiden que quede puesto.
 * Tras un 400 no se bloquea: el dueño tiene que poder resolver el captcha visible.
 * Tras otra respuesta, un enfriamiento corto; tras un fallo de red, ninguno.
 * Nunca reenviamos nosotros users/login, tampoco tras 400/102.
 */

export const LOGIN_SUBMIT_COOLDOWN_MS = 1_500;
/** Cuánto vale el bloqueo armado al aceptar un clic/Enter si no llega la petición. */
export const LOGIN_SUBMIT_PENDING_MS = 500;
/** Tope duro de un POST en vuelo: pasado este tiempo deja de bloquear. */
export const LOGIN_REQUEST_MAX_MS = 30_000;

const LOGGED_KEYS = new Set(["Enter", "Tab", "Escape"]);

export type LoginSubmitInput = {
  type: string;
  action?: string;
  button?: string;
  key?: string;
  down?: boolean;
};

/** Eventos de bajada (mouse down, Enter down): los únicos que pueden enviar el formulario y los únicos que se descartan. */
export function loginSubmitInputKind(input: LoginSubmitInput): "mouse" | "enter" | null {
  if (input.type === "mouse" && input.action === "down") return "mouse";
  if (input.type === "key" && input.key === "Enter" && input.down !== false) return "enter";
  return null;
}

/**
 * Log mínimo: solo ratón down/up y Enter/Tab/Escape.
 * Nunca caracteres, coordenadas, texto ni credenciales.
 */
export function loginInputLogLine(accountId: string, input: LoginSubmitInput, ignored = false): string | null {
  const tail = ignored ? " ignorado=si" : "";
  if (input.type === "mouse" && (input.action === "down" || input.action === "up")) {
    const button = input.button === "right" || input.button === "middle" ? input.button : "left";
    return `[fanlink:login] cuenta=${accountId} input=mouse action=${input.action} button=${button}${tail}`;
  }
  if (input.type === "key" && input.key && LOGGED_KEYS.has(input.key)) {
    return `[fanlink:login] cuenta=${accountId} input=key key=${input.key} down=${input.down ? "si" : "no"}${tail}`;
  }
  return null;
}

export type LoginSubmitGuard = {
  blocked(now?: number): boolean;
  /** Arma el bloqueo al aceptar un clic/Enter. Devuelve un testigo para soltarlo. */
  arm(now?: number): number;
  /** Suelta el bloqueo armado si no se ha armado otro después (el clic no era el botón). */
  disarm(token: number): void;
  /** Un mouse up o Enter up aceptado alarga la ventana armada, no la crea. */
  extendPending(now?: number): void;
  noteRequest(request: object, now?: number): void;
  /** Respuesta del POST: 400 libera sin enfriamiento; otra, enfriamiento corto. */
  noteResponse(request: object, status: number, now?: number): void;
  /** requestfailed o requestfinished sin respuesta: libera sin enfriamiento. */
  noteSettled(request: object): void;
  /** Quita todo el estado (al empezar el login y al cerrar la pestaña). */
  reset(): void;
};

export function createLoginSubmitGuard(
  cooldownMs = LOGIN_SUBMIT_COOLDOWN_MS,
  pendingMs = LOGIN_SUBMIT_PENDING_MS,
  maxRequestMs = LOGIN_REQUEST_MAX_MS,
): LoginSubmitGuard {
  const inFlight = new Map<object, number>();
  let cooldownUntil = 0;
  let pendingUntil = 0;
  let armSeq = 0;
  const prune = (now: number) => {
    for (const [request, since] of inFlight) if (now - since >= maxRequestMs) inFlight.delete(request);
  };
  return {
    arm(now = Date.now()) {
      pendingUntil = now + pendingMs;
      armSeq += 1;
      return armSeq;
    },
    disarm(token: number) {
      if (token === armSeq) pendingUntil = 0;
    },
    extendPending(now = Date.now()) {
      if (now < pendingUntil) pendingUntil = now + pendingMs;
    },
    noteRequest(request: object, now = Date.now()) {
      inFlight.set(request, now);
      pendingUntil = 0;
      cooldownUntil = 0;
    },
    noteResponse(request: object, status: number, now = Date.now()) {
      if (!inFlight.delete(request)) return;
      if (status === 400) {
        cooldownUntil = 0;
        return;
      }
      if (inFlight.size === 0) cooldownUntil = now + cooldownMs;
    },
    noteSettled(request: object) {
      inFlight.delete(request);
    },
    reset() {
      inFlight.clear();
      cooldownUntil = 0;
      pendingUntil = 0;
    },
    blocked(now = Date.now()) {
      prune(now);
      if (inFlight.size > 0) return true;
      return now < pendingUntil || now < cooldownUntil;
    },
  };
}

const guards = new Map<string, LoginSubmitGuard>();

/** El mismo guard por cuenta: dos sockets de la misma vista lo comparten. */
export function accountLoginSubmitGuard(accountId: string): LoginSubmitGuard {
  const existing = guards.get(accountId);
  if (existing) return existing;
  const created = createLoginSubmitGuard();
  guards.set(accountId, created);
  return created;
}

export function resetAccountLoginSubmitGuards(): void {
  guards.clear();
}
