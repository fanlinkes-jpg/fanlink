import { assertNoCredentials } from "./credentials.ts";
import type { SessionManager } from "./sessions/session-manager.ts";
import type { Account } from "./types.ts";
import { InvalidArgumentError, parseCreatorId, parseLabel } from "./types.ts";
import { CreatorPausedError, isPausedCreator } from "./store/creator-pause.ts";

export async function beginCreatorLogin(
  sessions: SessionManager,
  input: unknown,
): Promise<Account> {
  assertNoCredentials(input);
  if (!isRecord(input))
    throw new InvalidArgumentError("La creadora no es válida");
  if (input.platform !== undefined && input.platform !== "OnlyFans") {
    throw new InvalidArgumentError(
      "Por ahora solo se conectan cuentas de OnlyFans",
    );
  }
  const creatorId = parseCreatorId(input.creatorId);
  if (isPausedCreator(creatorId)) throw new CreatorPausedError();
  const label = parseLabel(input.label);
  const account = await sessions.ensureAccount(label, creatorId);
  return sessions.beginInteractiveLogin(account.id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
