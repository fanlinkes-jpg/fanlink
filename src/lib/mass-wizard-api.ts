import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { MassRow } from "@/lib/mass/wizard";
import type { LaunchPrompt, LaunchReply, TrackingView, WizardPreview, WizardRequest } from "./mass-wizard.server";
import type { AutoRow } from "../../server/of-sessions/campaigns/auto-message-store.ts";
import type { AutoMessage } from "@/lib/mass/auto";
import type { MassReportRow } from "@/lib/mass/report";
import type { MassUnsendResult } from "../../server/of-sessions/campaigns/mass-unsend.ts";
import type { MassWizard } from "@/lib/mass/wizard";

export type { AutoRow, LaunchPrompt, LaunchReply, TrackingView, WizardPreview, WizardRequest, MassReportRow, MassUnsendResult };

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

/** Paso 1 de «Enviar ahora» (solo dueña o admin): resumen y código de 2 minutos. No envía nada. */
export const prepareMassLaunch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string }) => input)
  .handler(async ({ context, data }): Promise<LaunchPrompt> => {
    const { prepareMassLaunchView } = await import("./mass-wizard.server");
    return prepareMassLaunchView(context.userId, data);
  });

/** Paso 2: «prueba» no envía nada y dice a quién iría; «real» pasa por la compuerta de masivos (apagada por defecto). */
export const confirmMassLaunch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; token: string; mode: "prueba" | "real" }) => input)
  .handler(async ({ context, data }): Promise<LaunchReply> => {
    const { confirmMassLaunchView } = await import("./mass-wizard.server");
    return confirmMassLaunchView(context.userId, data);
  });

/** «Salió» / «No salió» en un destinatario por comprobar. Solo dueña o admin. */
export const resolveMassCheck = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; fanKey: string; action: "salio" | "no-salio"; confirmed?: boolean }) => input)
  .handler(async ({ context, data }): Promise<TrackingView> => {
    const { resolveCheckView } = await import("./mass-wizard.server");
    return resolveCheckView(context.userId, data);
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

export const listMassReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ rows: MassReportRow[] }> => {
    const { listMassReportView } = await import("./mass-wizard.server");
    return listMassReportView(context.userId);
  });

export const cancelMass = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string }) => input)
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const { cancelMassView } = await import("./mass-wizard.server");
    return cancelMassView(context.userId, data);
  });

export const unsendMass = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; confirmed: boolean }) => input)
  .handler(async ({ context, data }): Promise<MassUnsendResult> => {
    const { unsendMassView } = await import("./mass-wizard.server");
    return unsendMassView(context.userId, data);
  });

export const copyMassWizard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string }) => input)
  .handler(async ({ context, data }): Promise<{ creatorId: string; wizard: MassWizard }> => {
    const { copyWizardView } = await import("./mass-wizard.server");
    return copyWizardView(context.userId, data);
  });
