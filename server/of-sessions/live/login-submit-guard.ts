/**
 * Bloqueo de doble envío del login embebido y log mínimo de inputs.
 * El estado es por cuenta, así lo comparten dos sockets abiertos a la vez.
 * Mientras un POST a users/login está en vuelo se ignoran clics y Enter.
 * Tras un 400 no se bloquea: el dueño tiene que poder resolver el captcha visible.
 * Tras otra respuesta, un enfriamiento corto.
 * Nunca reenviamos nosotros users/login, tampoco tras 400/102.
 */

export const LOGIN_SUBMIT_COOLDOWN_MS = 1_500;

const LOGGED_KEYS = new Set(["Enter", "Tab", "Escape"]);

/** Nunca reintentamos users/login nosotros. */
export function shouldAutoRetryLogin(_status: number, _bodyText?: string): false {
  return false;
}

export type LoginSubmitInput = {
  type: string;
  action?: string;
  button?: string;
  key?: string;
  down?: boolean;
};

/** Clics (down/up) y Enter: lo que puede reenviar el formulario. */
export function loginSubmitInputKind(input: LoginSubmitInput): "mouse" | "enter" | null {
  if (input.type === "mouse" && (input.action === "down" || input.action === "up")) return "mouse";
  if (input.type === "key" && input.key === "Enter") return "enter";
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
  noteRequest(now?: number): void;
  noteResponse(status: number, now?: number): void;
};

export function createLoginSubmitGuard(cooldownMs = LOGIN_SUBMIT_COOLDOWN_MS): LoginSubmitGuard {
  let inFlight = 0;
  let cooldownUntil = 0;
  return {
    noteRequest() {
      inFlight += 1;
      cooldownUntil = 0;
    },
    noteResponse(status: number, now = Date.now()) {
      inFlight = Math.max(0, inFlight - 1);
      if (status === 400) {
        cooldownUntil = 0;
        return;
      }
      if (inFlight === 0) cooldownUntil = now + cooldownMs;
    },
    blocked(now = Date.now()) {
      if (inFlight > 0) return true;
      return now < cooldownUntil;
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
