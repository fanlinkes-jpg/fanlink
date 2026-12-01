import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { startLiveCast } from "../live/session.ts";

type Sent = { method: string; params?: Record<string, unknown> };

function fakeLive(options: { password?: () => boolean } = {}) {
  let current = "https://onlyfans.com/my/notifications";
  const sent: Sent[] = [];
  const cdp = Object.assign(new EventEmitter(), {
    async send(method: string, params?: Record<string, unknown>) {
      sent.push({ method, params });
      return {};
    },
    async detach() {},
  });
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  const mainFrame = {};
  const page = {
    on(event: string, fn: (...args: any[]) => void) {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    },
    off() {},
    url: () => current,
    mainFrame: () => mainFrame,
    async goto() {},
    async addInitScript() {},
    async evaluate() {
      return false;
    },
    async close() {},
    locator: () => ({ count: async () => (options.password?.() ? 1 : 0) }),
  };
  const context = {
    pages: () => [page],
    browser: () => ({ version: () => "158.0.0.0" }),
    newCDPSession: async () => cdp,
    cookies: async () => [],
  };
  const document = async (text: string, where = "https://onlyfans.com/my/notifications", headers: Record<string, string> = {}) => {
    current = where;
    for (const fn of handlers.get("response") ?? []) {
      fn({
        url: () => where,
        status: () => 200,
        headers: () => headers,
        text: async () => text,
        request: () => ({ resourceType: () => "document", frame: () => mainFrame, method: () => "GET" }),
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  };
  const overrides = () => sent.filter((item) => item.method === "Emulation.setDeviceMetricsOverride").map((item) => item.params as Record<string, number>);
  return { context, document, overrides, sent };
}

async function open(fake: ReturnType<typeof fakeLive>) {
  return startLiveCast({
    context: fake.context as never,
    accountId: "acc-vista",
    threadKey: "",
    fanKey: null,
    accountUserId: null,
    section: "notifications",
    onFrame: () => undefined,
    onFile: () => undefined,
    onOwnMessage: () => undefined,
  });
}

const resize = { type: "resize" as const, width: 775, height: 885 };

test("con la sesión iniciada la vista sigue el tamaño del panel y no toca screen", async () => {
  const fake = fakeLive();
  const cast = await open(fake);
  try {
    await cast.send(resize);
    const [metrics] = fake.overrides();
    assert.equal(fake.overrides().length, 1);
    assert.equal(metrics.width, 775);
    assert.equal(metrics.height, 885);
    assert.equal(metrics.screenWidth, 1920);
    assert.equal(metrics.screenHeight, 1080);
    assert.equal(metrics.deviceScaleFactor, 1);
    // El mismo tamaño no reinicia nada.
    await cast.send(resize);
    assert.equal(fake.overrides().length, 1);
    // Límites de antes.
    await cast.send({ type: "resize", width: 100, height: 100 });
    assert.deepEqual([fake.overrides()[1].width, fake.overrides()[1].height], [320, 240]);
    await cast.send({ type: "resize", width: 5000, height: 5000 });
    assert.deepEqual([fake.overrides()[2].width, fake.overrides()[2].height], [2560, 1600]);
  } finally {
    await cast.stop();
  }
});

test("con el reto de Cloudflare queda fijo en 1440x900 y al pasar sigue el panel", async () => {
  const fake = fakeLive();
  const cast = await open(fake);
  try {
    await fake.document("<title>Just a moment</title>");
    await cast.send(resize);
    assert.equal(fake.overrides().length, 0, "con reto no se toca el viewport del contexto");
    await fake.document("<html>notificaciones</html>");
    const [metrics] = fake.overrides();
    assert.equal(fake.overrides().length, 1);
    assert.deepEqual([metrics.width, metrics.height], [775, 885]);
  } finally {
    await cast.stop();
  }
});

test("si vuelve el login queda fijo otra vez y al volver la sesión sigue el panel", async () => {
  const fake = fakeLive();
  const cast = await open(fake);
  try {
    await cast.send(resize);
    assert.deepEqual([fake.overrides()[0].width, fake.overrides()[0].height], [775, 885]);
    // OnlyFans enseña el login en la raíz, fuera de las zonas permitidas.
    await fake.document("<h1>Log in to OnlyFans</h1>", "https://onlyfans.com/");
    const fixed = fake.overrides()[1];
    assert.deepEqual([fixed.width, fixed.height], [1440, 900]);
    assert.deepEqual([fixed.screenWidth, fixed.screenHeight], [1920, 1080]);
    // En login el cambio de panel solo se recuerda.
    await cast.send({ type: "resize", width: 800, height: 700 });
    assert.equal(fake.overrides().length, 2);
    await fake.document("<html>notificaciones</html>");
    const back = fake.overrides()[2];
    assert.deepEqual([back.width, back.height], [800, 700]);
  } finally {
    await cast.stop();
  }
});

test("al cerrar la sala la pestaña vuelve al viewport de la huella", async () => {
  const fake = fakeLive();
  const cast = await open(fake);
  await cast.send(resize);
  await cast.stop();
  const last = fake.overrides().at(-1)!;
  assert.deepEqual([last.width, last.height], [1440, 900]);
  assert.deepEqual([last.screenWidth, last.screenHeight], [1920, 1080]);
});

test("un campo de contraseña visible fija el viewport y al desaparecer sigue el panel", async () => {
  let password = false;
  const fake = fakeLive({ password: () => password });
  const cast = await open(fake);
  try {
    await cast.send(resize);
    password = true;
    await fake.document("<html>formulario</html>");
    const fixed = fake.overrides()[1];
    assert.deepEqual([fixed.width, fixed.height], [1440, 900]);
    password = false;
    await fake.document("<html>notificaciones</html>");
    const back = fake.overrides()[2];
    assert.deepEqual([back.width, back.height], [775, 885]);
  } finally {
    await cast.stop();
  }
});

test("redimensionar o cambiar a login no para ni reinicia el screencast, y el resize no sube los fps", async () => {
  const fake = fakeLive();
  const cast = await open(fake);
  try {
    const starts = () => fake.sent.filter((item) => item.method === "Page.startScreencast").length;
    const stops = () => fake.sent.filter((item) => item.method === "Page.stopScreencast").length;
    assert.equal(starts(), 1);
    await cast.send(resize);
    await cast.send({ type: "resize", width: 900, height: 700 });
    await fake.document("<h1>Log in to OnlyFans</h1>", "https://onlyfans.com/");
    await fake.document("<html>notificaciones</html>");
    assert.ok(fake.overrides().length >= 3);
    assert.equal(starts(), 1, "ni el panel ni el login reinician el stream");
    assert.equal(stops(), 0);
    const quality = fake.sent.find((item) => item.method === "Page.startScreencast")?.params?.quality;
    assert.equal(quality, 80);
  } finally {
    await cast.stop();
  }
});

test("un gesto avisa para medir input → fotograma y el resize no", async () => {
  const fake = fakeLive();
  let inputs = 0;
  const cast = await startLiveCast({
    context: fake.context as never,
    accountId: "acc-vista",
    threadKey: "",
    fanKey: null,
    accountUserId: null,
    section: "notifications",
    onFrame: () => undefined,
    onFile: () => undefined,
    onOwnMessage: () => undefined,
    onInput: () => {
      inputs += 1;
    },
  });
  try {
    await cast.send(resize);
    assert.equal(inputs, 0);
    await cast.send({ type: "wheel", x: 10, y: 10, canvasWidth: 775, canvasHeight: 885, deltaX: 0, deltaY: 100 });
    assert.equal(inputs, 1);
  } finally {
    await cast.stop();
  }
});
