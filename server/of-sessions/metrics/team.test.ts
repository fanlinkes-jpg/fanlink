import assert from "node:assert/strict";
import { test } from "node:test";
import { chatterReports, type TeamMessage } from "./team.ts";

function message(partial: Partial<TeamMessage> & Pick<TeamMessage, "at" | "fromFan" | "authorId">): TeamMessage {
  return {
    creatorId: "c-alba",
    threadKey: "7",
    fanKey: "7",
    priceCents: null,
    purchased: null,
    ...partial,
  };
}

test("la venta cae en quien escribió el mensaje", () => {
  const [report] = chatterReports({
    sales: [
      { creatorId: "c-alba", fanKey: "7", at: "2026-11-03T15:00:00.000Z", grossCents: 800, kind: "tip" },
      { creatorId: "c-otra", fanKey: "9", at: "2026-11-03T15:00:00.000Z", grossCents: 999, kind: "ppv" },
    ],
    messages: [
      message({ at: "2026-11-03T14:00:00.000Z", fromFan: false, authorId: "e-1" }),
      message({ at: "2026-11-05T10:00:00.000Z", fromFan: true, authorId: null }),
      message({ at: "2026-11-05T10:05:00.000Z", fromFan: false, authorId: "e-1", priceCents: 500, purchased: true }),
    ],
  });
  assert.equal(report?.userId, "e-1");
  assert.equal(report?.grossCents, 800);
  assert.equal(report?.ppvSent, 1);
  assert.equal(report?.ppvBought, 1);
  assert.equal(report?.firstReplyMinutes, 5);
  assert.equal(report?.threads, 1);
});

test("sin autor no se inventa un cero", () => {
  const reports = chatterReports({ sales: [], messages: [] });
  assert.equal(reports.length, 0);
});

test("ventas de las notificaciones: se atribuyen sin duplicar lo que ya consta en el chat o en los movimientos", async () => {
  const { noticeSales, attributeSales } = await import("./team.ts");
  const messages = [
    { key: "m1", creatorId: "c1", threadKey: "f1", fanKey: "f1", at: "2026-11-20T10:00:00Z", fromFan: false, priceCents: 1_000, purchased: true, authorId: "u-a", authorName: "Ana" },
    { key: "m2", creatorId: "c1", threadKey: "f2", fanKey: "f2", at: "2026-11-20T11:00:00Z", fromFan: false, priceCents: 2_000, purchased: null, authorId: "u-b", authorName: "Bea" },
  ];
  const sales = [{ key: "tx:1", creatorId: "c1", fanKey: "f3", at: "2026-11-21T10:00:00Z", grossCents: 500, kind: "tip" as const }];
  const extra = noticeSales([
    // Ya es el mensaje comprado m1: no se cuenta otra vez.
    { key: "n1", creatorId: "c1", fanKey: "f1", at: "2026-11-20T10:30:00Z", grossCents: 1_000, kind: "ppv" },
    // Solo en notificaciones: va a quien envió el PPV de ese precio (Bea).
    { key: "n2", creatorId: "c1", fanKey: "f2", at: "2026-11-20T12:00:00Z", grossCents: 2_000, kind: "ppv" },
    // Misma propina que el movimiento tx:1 (±10 min): no se duplica.
    { key: "n3", creatorId: "c1", fanKey: "f3", at: "2026-11-21T10:05:00Z", grossCents: 500, kind: "tip" },
    // Otra creadora con el mismo fan: nunca se mezcla.
    { key: "n4", creatorId: "c2", fanKey: "f2", at: "2026-11-20T12:00:00Z", grossCents: 2_000, kind: "ppv" },
  ], messages, sales);
  assert.deepEqual(extra.map((sale) => sale.key), ["notif:c1:n2", "notif:c2:n4"]);
  const attributed = attributeSales({ messages, sales: extra });
  assert.equal(attributed.find((row) => row.saleKey === "notif:c1:n2")?.chatterId, "u-b");
  assert.equal(attributed.find((row) => row.saleKey === "notif:c2:n4")?.chatterId, null);
});
