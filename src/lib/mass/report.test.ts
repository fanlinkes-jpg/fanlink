import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canCancelReportRow,
  canUnsendReportRow,
  unsendConfirmText,
  unsendResultText,
  copyNameOf,
  creatorAverage,
  EMPTY_REPORT_FILTER,
  filterReportRows,
  formatMetric,
  paginateReportRows,
  csvEscape,
  reportCsv,
  sentToLabel,
  sortReportRows,
  statusLabel,
  summarizeReport,
  type MassReportRow,
} from "./report.ts";

function row(patch: Partial<MassReportRow> = {}): MassReportRow {
  return {
    id: "m1",
    source: "masivo",
    kind: "prioritario",
    creatorId: "c1",
    name: "Viernes",
    body: "Hola {name}",
    messages: [{ body: "Hola {name}", attachments: 1, delayMinutes: 0 }],
    sendAt: "2026-12-02T10:00:00.000Z",
    createdAt: "2026-12-01T10:00:00.000Z",
    startsAt: null,
    endsAt: null,
    senderName: "Ana",
    attachments: 1,
    status: "programado",
    trigger: null,
    triggerId: null,
    minPriceCents: null,
    maxPriceCents: null,
    enviados: 2,
    vistos: null,
    comprados: null,
    ingresosCents: null,
    sentTo: "Fans",
    recipients: 3,
    canceledBy: null,
    canceledAt: null,
    anulables: 0,
    anulados: 0,
    ...patch,
  };
}

test("el resumen del filtro no inventa vistos, compras ni ingresos", () => {
  const summary = summarizeReport([row(), row({ id: "m2", enviados: 4, kind: "general" })]);
  assert.equal(summary.enviados, 6);
  assert.equal(summary.vistos, null);
  assert.equal(summary.comprados, null);
  assert.equal(summary.ingresosCents, null);
  assert.equal(summary.openRate, null);
  assert.equal(summary.buyRate, null);
  assert.equal(summary.revenuePerSent, null);
  assert.equal(formatMetric(null, "pct"), "Sin datos");
});

test("las pestañas y el filtro por creadora recortan la tabla; el CSV dice Sin datos", () => {
  const rows = [
    row(),
    row({ id: "g1", kind: "general", creatorId: "c2", body: "Gratis" }),
    row({ id: "a1", kind: "automatico", source: "automatico", status: "guardado", trigger: "Online" }),
  ];
  assert.equal(filterReportRows(rows, { ...EMPTY_REPORT_FILTER, tab: "prioritarios" }, "Europe/Madrid").length, 1);
  assert.equal(filterReportRows(rows, { ...EMPTY_REPORT_FILTER, tab: "generales" }, "Europe/Madrid")[0]?.id, "g1");
  assert.equal(filterReportRows(rows, { ...EMPTY_REPORT_FILTER, tab: "automaticos" }, "Europe/Madrid")[0]?.id, "a1");
  assert.equal(filterReportRows(rows, { ...EMPTY_REPORT_FILTER, tab: "prioritarios", creatorId: "c2" }, "Europe/Madrid").length, 0);
  const csv = reportCsv(rows);
  assert.match(csv, /Sin datos/);
  assert.equal(csv.includes("0,0,0"), false);
  assert.equal(paginateReportRows(rows, 1, 2).pages, 2);
  const sorted = sortReportRows(rows, { key: "createdAt", dir: "asc" });
  assert.equal(sorted[0]?.id, "m1");
});

test("cancelar solo en pendientes, programados o en curso; el enviado no se cancela", () => {
  assert.equal(canCancelReportRow(row({ status: "programado" })), true);
  assert.equal(canCancelReportRow(row({ status: "enviando" })), true);
  assert.equal(canCancelReportRow(row({ status: "enviado" })), false);
  assert.equal(canCancelReportRow(row({ status: "cancelado" })), false);
  assert.equal(canCancelReportRow(row({ source: "automatico", kind: "automatico", status: "guardado" })), false);
  assert.equal(statusLabel(row({ status: "cancelado", canceledBy: "Ana" })), "Cancelado | por Ana");
  assert.equal(copyNameOf("Viernes"), "Copia de Viernes");
  assert.equal(sentToLabel({ all: true, include: [] }), "Todos los fans");
});

test("la media de la creadora deja en Sin datos lo que no viene de OnlyFans", () => {
  const avg = creatorAverage([row(), row({ id: "m2", enviados: 4 })], "c1");
  assert.equal(avg.n, 2);
  assert.equal(avg.enviados, 3);
  assert.equal(avg.vistos, null);
  assert.equal(avg.ingresosCents, null);
});

test("el CSV no deja fórmulas: = + - @ y tabulador al principio van como texto", () => {
  assert.equal(csvEscape("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvEscape("+34 600"), "'+34 600");
  assert.equal(csvEscape("-5"), "'-5");
  assert.equal(csvEscape("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvEscape("\tHola"), "'\tHola");
  assert.equal(csvEscape("Hola, baby"), '"Hola, baby"');
  assert.equal(csvEscape("Hola"), "Hola");
});

test("«Anular envío» solo en masivos con mensajes enviados con id, y textos en español llano", () => {
  assert.equal(canUnsendReportRow(row({ status: "enviado", anulables: 2 })), true);
  assert.equal(canUnsendReportRow(row({ status: "enviado", anulables: 0 })), false);
  assert.equal(canUnsendReportRow(row({ status: "cancelado", anulables: 1 })), true);
  assert.equal(canUnsendReportRow(row({ source: "automatico", kind: "automatico", status: "guardado", anulables: 1 })), false);
  assert.match(unsendConfirmText(row({ status: "enviado", anulables: 1 })), /recibieron 1 fan\./);
  assert.doesNotMatch(unsendConfirmText(row({ status: "enviado", anulables: 2 })), /se para el envío/);
  assert.match(unsendConfirmText(row({ status: "enviando", anulables: 2 })), /También se para el envío/);
  assert.equal(unsendResultText({ anulados: 2, fallidos: 1, pendientes: 0 }), "Anulados en OnlyFans: 2. No anulados: 1.");
  assert.equal(
    unsendResultText({ anulados: 0, fallidos: 0, pendientes: 3, sinId: 2, enCurso: 4 }),
    "Anulados en OnlyFans: 0. Faltan 3: pulsa «Anular envío» otra vez. Sin id de mensaje de OnlyFans (no se pueden anular desde aquí): 2. Otra persona está anulando 4 ahora mismo: espera y mira el informe.",
  );
});
