/**
 * Enlaza el transporte del masivo a la sesión ya abierta de la cuenta.
 * Solo debe llamarse cuando massSendGate está abierta. No escribe la clave de sesión.
 * Usa el ritmo por cuenta (withAccountApi + cupo de envíos) y para el lote ante 401/429.
 */
import { ppvDryRun, type PpvApiBody } from "./ppv-api.ts";
import { fillMassName } from "../../../src/lib/fan-name.ts";
import type { MassWizard } from "../../../src/lib/mass/wizard.ts";
import type { DeliverResult, RunnerRecipient } from "../../../src/lib/mass/runner.ts";
import { signedReadsBlocked } from "../sync/session-link.ts";
import { sessionForApi, signedHeaders } from "../sync/of-chat-api.ts";
import { loadSignRules } from "../sync/of-sign.ts";
import { withAccountApi } from "../sync/api-list-pace.ts";
import { sendPerMinute, sharedSendLimiter } from "./gate.ts";
import { buildMassMessagePost, postMassMessage } from "./mass-transport.ts";
import type { SessionManager } from "../sessions/session-manager.ts";

export async function bindLiveMassDeliver(input: {
  creatorId: string;
  wizard: MassWizard;
  sessions: SessionManager;
  env: NodeJS.ProcessEnv;
  names?: ReadonlyMap<string, { name: string | null; nickname: string | null }>;
}): Promise<{ ok: true; deliver: (recipient: RunnerRecipient) => Promise<DeliverResult> } | { ok: false; reason: string }> {
  const account = (await input.sessions.listAccounts()).find((item) => item.creatorId === input.creatorId);
  if (!account) return { ok: false, reason: "Sin datos de la sesión." };
  if (signedReadsBlocked(account)) return { ok: false, reason: "Sesión caducada, reconecta" };
  let state;
  try {
    state = await input.sessions.readStorageState(account.id);
  } catch {
    return { ok: false, reason: "No se pudo leer la sesión." };
  }
  const auth = sessionForApi(state, Date.now());
  if ("reason" in auth) return { ok: false, reason: "No se pudo leer la sesión." };
  let rules;
  try {
    rules = await loadSignRules(fetch, Date.now());
  } catch {
    return { ok: false, reason: "No se pudo leer la firma." };
  }
  const net = input.sessions.netFetch(account.id, "api2-envio");
  const piece = input.wizard.messages[0];
  if (!piece) return { ok: false, reason: "Falta el mensaje." };
  const dryRun = ppvDryRun(input.env);
  const perMinute = sendPerMinute(input.env.FANLINK_SEND_PER_MINUTE);
  const deliver = async (recipient: RunnerRecipient): Promise<DeliverResult> => {
    const fan = input.names?.get(recipient.fanKey) ?? { name: null, nickname: null };
    const text = fillMassName(piece.body, fan);
    const built = buildMassMessagePost({
      fanKey: recipient.fanKey,
      text,
      mediaIds: piece.vaultIds,
      ppvVaultIds: piece.ppvVaultIds,
      priceCents: recipient.priceCents,
    });
    if (!built.ok) return { ok: false, error: built.reason };
    const posted = await postMassMessage({
      path: built.path,
      body: built.body,
      dryRun,
      request: (path, body) => requestSigned(net, rules, auth, account.id, path, body, perMinute),
    });
    if (posted.delivered) return { ok: true };
    if (posted.stop) return { ok: false, error: posted.reason ?? "No se envió", stop: posted.stop };
    return { ok: false, error: posted.reason ?? "No se envió" };
  };
  return { ok: true, deliver };
}

async function requestSigned(
  net: typeof fetch,
  rules: Awaited<ReturnType<typeof loadSignRules>>,
  auth: { cookie: string; userId: string; xBc: string },
  accountId: string,
  path: string,
  body: PpvApiBody,
  perMinute: number,
): Promise<{ status: number; json: unknown; retryAfterMs: number }> {
  return sharedSendLimiter.run(accountId, async () => {
    return withAccountApi(accountId, async () => {
      const response = await net(`https://onlyfans.com${path}`, {
        method: "POST",
        headers: {
          ...signedHeaders(rules, path, auth, Date.now()),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      const retryAfter = Number(response.headers.get("retry-after"));
      const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0;
      let json: unknown = null;
      try {
        json = await response.json();
      } catch {
        json = null;
      }
      return { status: response.status, json, retryAfterMs };
    });
  }, {
    perMinute,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}
