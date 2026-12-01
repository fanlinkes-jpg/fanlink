import assert from "node:assert/strict";
import { test } from "node:test";
import { FrameSender } from "../live/frame-sender.ts";
import { FrameStats } from "../live/frame-stats.ts";
import { SharpStill } from "../live/sharp.ts";

test("el log de fotogramas da el KB medio y los descartados, y no sale sin actividad", () => {
  const stats = new FrameStats(0, 10_000);
  assert.equal(stats.report("acc", 60, 5_000), null);
  stats.sentFrame(20 * 1024);
  stats.sentFrame(40 * 1024);
  stats.replacedFrame();
  stats.sharpSkip();
  stats.sharpSkip();
  const line = stats.report("acc", 60, 10_000);
  assert.equal(line, "[fanlink:live] fotogramas cuenta=acc enviados=2 kb-medio=30 descartados=1 nitida-omitida=2 kb-max=40 input-a-fotograma-ms=sin-gestos calidad=60 segundos=10");
  // Se reinicia y sin actividad no escribe.
  assert.equal(stats.report("acc", 60, 20_000), null);
  assert.ok(!/cookie|token|password/i.test(line ?? ""));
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

test("mide el tiempo desde el gesto hasta el siguiente fotograma enviado", () => {
  const stats = new FrameStats(0, 1_000);
  stats.input(100);
  stats.input(120);
  stats.sentFrame(10 * 1024, 180);
  stats.input(300);
  stats.sentFrame(10 * 1024, 320);
  const line = stats.report("acc", 80, 1_000) ?? "";
  assert.match(line, /input-a-fotograma-ms=50\/80 /);
});
