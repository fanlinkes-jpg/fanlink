import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { MassRow } from "@/lib/mass/wizard";
import type { RunnerResult } from "@/lib/mass/runner";
import type { TrackingView, WizardPreview, WizardRequest } from "./mass-wizard.server";
import type { AutoRow } from "../../server/of-sessions/campaigns/auto-message-store.ts";
import type { AutoMessage } from "@/lib/mass/auto";

export type { AutoRow, TrackingView, WizardPreview, WizardRequest };

export const previewWizard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: WizardRequest) => input)
  .handler(async ({ context, data }): Promise<WizardPreview> => {
    const { previewWizardView } = await import("./mass-wizard.server");
    return previewWizardView(context.userId, data);
  });

export const saveWizard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: WizardRequest) => input)
  .handler(async ({ context, data }): Promise<{ id: string; recipients: number }> => {
    const { saveWizardView } = await import("./mass-wizard.server");
    return saveWizardView(context.userId, data);
  });

export const listMassMessages = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ rows: MassRow[] }> => {
    const { listMassView } = await import("./mass-wizard.server");
    return listMassView(context.userId);
  });

export const massTracking = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string }) => input)
  .handler(async ({ context, data }): Promise<TrackingView> => {
    const { trackingView } = await import("./mass-wizard.server");
    return trackingView(context.userId, data);
  });

export const setMassRunState = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; action: "pausar" | "reanudar" }) => input)
  .handler(async ({ context, data }): Promise<TrackingView> => {
    const { setRunStateView } = await import("./mass-wizard.server");
    return setRunStateView(context.userId, data);
  });

/** Pasa por la compuerta de masivos. Hoy siempre vuelve «bloqueado». */
export const launchMass = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string }) => input)
  .handler(async ({ context, data }): Promise<RunnerResult> => {
    const { launchMassView } = await import("./mass-wizard.server");
    return launchMassView(context.userId, data);
  });

export const listAutoMessages = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ rows: AutoRow[] }> => {
    const { listAutoView } = await import("./mass-wizard.server");
    return listAutoView(context.userId);
  });

/** Guarda la plantilla del automático. No hay motor: no se dispara ni se envía nada. */
export const saveAutoMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: AutoMessage) => input)
  .handler(async ({ context, data }): Promise<{ id: string }> => {
    const { saveAutoView } = await import("./mass-wizard.server");
    return saveAutoView(context.userId, data);
  });

export const deleteAutoMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string }) => input)
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const { deleteAutoView } = await import("./mass-wizard.server");
    return deleteAutoView(context.userId, data);
  });
