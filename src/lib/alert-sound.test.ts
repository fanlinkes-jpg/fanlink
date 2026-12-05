import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALERT_CHIME_DURATION_S,
  ALERT_SOUND_GAP_MS,
  canPlayAlertSound,
  decideAlertSound,
  renderAlertChimePcm,
} from "./alert-sound.ts";

test("el sonido respeta la casilla y no se encadena si llegan avisos juntos", () => {
  assert.equal(decideAlertSound({ enabled: false, now: 10_000, lastPlayedAt: null }), "disabled");
  assert.equal(decideAlertSound({ enabled: true, now: 10_000, lastPlayedAt: null }), "play");
  assert.equal(decideAlertSound({ enabled: true, now: 10_000, lastPlayedAt: 9_000 }), "too-soon");
  assert.equal(decideAlertSound({ enabled: true, now: 10_000, lastPlayedAt: 10_000 - ALERT_SOUND_GAP_MS }), "play");
  assert.equal(decideAlertSound({ enabled: true, now: 10_000, lastPlayedAt: 9_800, force: true }), "play");
  assert.equal(canPlayAlertSound(1_500, 0), true);
  assert.equal(canPlayAlertSound(1_499, 0), false);
});

test("el timbre dura entre 300 y 450 ms, arranca suave y no satura", () => {
  assert.ok(ALERT_CHIME_DURATION_S >= 0.3 && ALERT_CHIME_DURATION_S <= 0.45);
  const rate = 44_100;
  const pcm = renderAlertChimePcm(rate);
  assert.equal(pcm.length, Math.ceil(ALERT_CHIME_DURATION_S * rate));
  const startAbs = Math.abs(pcm[0]!);
  assert.ok(startAbs < 0.02, `el ataque debe partir casi en silencio, era ${startAbs}`);
  let peak = 0;
  let energy = 0;
  const mid = Math.floor(pcm.length / 2);
  let firstHalf = 0;
  let secondHalf = 0;
  for (let i = 0; i < pcm.length; i++) {
    const abs = Math.abs(pcm[i]!);
    if (abs > peak) peak = abs;
    energy += abs;
    if (i < mid) firstHalf += abs;
    else secondHalf += abs;
  }
  assert.ok(energy > 10, "el timbre no puede ser silencio");
  assert.ok(peak > 0.05 && peak <= 0.35, `volumen moderado, pico ${peak}`);
  assert.ok(firstHalf > 0 && secondHalf > 0, "las dos notas tienen que sonar");
});
