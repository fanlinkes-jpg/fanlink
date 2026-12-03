import assert from "node:assert/strict";
import { test } from "node:test";
import { FrameSender } from "../live/frame-sender.ts";
import { formatMadridStamp, FrameStats } from "../live/frame-stats.ts";
import { SharpStill } from "../live/sharp.ts";

test("el log de fotogramas separa 1x/2x, cuenta capturas y lleva hora de Madrid, y no sale sin actividad", () => {
  const at = Date.parse("2026-12-02T00:34:12+01:00");
  const stats = new FrameStats(at - 10_000, 10_000);
  assert.equal(stats.report("acc", 60, at - 5_000), null);
  stats.sentFrame(20 * 1024, at, "1x");
  stats.sentFrame(40 * 1024, at, "2x");
  stats.sharpCapture();
  stats.replacedFrame();
  stats.sharpSkip();
  stats.sharpSkip();
  const line = stats.report("acc", 60, at);
  assert.equal(line, "[fanlink:live] fotogramas cuenta=acc enviados-1x=1 enviados-2x=1 capturas-nitida=1 kb-medio=30 descartados=1 nitida-omitida=2 kb-max=40 input-a-cambio-ms=sin-gestos intervalos=0 calidad=60 segundos=10 hora=2026-12-02T00:34:12+01:00");
  // Se reinicia y sin actividad no escribe.
  assert.equal(stats.report("acc", 60, at + 10_000), null);
  assert.ok(!/cookie|token|password/i.test(line ?? ""));
});

test("la hora del log de fotogramas usa Europe/Madrid con offset de verano", () => {
  const at = Date.parse("2026-07-01T12:00:00+02:00");
  assert.equal(formatMadridStamp(new Date(at)), "2026-07-01T12:00:00+02:00");
});

test("la captura nítida no se pide con el socket ocupado y se reintenta cuando se vacía", async () => {
  let busy = true;
  let captures = 0;
  let skips = 0;
  const delivered: Buffer[] = [];
  const still = new SharpStill(
    async () => {
      captures += 1;
      return Buffer.from("2x");
    },
    (jpeg) => delivered.push(jpeg),
    10,
    () => !busy,
    () => {
      skips += 1;
    },
  );
  still.touch();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(captures, 0, "con datos pendientes no se captura");
  assert.ok(skips >= 2);
  busy = false;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(captures, 1);
  assert.equal(delivered.length, 1);
  still.stop();
});

test("con el buffer lleno el último fotograma espera y sale al vaciarse, sin perderse", async () => {
  const sent: Buffer[] = [];
  const socket = { readyState: 1, OPEN: 1, bufferedAmount: 500_000, send: (data: Buffer) => sent.push(data) };
  let replaced = 0;
  const out = new FrameSender(socket, { onSent: () => undefined, onReplaced: () => (replaced += 1) }, 180_000, 5);
  out.push(Buffer.from("a"));
  out.push(Buffer.from("b"));
  out.push(Buffer.from("c"));
  assert.equal(sent.length, 0);
  assert.equal(replaced, 2, "solo se sustituyen los viejos que seguían esperando");
  socket.bufferedAmount = 0;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(sent.map((item) => item.toString()), ["c"]);
  out.push(Buffer.from("d"));
  assert.equal(sent.length, 2, "con el buffer libre sale al momento");
  out.stop();
});

test("mide el tiempo desde el gesto hasta el siguiente fotograma 1x (puede ser un cambio ajeno)", () => {
  const stats = new FrameStats(0, 1_000);
  stats.input(100);
  stats.input(120);
  // Este 1x cierra el reloj aunque el cambio no lo haya causado el gesto.
  stats.sentFrame(10 * 1024, 180, "1x");
  stats.input(300);
  stats.sentFrame(10 * 1024, 320, "1x");
  const line = stats.report("acc", 80, 1_000) ?? "";
  assert.match(line, /input-a-cambio-ms=50\/80 /);
  assert.match(line, /intervalos=0 /);
});

test("una 2x o un gesto sin 1x no cuentan como cambio de pantalla", () => {
  const stats = new FrameStats(0, 1_000);
  stats.input(100);
  stats.sentFrame(40 * 1024, 200, "2x");
  stats.input(400);
  const line = stats.report("acc", 80, 1_000) ?? "";
  assert.match(line, /input-a-cambio-ms=sin-gestos /);
  assert.match(line, /intervalos=1 /);
});
