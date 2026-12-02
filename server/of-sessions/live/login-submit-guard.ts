/**
 * Bloqueo de doble envío del login embebido y log mínimo de inputs.
 * El estado es por cuenta, así lo comparten dos sockets abiertos a la vez.
 * Se descartan solo los eventos de bajada (mouse down, Enter down); los de subida pasan.
 * El bloqueo se arma al ACEPTAR un clic en un botón o un Enter (ventana de 3 s hasta que
 * llega la petición, o mientras siga en vuelo un captcha que EMPEZÓ dentro de esa ventana) y
 * luego dura mientras haya un POST a users/login en vuelo. Un captcha que empieza con la
 * ventana ya caducada no bloquea nada. Solo el botón submit y Enter se descartan: un clic
 * en un campo o en el iframe del captcha siempre pasa y no alarga la ventana. Cada POST se sigue por su objeto
 * Request y se libera en response, requestfailed o requestfinished. Pasados 30 s con el
 * POST aún vivo (temporizador propio, sin depender de blocked()) se registra
 * aviso=sigue-en-vuelo>30s y el bloqueo se mantiene; un tope
 * de 90 s y el reset al empezar el login o cerrar la pestaña de login impiden que quede
 * puesto para siempre. Tras un 400 no se bloquea: el dueño tiene que poder resolver el
 * captcha visible. Tras otra respuesta, un enfriamiento corto; tras un fallo de red, ninguno.
 * Nunca reenviamos nosotros users/login, tampoco tras 400/102.
 */

export const LOGIN_SUBMIT_COOLDOWN_MS = 1_500;
/** Cuánto vale el bloqueo armado al aceptar un clic/Enter si no llega la petición ni hay captcha en vuelo. */
export const LOGIN_SUBMIT_PENDING_MS = 3_000;
/** A esta edad se avisa de un POST que sigue en vuelo, sin soltarlo. */
export const LOGIN_REQUEST_WARN_MS = 30_000;
/** Tope duro de un POST en vuelo: pasado este tiempo deja de bloquear. */
export const LOGIN_REQUEST_MAX_MS = 90_000;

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

export type LoginSubmitGuardOptions = {
  warnAfterMs?: number;
  log?: (line: string) => void;
  accountId?: string;
};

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
  /** Petición a un proveedor de captcha: solo mantiene el bloqueo si empieza dentro de la ventana armada. */
  noteCaptchaRequest(request: object, now?: number): void;
  noteCaptchaSettled(request: object): void;
  /** Quita todo el estado (al empezar el login y al cerrar la pestaña de login). */
  reset(): void;
};

export function createLoginSubmitGuard(
  cooldownMs = LOGIN_SUBMIT_COOLDOWN_MS,
  pendingMs = LOGIN_SUBMIT_PENDING_MS,
  maxRequestMs = LOGIN_REQUEST_MAX_MS,
  extras: LoginSubmitGuardOptions = {},
): LoginSubmitGuard {
  const warnAfterMs = extras.warnAfterMs ?? LOGIN_REQUEST_WARN_MS;
  const log = extras.log;
  const accountId = extras.accountId;
  const inFlight = new Map<object, number>();
  /** Solo captchas que empezaron dentro de la ventana armada. */
  const captchaInFlight = new Map<object, number>();
  const warned = new Set<object>();
  const warnTimers = new Map<object, ReturnType<typeof setTimeout>>();
  let cooldownUntil = 0;
  let pendingUntil = 0;
  let armSeq = 0;
  const warn = (request: object) => {
    if (warned.has(request)) return;
    warned.add(request);
    const who = accountId ? `cuenta=${accountId} ` : "";
    log?.(`[fanlink:login] ${who}envio=users/login aviso=sigue-en-vuelo>30s`);
  };
  const clearWarnTimer = (request: object) => {
    const timer = warnTimers.get(request);
    if (timer !== undefined) clearTimeout(timer);
    warnTimers.delete(request);
  };
  const pruneMap = (map: Map<object, number>, now: number, warnToo: boolean) => {
    for (const [request, since] of map) {
      const elapsed = now - since;
      if (warnToo && elapsed >= warnAfterMs) warn(request);
      if (elapsed >= maxRequestMs) {
        map.delete(request);
        warned.delete(request);
        clearWarnTimer(request);
      }
    }
  };
  const prune = (now: number) => {
    pruneMap(inFlight, now, true);
    pruneMap(captchaInFlight, now, false);
  };
  return {
    arm(now = Date.now()) {
      pendingUntil = now + pendingMs;
      armSeq += 1;
      return armSeq;
    },
    disarm(token: number) {
      if (token === armSeq) {
        pendingUntil = 0;
        captchaInFlight.clear();
      }
    },
    extendPending(now = Date.now()) {
      if (now < pendingUntil) pendingUntil = now + pendingMs;
    },
    noteRequest(request: object, now = Date.now()) {
      inFlight.set(request, now);
      pendingUntil = 0;
      captchaInFlight.clear();
      cooldownUntil = 0;
      clearWarnTimer(request);
      // Temporizador propio: el aviso sale aunque nadie llame a blocked().
      const timer = setTimeout(() => {
        warnTimers.delete(request);
        if (inFlight.has(request)) warn(request);
      }, warnAfterMs);
      timer.unref?.();
      warnTimers.set(request, timer);
    },
    noteResponse(request: object, status: number, now = Date.now()) {
      if (!inFlight.delete(request)) return;
      warned.delete(request);
      clearWarnTimer(request);
      if (status === 400) {
        cooldownUntil = 0;
        return;
      }
      if (inFlight.size === 0) cooldownUntil = now + cooldownMs;
    },
    noteSettled(request: object) {
      inFlight.delete(request);
      warned.delete(request);
      clearWarnTimer(request);
    },
    noteCaptchaRequest(request: object, now = Date.now()) {
      // Fuera de la ventana armada (recarga, petición colgada o tardía) no bloquea nada.
      if (now < pendingUntil) captchaInFlight.set(request, now);
    },
    noteCaptchaSettled(request: object) {
      captchaInFlight.delete(request);
    },
    reset() {
      for (const timer of warnTimers.values()) clearTimeout(timer);
      warnTimers.clear();
      inFlight.clear();
      captchaInFlight.clear();
      warned.clear();
      cooldownUntil = 0;
      pendingUntil = 0;
    },
    blocked(now = Date.now()) {
      prune(now);
      if (inFlight.size > 0) return true;
      if (captchaInFlight.size > 0) return true;
      return now < pendingUntil || now < cooldownUntil;
    },
  };
}

const guards = new Map<string, LoginSubmitGuard>();

/** El mismo guard por cuenta: dos sockets de la misma vista lo comparten. */
export function accountLoginSubmitGuard(
  accountId: string,
  extras: LoginSubmitGuardOptions & { cooldownMs?: number; pendingMs?: number; maxRequestMs?: number } = {},
): LoginSubmitGuard {
  const existing = guards.get(accountId);
  if (existing) return existing;
  const created = createLoginSubmitGuard(
    extras.cooldownMs ?? LOGIN_SUBMIT_COOLDOWN_MS,
    extras.pendingMs ?? LOGIN_SUBMIT_PENDING_MS,
    extras.maxRequestMs ?? LOGIN_REQUEST_MAX_MS,
    { warnAfterMs: extras.warnAfterMs, log: extras.log ?? console.info, accountId },
  );
  guards.set(accountId, created);
  return created;
}

export function resetAccountLoginSubmitGuards(): void {
  guards.clear();
}
