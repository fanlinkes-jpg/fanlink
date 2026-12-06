/**
 * Lanzamiento de un masivo, sin depender de la sesión HTTP (lo usa mass-wizard.server.ts y lo prueban los tests con PGlite).
 * Este módulo no abre red: el transporte lo da `bind`, que el servidor solo importa con la compuerta abierta.
 *
 * Modo «prueba» (dry-run): 0 envíos. Pasa por las mismas comprobaciones y dice a quién iría.
 * En ambos modos, antes de salir, un «enviando» con reserva vieja pasa a «comprobar» aunque no se envíe nada
 * (barrera cerrada, masivo bloqueado o solo prueba), pero solo si el candado está en la mano o caducado/libre:
 * un lanzamiento vivo en la cola no se marca «Por comprobar» sin id. Así salen Salió/No salió y deja de gastar el tope en falso.
 * Modo «real»: candado del borrador → transporte → motor (reserva cada fan antes del POST) → suelta el candado.
 * Una línea de log por lanzamiento.
 */
import { createHash, randomUUID } from "node:crypto";
import type { ReadSql } from "../sync/store.ts";
import { massSendGate, type MassEnv } from "../../../src/lib/mass/gates.ts";
import { runMassBatch, type DeliverContext, type DeliverResult, type RunnerRecipient, type RunnerResult } from "../../../src/lib/mass/runner.ts";
import { fillMassName } from "../../../src/lib/fan-name.ts";
import type { MassWizard } from "../../../src/lib/mass/wizard.ts";
import { massLaunchBlock, massTestMaxFans } from "../send/mass-transport.ts";
import { missingVaultMediaError } from "../../../src/lib/mass/media-pick.ts";
import { itemSaleBlocked } from "../sync/vault-block.ts";
import { loadSaleContext } from "../sync/vault-store.ts";
import {
  acquireLaunchLock,
  claimRecipient,
  countMassTestUse,
  loadRecipients,
  loadWizardDraft,
  readDraftMeta,
  recordRecipient,
  recoverStuckRecipients,
  releaseLaunchLock,
  sessionAccountId,
  touchLaunchLock,
  type TrackingRow,
} from "./mass-wizard-store.ts";

export type LaunchEnv = MassEnv & { FANLINK_MASS_TEST_MAX_FANS?: string; FANLINK_MASS_DRY_RUN?: string };

export type FanNames = ReadonlyMap<string, { name: string | null; nickname: string | null }>;

export type BindDeliver = (input: { creatorId: string; accountId: string | null; wizard: MassWizard; names: FanNames }) => Promise<
  { ok: true; deliver: (recipient: RunnerRecipient, ctx: DeliverContext) => Promise<DeliverResult> } | { ok: false; reason: string }
>;

export type MassTransportModules = {
  bindLiveMassDeliver: (input: {
    creatorId: string;
    wizard: MassWizard;
    sessions: unknown;
    env: NodeJS.ProcessEnv;
    names?: FanNames;
  }) => ReturnType<BindDeliver>;
  getOfSessionManager: () => Promise<unknown>;
};

/** Carga el transporte firmado solo con la compuerta abierta. Con ella cerrada no importa el módulo. */
export async function bindWizardMassDeliver(
  input: { creatorId: string; accountId: string | null | undefined; wizard: MassWizard; names: FanNames },
  env: MassEnv,
  loadTransport: () => Promise<MassTransportModules> = defaultLoadMassTransport,
): Promise<{ ok: true; deliver: (recipient: RunnerRecipient, ctx: DeliverContext) => Promise<DeliverResult> } | { ok: false; reason: string }> {
  if (!massSendGate(input.accountId, env).open) {
    return { ok: false, reason: "FANLINK_ENABLE_MASS_SEND está apagado." };
  }
  const mods = await loadTransport();
  return mods.bindLiveMassDeliver({
    creatorId: input.creatorId,
    wizard: input.wizard,
    sessions: await mods.getOfSessionManager(),
    env: process.env,
    names: input.names,
  });
}

async function defaultLoadMassTransport(): Promise<MassTransportModules> {
  const { bindLiveMassDeliver } = await import("../send/mass-transport-live.ts");
  const { getOfSessionManager } = await import("../../../src/lib/of-sessions-runtime.server.ts");
  return { bindLiveMassDeliver, getOfSessionManager } as MassTransportModules;
}

/** Cuánto espera el servidor a que termine un lanzamiento real antes de dejarlo seguir solo en segundo plano. */
export const LAUNCH_GRACE_MS = 3_000;

/**
 * Un masivo a muchos fans tarda minutos u horas (el cupo por minuto es bajo): la pantalla no puede esperar a que
 * acabe. Si termina dentro del plazo, devuelve su resultado; si no, devuelve `done: false` y el envío sigue en el
 * servidor (con su candado, su reserva por fan y su log). Un error posterior se pasa a `onError`, nunca se pierde en silencio.
 */
export function settleOrDetach<T>(work: Promise<T>, graceMs: number, onError: (error: unknown) => void): Promise<{ done: true; value: T } | { done: false }> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      resolve({ done: false });
    }, graceMs);
    work.then(
      (value) => {
        if (late) return;
        clearTimeout(timer);
        resolve({ done: true, value });
      },
      (error: unknown) => {
        clearTimeout(timer);
        if (late) onError(error);
        else reject(error);
      },
    );
  });
}

export type DryRunResult = { status: "simulado"; fans: number; who: string[]; text: string; blocked: string | null };

export type LaunchOutcome = RunnerResult | DryRunResult;

export const LAUNCH_BUSY = "Este masivo ya se está enviando (otra pestaña o persona). Si el envío se cortó, espera hasta 10 minutos y vuelve a intentarlo.";

/** Quién lanza, en el log: 8 hex del sha256, no el userId en claro. */
export function shortWho(userId: string): string {
  return createHash("sha256").update(userId).digest("hex").slice(0, 8);
}

/**
 * En seco salvo FANLINK_MASS_DRY_RUN=false (exactamente).
 * TRUE, 1, yes, true, vacío o sin definir: 0 envíos, aunque pidan el real.
 */
export function massDryRunForced(env: { FANLINK_MASS_DRY_RUN?: string }): boolean {
  return env.FANLINK_MASS_DRY_RUN !== "false";
}

/** Cuenta en el log: solo los 8 primeros hex. */
export function shortAccount(id: string): string {
  return id.replace(/[^0-9a-f]/gi, "").slice(0, 8).toLowerCase() || "sin-id";
}

type Preflight = {
  creatorId: string;
  /** UUID de of_session_account.id. Null si no hay sesión: la compuerta queda cerrada. */
  accountId: string | null;
  wizard: MassWizard;
  rows: TrackingRow[];
  pending: TrackingRow[];
  maxFans: number | null;
  gateReason: string | null;
  block: string | null;
};

/**
 * Los medios se vuelven a mirar al lanzar (no solo al guardar): siguen en la bóveda de esta creadora y ninguno ha
 * pasado a NO VENDER (ni cuelga de una carpeta NO VENDER) desde que se guardó el masivo. Sin medios no toca la base.
 */
async function mediaBlock(sql: ReadSql, creatorId: string, wizard: MassWizard): Promise<string | null> {
  const media = [...new Set(wizard.messages.flatMap((piece) => piece.vaultIds))];
  if (media.length === 0) return null;
  const sale = await loadSaleContext(sql, creatorId, media);
  if (sale.missing.length) return missingVaultMediaError(sale.missing);
  if (sale.sales.some((item) => itemSaleBlocked(item))) return "Un medio está en NO VENDER. Quítalo del masivo.";
  return null;
}

export async function massPreflight(sql: ReadSql, draftId: string, env: LaunchEnv): Promise<Preflight | null> {
  const meta = await readDraftMeta(sql, draftId);
  const loaded = await loadWizardDraft(sql, draftId);
  if (!meta || !loaded) return null;
  const rows = await loadRecipients(sql, draftId);
  const pending = rows.filter((row) => row.state === "pendiente");
  const wizard = loaded.wizard;
  const maxFans = massTestMaxFans(env.FANLINK_MASS_TEST_MAX_FANS);
  // FANLINK_MASS_TEST_ACCOUNTS compara el UUID de la sesión (account.id), no el creatorId del CRM.
  const accountId = await sessionAccountId(sql, meta.creatorId);
  const gate = massSendGate(accountId, env);
  const block =
    meta.runState === "cancelado"
      ? "El masivo está cancelado."
      : (await mediaBlock(sql, meta.creatorId, wizard)) ??
        massLaunchBlock({
          recipients: pending.length,
          messages: wizard.messages.length,
          unsend: wizard.unsend.enabled,
          tagged: wizard.tagCreatorIds.length,
          maxFans,
          alreadyUsed: await countMassTestUse(sql, meta.creatorId),
        });
  return { creatorId: meta.creatorId, accountId, wizard, rows, pending, maxFans, gateReason: gate.open ? null : gate.reason, block };
}

export async function runMassLaunch(
  sql: ReadSql,
  input: {
    draftId: string;
    actorId: string;
    env: LaunchEnv;
    mode: "prueba" | "real";
    bind: BindDeliver;
    names: (creatorId: string) => Promise<FanNames>;
    log?: (line: string) => void;
    lockId?: string;
  },
): Promise<LaunchOutcome> {
  const mode = input.mode === "real" && !massDryRunForced(input.env) ? "real" : "prueba";
  const pre = await massPreflight(sql, input.draftId, input.env);
  const log = (outcome: LaunchOutcome, fans: number, creatorId: string) => {
    const counts = outcome.status === "simulado" || outcome.status === "bloqueado"
      ? "enviados=0 comprobar=0 fallidos=0"
      : `enviados=${outcome.sent} comprobar=${outcome.check} fallidos=${outcome.failed}`;
    const why = outcome.status === "bloqueado" ? outcome.reason : outcome.status === "simulado" ? outcome.blocked : "reason" in outcome ? outcome.reason : null;
    input.log?.(
      `[fanlink:masivo] lanzamiento borrador=${input.draftId} cuenta=${shortAccount(creatorId)} fans=${fans} modo=${mode} resultado=${outcome.status} ${counts} quien=${shortWho(input.actorId)}${why ? ` motivo="${why.replace(/"/g, "'").slice(0, 120)}"` : ""}`,
    );
  };
  if (!pre) {
    const outcome: LaunchOutcome = { status: "bloqueado", reason: "Ese masivo no existe.", attempted: 0 };
    log(outcome, 0, "");
    return outcome;
  }
  // Aunque luego no se envíe: un fan atascado en «enviando» (caída en el último, barrera cerrada al relanzar)
  // pasa a «comprobar» si el candado está libre o caducado. Si un lanzamiento vivo lo sigue teniendo, no se toca.
  const stuck = await recoverStuckRecipients(sql, input.draftId);
  if (mode === "prueba") {
    const names = await input.names(pre.creatorId);
    const piece = pre.wizard.messages[0];
    const label = (fanKey: string) => {
      const fan = names.get(fanKey);
      return fan?.nickname?.trim() || fan?.name?.trim() || fanKey;
    };
    const firstFan = pre.pending[0];
    const outcome: DryRunResult = {
      status: "simulado",
      fans: pre.pending.length,
      who: pre.pending.slice(0, 50).map((row) => label(row.fanKey)),
      text: piece && firstFan ? fillMassName(piece.body, names.get(firstFan.fanKey) ?? { name: null, nickname: null }) : "",
      blocked: pre.gateReason ?? pre.block,
    };
    log(outcome, outcome.fans, pre.accountId ?? pre.creatorId);
    return outcome;
  }
  const blocked = (reason: string): LaunchOutcome => {
    const outcome: LaunchOutcome = { status: "bloqueado", reason, attempted: 0 };
    log(outcome, pre.pending.length, pre.accountId ?? pre.creatorId);
    return outcome;
  };
  if (pre.gateReason) return blocked(pre.gateReason);
  if (pre.block) return blocked(pre.block);
  const lockId = input.lockId ?? randomUUID();
  if (!(await acquireLaunchLock(sql, input.draftId, lockId))) return blocked(LAUNCH_BUSY);
  try {
    const stuckAfterLock = stuck + (await recoverStuckRecipients(sql, input.draftId, lockId));
    const names = await input.names(pre.creatorId);
    const bound = await input.bind({ creatorId: pre.creatorId, accountId: pre.accountId, wizard: pre.wizard, names });
    if (!bound.ok) return blocked(bound.reason);
    const rows = await loadRecipients(sql, input.draftId);
    const meta = await readDraftMeta(sql, input.draftId);
    const outcome = await runMassBatch({
      accountId: pre.accountId ?? "",
      env: input.env,
      runState: meta?.runState ?? "cancelado",
      recipients: rows.map((row) => ({ fanKey: row.fanKey, state: row.state, priceCents: row.priceCents })),
      currentState: async () => (await readDraftMeta(sql, input.draftId))?.runState ?? "cancelado",
      holdLock: () => touchLaunchLock(sql, input.draftId, lockId),
      claim: (fanKey) => claimRecipient(sql, { draftId: input.draftId, creatorId: pre.creatorId, fanKey, lockId, maxFans: pre.maxFans }),
      deliver: bound.deliver,
      record: async (fanKey, state, error, messageId) => {
        await recordRecipient(sql, input.draftId, fanKey, state, error, messageId);
      },
    });
    const final: LaunchOutcome = stuckAfterLock && outcome.status !== "bloqueado" ? { ...outcome, check: outcome.check + stuckAfterLock } : outcome;
    log(final, rows.filter((row) => row.state === "pendiente").length, pre.accountId ?? pre.creatorId);
    return final;
  } finally {
    await releaseLaunchLock(sql, input.draftId, lockId);
  }
}
