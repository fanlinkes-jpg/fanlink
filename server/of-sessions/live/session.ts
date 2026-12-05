import type { BrowserContext, CDPSession, FileChooser, Frame, Page, Response } from "playwright";
import { chatPageUrl } from "../sync/chats.ts";
import { parseChatMessages } from "../sync/chats.ts";
import { markLivePage } from "./pages.ts";
import { liveChromeOrigin, widevineProbe } from "./chrome.ts";
import { hideLiveProcess, liveProcessHideEnabled, liveWindowTuckNeeded, tuckLiveWindow } from "./window.ts";
import { deskCommand, LIVE_BLOCKED_NOTICE, liveCastFps, liveCastQuality, liveCastStall, liveControlAllowed, liveFrameAllowed, liveFps, liveDeskPresentationSource, liveHistoryGuardSource, liveLog, liveOpenPageAllowed, livePageMetrics, liveQuality, liveSharpEnabled, liveViewportMode, LIVE_SHARP_QUALITY, liveSocketGuardSource, liveThreadClick, liveTypingEnabled, mapPointer, type DeskInput } from "./desk.ts";
import { lastLivePage, rememberLivePage, safeLivePage } from "./last-page.ts";
import { deskPageOpenPrefix, deskPagePathMatches, deskPageUrl, liveSectionPageUrl, parseDeskPage, type DeskPage, type DeskPageId, type LiveSection } from "./sections.ts";
import { BROWSER_FINGERPRINT, browserChannel } from "../sessions/browser-factory.ts";
import { isLiveChallengeText, isLiveLoginText, LIVE_CHALLENGE_NOTICE, LIVE_LOGIN_NOTICE } from "./challenge.ts";
import { loginUserAgentOverride } from "./fingerprint.ts";
import { nativeIdentityEnabled } from "../sessions/native-identity.ts";
import { captureSharp, SharpStill } from "./sharp.ts";
import { isSharpCaptureFrame, jpegPixelSize, ScreencastEcho, screencastFrameHash } from "./screencast-dedupe.ts";
import { isTargetClosedMessage, LIVE_CLOSED_NOTICE } from "./closed.ts";
import { clearancePresent, liveChallengeUrl, liveRequestTrace, liveViewDebug, vaultCdnTrace, vaultWebTrace } from "./debug.ts";
import { newArmedPage } from "../sessions/page-fingerprint.ts";

export type LiveFrame = { jpeg: Buffer; width: number; height: number; sharp?: boolean };

export type LiveCast = {
  send(input: DeskInput): Promise<void>;
  acceptFile(file: { name: string; mimeType: string; buffer: Buffer } | null): void;
  /** Cambia de entrada del menú de Operativa en la misma página del navegador. Sin efecto fuera de Operativa. */
  goto?(page: DeskPageId | null): Promise<void>;
  stop(): Promise<void>;
};

/** Prefijo de una zona cerrada que la dueña eligió en el menú. La guarda de la página lo lee en cada comprobación. */
function openPrefixSource(prefix: string): string {
  return `window.__fanlinkOpenPrefix = ${JSON.stringify(prefix)};`;
}


/** Tope para mirar el foco: un evaluate colgado no puede atrasar la captura nítida. */
export const TEXT_FOCUS_TIMEOUT_MS = 200;

/**
 * Campo de texto enfocado: se mira el `activeElement` de la página de arriba
 * y, si es un iframe, solo se baja a ese iframe (no a todos los frames).
 * Si la comprobación tarda más de `timeoutMs`, se da por enfocado (no capturar):
 * un timeout no puede tratar el campo como vacío y reabrir el bucle con el cursor.
 */
export async function pageTextFocused(page: Page, timeoutMs = TEXT_FOCUS_TIMEOUT_MS): Promise<boolean> {
  const check = async (): Promise<boolean> => {
    const handle = await page.mainFrame().evaluateHandle(() => document.activeElement);
    try {
      const element = handle.asElement();
      if (!element) return false;
      const tag = await element.evaluate((node) => (node as Element).tagName);
      if (tag === "IFRAME" || tag === "FRAME") {
        const child = await element.contentFrame();
        if (!child) return false;
        return await child.evaluate(() => {
          const node = document.activeElement as HTMLElement | null;
          if (!node) return false;
          const t = node.tagName;
          return t === "INPUT" || t === "TEXTAREA" || t === "SELECT" || node.isContentEditable;
        });
      }
      return await element.evaluate((node) => {
        const el = node as HTMLElement;
        const t = el.tagName;
        return t === "INPUT" || t === "TEXTAREA" || t === "SELECT" || el.isContentEditable;
      });
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      check().catch(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), Math.max(0, timeoutMs));
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function startLiveCast(input: {
  context: BrowserContext;
  accountId: string;
  threadKey: string;
  fanKey: string | null;
  accountUserId: string | null;
  section?: LiveSection;
  page?: DeskPageId | null;
  onFrame: (frame: LiveFrame) => void;
  /** False si el socket aún tiene datos por enviar: se omite la captura nítida (2x). */
  /** Un gesto del visor llegó al navegador (para medir input → fotograma). */
  onInput?: () => void;
  canSendSharp?: () => boolean;
  onSharpSkipped?: () => void;
  /** Una captura nítida (2x) se ha tomado de verdad, se envíe o no. */
  onSharpCapture?: () => void;
  onFile: () => void;
  onOwnMessage: (message: { messageId: string; body: string; priceCents: number | null; sentAt: string }) => void;
  onNotice?: (reason: string) => void;
  onClosed?: (reason: string) => void;
  onLogin?: () => void;
}): Promise<LiveCast> {
  const fps = liveFps(process.env.FANLINK_LIVE_FPS);
  const quality = liveQuality(process.env.FANLINK_LIVE_QUALITY);
  const section: LiveSection = input.section ?? "chat";
  const needle = section === "notifications" ? "/my/notifications" : "/my/chats";
  const page = reusableLivePage(input.context, needle) ?? await newArmedPage(input.context);
  for (const extra of input.context.pages()) {
    if (extra === page) continue;
    try {
      if (extra.url() === "about:blank") await extra.close().catch(() => undefined);
    } catch {
      // La pestaña ya no está.
    }
  }
  markLivePage(page);
  const typing = liveTypingEnabled();
  let deskPage: DeskPage | null = section === "notifications" ? parseDeskPage(input.page ?? null) : null;
  const homeUrl = section === "chat"
    ? chatPageUrl("https://onlyfans.com/my/chats", input.threadKey, "onlyfans")
    : deskPage ? deskPageUrl(deskPage) : (lastLivePage(input.accountId) ?? liveSectionPageUrl(section));
  let safeUrl = homeUrl;
  const fingerprint = BROWSER_FINGERPRINT.viewport;
  let viewport: { width: number; height: number } = { width: fingerprint.width, height: fingerprint.height };
  let cdp: CDPSession | null = null;
  let stopped = false;
  let reportedClosed = false;
  let stall: ReturnType<typeof setInterval> | null = null;
  let keepHidden: (motivo: string) => Promise<void> = async () => {};
  let challengeOpen = false;
  let loginOnPage = false;
  let loginDocUrl = "";
  // Login visible ahora mismo (misma detección que el arranque: texto del documento o campo de contraseña).
  let loginNow = false;
  let applyViewport: (why: string) => Promise<void> = async () => {};
  let refreshLogin: () => Promise<void> = async () => {};
  const reportClosed = () => {
    if (stopped || reportedClosed) return;
    reportedClosed = true;
    console.info(liveLog("error", { accountId: input.accountId, detail: "target-cerrado" }));
    input.onClosed?.(LIVE_CLOSED_NOTICE);
  };
  const noteSendError = (error: unknown) => {
    const message = error instanceof Error ? error.message : "input";
    if (isTargetClosedMessage(message)) {
      reportClosed();
      return;
    }
    console.info(liveLog("error", { accountId: input.accountId, detail: message }));
  };
  page.on("close", () => reportClosed());
  let fileWait: ((file: { name: string; mimeType: string; buffer: Buffer } | null) => void) | null = null;
  const debug = liveViewDebug();
  console.info(liveLog("inicio", { accountId: input.accountId, fps }));
  let guardsArmed = false;
  const armGuards = async () => {
    if (guardsArmed || stopped) return;
    guardsArmed = true;
    const history = liveHistoryGuardSource(safeUrl, section);
    const sockets = liveSocketGuardSource(typing);
    const open = openPrefixSource(deskPageOpenPrefix(deskPage));
    // Solo Operativa: oculta la barra lateral de OnlyFans, que ya sustituye nuestro menú. El chat de Mensajes no la toca.
    const look = liveDeskPresentationSource(section === "notifications");
    await page.addInitScript({ content: open });
    await page.addInitScript({ content: history });
    await page.addInitScript({ content: sockets });
    await page.addInitScript({ content: look });
    await page.evaluate((sources) => {
      for (const source of sources) Function(source)();
    }, [open, history, sockets, look]).catch(() => undefined);
  };
  page.on("popup", (popup) => {
    void popup.close().catch(() => undefined);
  });
  page.on("download", (download) => {
    void download.cancel().catch(() => undefined);
  });
  let goingHome = false;
  const onNavigated = (frame: Frame) => {
    if (frame !== page.mainFrame() || goingHome) return;
    const url = frame.url();
    if (!url || url === "about:blank" || url.startsWith("chrome-error:")) return;
    void keepHidden("navegacion");
    if (liveFrameAllowed(url, section, deskPage)) {
      if (section === "notifications" && liveOpenPageAllowed(url)) {
        const safe = safeLivePage(url);
        if (safe) {
          safeUrl = safe;
          rememberLivePage(input.accountId, safe);
        }
      }
      return;
    }
    input.onNotice?.(LIVE_BLOCKED_NOTICE);
    goingHome = true;
    void page.goto(safeUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined).finally(() => {
      goingHome = false;
    });
  };
  page.on("framenavigated", onNavigated);
  page.on("filechooser", (chooser: FileChooser) => {
    if (!typing) {
      void chooser.setFiles([]).catch(() => undefined);
      return;
    }
    input.onFile();
    const wait = new Promise<{ name: string; mimeType: string; buffer: Buffer } | null>((resolve) => {
      fileWait = resolve;
    });
    void Promise.race([
      wait,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000)),
    ]).then((file) => {
      fileWait = null;
      if (file) return chooser.setFiles(file);
      return chooser.setFiles([]);
    }).catch(() => undefined);
  });
  const noteChallenge = (on: boolean) => {
    if (stopped || challengeOpen === on) return;
    challengeOpen = on;
    void applyViewport(on ? "reto" : "reto-listo");
    input.onNotice?.(on ? LIVE_CHALLENGE_NOTICE : "");
    void keepHidden(on ? "reto" : "reto-listo");
    if (!on) {
      void armGuards();
      if (debug) {
        void input.context.cookies("https://onlyfans.com").then((cookies) => {
          const names = cookies.map((cookie) => cookie.name);
          console.info(`[fanlink:live] cf_clearance=${clearancePresent(names) ? "si" : "no"} tras-reto`);
        }).catch(() => undefined);
      }
    }
  };
  let documentChecked: Promise<void> = Promise.resolve();
  const onResponse = (response: Response) => {
    const url = response.url();
    if (debug && liveChallengeUrl(url)) {
      const trace = liveRequestTrace(response.request().method(), url);
      if (trace) console.info(`[fanlink:live] reto status=${response.status()} ${trace}`);
    }
    const path = pathOf(url);
    const frame = response.request().frame();
    if (response.request().resourceType() === "document" && frame === page.mainFrame()) {
      documentChecked = response.text().then((text) => {
        const sample = text.slice(0, 2000);
        const header = response.headers()["cf-mitigated"] === "challenge";
        loginOnPage = isLiveLoginText(sample);
        loginDocUrl = response.url();
        noteChallenge(header || isLiveChallengeText(sample));
        void refreshLogin();
      }).catch(() => undefined);
      return;
    }
    if (response.status() < 200 || response.status() >= 300) return;
    if (!path.includes("message") && !path.includes("chat")) return;
    void response.text().then((text) => {
      const messages = parseChatMessages(JSON.parse(text) as unknown, input.threadKey, input.fanKey, input.accountUserId);
      for (const message of messages) {
        if (message.fromFan) continue;
        input.onOwnMessage({ messageId: message.messageKey, body: message.body, priceCents: message.priceCents, sentAt: message.sentAt });
      }
    }).catch(() => undefined);
  };
  page.on("response", onResponse);
  const hints = await input.context.newCDPSession(page);
  // Mac / Chromium de Playwright: huella fija. Chrome estable en el servidor: identidad nativa, sin override.
  if (!nativeIdentityEnabled()) {
    await hints.send("Emulation.setUserAgentOverride", loginUserAgentOverride() as never).catch(() => undefined);
  }
  let hiddenLogged = false;
  let windowWatch: ReturnType<typeof setInterval> | null = null;
  let tuckChain: Promise<void> = Promise.resolve();
  const sendWindow = (method: string, params?: Record<string, unknown>) => hints.send(method as "Browser.getWindowForTarget", params as never);
  const tuckAll = async (): Promise<"hidden" | "shown" | "fail"> => {
    let pages;
    try {
      pages = input.context.pages();
    } catch {
      return "fail";
    }
    let any = false;
    let shown = false;
    for (const item of pages) {
      if (item === page) {
        const state = await tuckLiveWindow(sendWindow);
        if (state === "fail") continue;
        any = true;
        if (state === "shown") shown = true;
        continue;
      }
      const cdp = await input.context.newCDPSession(item);
      try {
        const state = await tuckLiveWindow((method, params) => cdp.send(method as "Browser.getWindowForTarget", params as never));
        if (state === "fail") continue;
        any = true;
        if (state === "shown") shown = true;
      } finally {
        await cdp.detach().catch(() => undefined);
      }
    }
    if (!any) return "fail";
    return shown ? "shown" : "hidden";
  };
  keepHidden = (motivo: string) => {
    const run = tuckChain.then(() => applyHidden(motivo));
    tuckChain = run.catch(() => undefined);
    return run;
  };
  const applyHidden = async (motivo: string) => {
    if (stopped) return;
    // En Linux (servidor, Xvfb sin gestor de ventanas) minimizar no hace nada y
    // repetirlo cada segundo agitaba la ventana. Allí nadie la ve: no se toca.
    if (!liveWindowTuckNeeded(process.platform)) {
      if (!hiddenLogged) console.info(`[fanlink:navegador] vista=live ventana=sin-ocultar motivo=${process.platform} perfil=${input.accountId}`);
      hiddenLogged = true;
      return;
    }
    const state = await tuckAll();
    const shown = state === "shown";
    if (!shown && hiddenLogged && motivo === "vigia") return;
    const dock = liveProcessHideEnabled() ? await hideLiveProcess() : false;
    if (state !== "fail") hiddenLogged = true;
    const oculto = liveProcessHideEnabled() ? (dock ? "osascript" : "no") : "cdp";
    console.info(`[fanlink:navegador] vista=live ${shown ? "reoculto" : "minimizo"} perfil=${input.accountId} motivo=${motivo} ok=${state === "fail" ? "no" : "si"} oculto=${oculto}`);
  };
  if (liveWindowTuckNeeded(process.platform)) {
    windowWatch = setInterval(() => {
      void keepHidden("vigia");
    }, 1_000);
    windowWatch.unref?.();
  }
  await keepHidden("antes");
  const here = page.url();
  const already = here.includes("onlyfans.com") && (deskPage ? onDeskPage(here, deskPage) : liveFrameAllowed(here, section));
  if (!already) {
    // Antes de cargar, para que las guardas de una sala anterior no devuelvan la página al inicio.
    await page.addInitScript({ content: openPrefixSource(deskPageOpenPrefix(deskPage)) }).catch(() => undefined);
    await page.goto(safeUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
  }
  await documentChecked;
  const drm = await page.evaluate(widevineProbe).catch(() => false);
  const binary = input.context.browser()?.version() ?? "desconocida";
  console.info(`[fanlink:navegador] vista=live binario=${binary} origen=${liveChromeOrigin()} drm=${drm ? "si" : "no"}`);
  const passwordVisible = await page.locator('input[type="password"]:visible').count().then((count) => count > 0).catch(() => false);
  if (!challengeOpen && (loginOnPage || passwordVisible)) {
    console.info(liveLog("error", { accountId: input.accountId, detail: "login-visible" }));
    input.onNotice?.(LIVE_LOGIN_NOTICE);
    input.onLogin?.();
    return {
      async send() {},
      acceptFile() {},
      async stop() {
        stopped = true;
        if (windowWatch) clearInterval(windowWatch);
        if (stall) clearInterval(stall);
        await hints.detach().catch(() => undefined);
      },
    };
  }
  if (!challengeOpen) await armGuards();
  await keepHidden("carga");
  cdp = await input.context.newCDPSession(page);
  if (debug) {
    cdp.on("Network.requestWillBeSent", (event: { request?: { method?: string; url?: string; headers?: Record<string, string> } }) => {
      const method = event.request?.method;
      const target = event.request?.url;
      if (!method || !target) return;
      const line = vaultWebTrace(method, target);
      if (line) console.info(`[fanlink:vault-web] ${line}`);
      const headers = event.request?.headers;
      const cookie = headers?.Cookie ?? headers?.cookie ?? null;
      const cdn = vaultCdnTrace(method, target, cookie);
      if (cdn) console.info(`[fanlink:vault-web] ${cdn}`);
    });
    await cdp.send("Network.enable").catch(() => {
      console.info("[fanlink:vault-web] red=no");
    });
  }
  if (debug) {
    const probe = await page.evaluate(() => {
      const nav = navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string }> } };
      return {
        webdriver: navigator.webdriver === true,
        ua: navigator.userAgent,
        brands: nav.userAgentData?.brands?.map((item) => item.brand).join(",") ?? "",
        lang: navigator.language,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        screen: `${screen.width}x${screen.height}`,
        outer: `${window.outerWidth}x${window.outerHeight}`,
        pos: `${window.screenX},${window.screenY}`,
      };
    }).catch(() => null);
    if (probe) {
      const binary = input.context.browser()?.version() ?? "desconocida";
      console.info(`[fanlink:live] sonda webdriver=${probe.webdriver ? "si" : "no"} lang=${probe.lang} tz=${probe.tz} screen=${probe.screen} outer=${probe.outer} pos=${probe.pos} brands=${probe.brands} binario=${binary} ua=${probe.ua}`);
    }
    const names = (await input.context.cookies("https://onlyfans.com").catch(() => [])).map((cookie) => cookie.name);
    console.info(`[fanlink:live] cf_clearance=${clearancePresent(names) ? "si" : "no"}`);
  }
  let lastFrame = 0;
  let sawFrame = false;
  let hotUntil = 0;
  let lastImageAt = Date.now();
  let castRestarts = 0;
  // Fijo (1440x900 del contexto, el de la huella) con reto, login o sin sesión.
  // Con la sesión iniciada sigue el tamaño del panel (setDeviceMetricsOverride).
  // `screen`, UA, WebGL y GPU no se tocan nunca.
  let panelSize: { width: number; height: number } | null = null;
  let appliedKey: string | null = null;
  let viewportChain: Promise<void> = Promise.resolve();
  const viewportKey = (metrics: ReturnType<typeof livePageMetrics>) => `${metrics.width}x${metrics.height}`;
  const applyNow = async (why: string) => {
    if (!cdp || stopped) return;
    const mode = liveViewportMode({ challenge: challengeOpen, login: loginNow });
    const metrics = mode === "panel" && panelSize ? livePageMetrics(panelSize.width, panelSize.height, "panel") : livePageMetrics(undefined, undefined, "fixed");
    const key = viewportKey(metrics);
    if (key === (appliedKey ?? viewportKey(livePageMetrics(undefined, undefined, "fixed")))) {
      appliedKey = key;
      return;
    }
    // El viewport de la sesión solo cambia si Chrome aceptó el override: si falla, seguir con el tamaño
    // nuevo desfasaría `isSharpCaptureFrame` (un panel justo a la mitad descartaría los fotogramas reales)
    // y, sin appliedKey, el siguiente resize reintenta.
    const accepted = await cdp.send("Emulation.setDeviceMetricsOverride", metrics).then(() => true, () => false);
    if (!accepted) {
      console.info(`[fanlink:navegador] vista=live viewport=${key} rechazado motivo=${why} perfil=${input.accountId}`);
      return;
    }
    appliedKey = key;
    viewport = { width: metrics.width, height: metrics.height };
    console.info(`[fanlink:navegador] vista=live viewport=${key} modo=${mode === "panel" && panelSize ? "panel" : "fijo"} motivo=${why} screen=${metrics.screenWidth}x${metrics.screenHeight} perfil=${input.accountId}`);
    // Sin parar ni reiniciar el screencast: Chrome sigue el nuevo viewport en el mismo stream.
    lastImageAt = Date.now();
  };
  applyViewport = (why: string) => {
    const run = viewportChain.then(() => applyNow(why));
    viewportChain = run.catch(() => undefined);
    return run;
  };
  const applyMetrics = async (metrics: ReturnType<typeof livePageMetrics>) => {
    panelSize = { width: metrics.width, height: metrics.height };
    await applyViewport("panel");
  };
  refreshLogin = async () => {
    if (stopped) return;
    const password = await page.locator('input[type="password"]:visible').count().then((count) => count > 0).catch(() => false);
    // El texto de login del documento deja de contar cuando la página navega a otra URL (la sesión ya entró).
    const next = password || (loginOnPage && page.url() === loginDocUrl);
    if (next === loginNow) return;
    loginNow = next;
    await applyViewport(next ? "login" : "sesion");
  };
  const loginWatch = setInterval(() => void refreshLogin(), 5_000);
  loginWatch.unref?.();
  const paintFrame = (jpeg: Buffer, width: number, height: number, sharpFrame = false) => {
    input.onFrame({ jpeg, width, height, sharp: sharpFrame });
  };
  // Con la pantalla quieta, una captura a 2x (sin tocar devicePixelRatio ni el viewport).
  // La captura emite fotogramas 1x de eco (A,B): ScreencastEcho los acusa sin pintar ni hacer touch().
  const echo: ScreencastEcho = new ScreencastEcho(
    (data) => {
      lastFrame = Date.now();
      paintFrame(Buffer.from(data, "base64"), viewport.width, viewport.height);
      if (liveSharpEnabled()) sharp.touch();
    },
    undefined,
    Date.now,
    () => {
      confirmNext = true;
      if (liveSharpEnabled()) sharp.confirm();
    },
  );
  let confirmNext = false;
  const textFocused = (): Promise<boolean> => pageTextFocused(page);
  const sharp = new SharpStill(
    async () => {
      if (!cdp || !liveSharpEnabled()) return null;
      // Con un campo de texto enfocado el cursor parpadea y cada parpadeo es un cambio real: la captura
      // nítida reabriría el bucle (8 capturas en 9 s medido en Mensajes). Ahí se queda en 1x.
      if (await textFocused()) return null;
      const confirm = confirmNext;
      confirmNext = false;
      echo.captureStart(confirm);
      try {
        const jpeg = await captureSharp((method, params) => {
          const session = cdp;
          if (!session) return Promise.resolve(null);
          return session.send(method as "Page.captureScreenshot", params as never) as Promise<unknown>;
        }, viewport, LIVE_SHARP_QUALITY);
        if (jpeg) input.onSharpCapture?.();
        return jpeg;
      } finally {
        echo.captureEnd();
      }
    },
    (jpeg) => paintFrame(jpeg, viewport.width, viewport.height, true),
    undefined,
    input.canSendSharp,
    input.onSharpSkipped,
  );

  // Solo para el vigía de silencio: un fotograma nunca llegó. Calidad fija.
  const restartCast = async () => {
    if (!cdp || stopped) return;
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: liveCastQuality(quality),
      everyNthFrame: 1,
    }).catch(() => undefined);
  };
  cdp.on("Page.screencastFrame", (event: { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } }) => {
    void cdp?.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
    const now = Date.now();
    // El ack y el vigía de silencio siguen aunque el fotograma sea un clon del 1x anterior
    // (lo emite captureScreenshot). No se pinta ni se llama touch(): eso reabría el bucle ~510 ms.
    lastImageAt = now;
    castRestarts = 0;
    // Los fotogramas al tamaño de la captura nítida (2x) son artefactos de captureScreenshot: ni se pintan ni cuentan como eco.
    if (isSharpCaptureFrame(event.metadata, viewport, jpegPixelSize(event.data))) return;
    if (echo.frame(event.data) === "ignorar") return;
    const hot = now < hotUntil;
    // 0,8: la fluctuación de Chrome (≈35 ms entre fotogramas) no debe tirar la mitad a 30 fps.
    const gap = Math.round((1000 / liveCastFps(fps, hot)) * 0.8);
    if (now - lastFrame < gap) return;
    lastFrame = now;
    echo.painted(screencastFrameHash(event.data));
    if (event.metadata?.deviceWidth && event.metadata.deviceHeight) {
      viewport = { width: event.metadata.deviceWidth, height: event.metadata.deviceHeight };
    }
    paintFrame(Buffer.from(event.data, "base64"), viewport.width, viewport.height);
    if (liveSharpEnabled()) sharp.touch();
    if (!sawFrame) {
      sawFrame = true;
      console.info(liveLog("inicio", { accountId: input.accountId, detail: "imagen" }));
    }
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: liveCastQuality(quality), everyNthFrame: 1 });
  stall = setInterval(() => {
    if (stopped || !cdp) return;
    const action = liveCastStall(Date.now() - lastImageAt, castRestarts, sawFrame);
    if (action === "espera") return;
    if (action === "reinicio") {
      castRestarts += 1;
      lastImageAt = Date.now();
      console.info(`[fanlink:navegador] vista=live screencast=reinicio perfil=${input.accountId}`);
      void restartCast();
      return;
    }
    console.info(`[fanlink:navegador] vista=live screencast=relanzo perfil=${input.accountId}`);
    if (stall) clearInterval(stall);
    input.onClosed?.(LIVE_CLOSED_NOTICE);
  }, 2_000);
  stall.unref?.();

  return {
    async send(command) {
      if (stopped || reportedClosed || !cdp) return;
      // El resize del panel no es un gesto: no sube los fps ni reinicia el temporizador de la captura nítida.
      if (command.type !== "resize") {
        hotUntil = Date.now() + 2_000;
        // Un gesto no espera a la ventana de eco: se entrega lo retenido y los fotogramas siguientes fluyen.
        echo.interrupt();
        sharp.touch();
        // El movimiento del ratón no cuenta para input→fotograma: no cambia la pantalla.
        if (command.type !== "mouse" || command.action !== "move") input.onInput?.();
      }
      const browsing = section === "notifications";
      if (challengeOpen || browsing) {
        const allowed = deskCommand(command, viewport, true);
        if (!allowed) return;
        if (allowed.method === "resize") {
          await applyMetrics(allowed.params);
          return;
        }
        await cdp.send(allowed.method, allowed.params as never).catch((error: unknown) => {
          noteSendError(error);
        });
        return;
      }
      if (!typing && command.type === "mouse" && command.action !== "move") {
        const point = mapPointer(command.x, command.y, { width: command.canvasWidth, height: command.canvasHeight }, viewport);
        const href = await page.evaluate(({ x, y }) => {
          const node = document.elementFromPoint(x, y);
          const link = node?.closest?.("a[href]");
          return link?.getAttribute("href") ?? null;
        }, point).catch(() => null);
        const pointer = liveThreadClick(href) ? "thread" : "click";
        if (!liveControlAllowed(false, "control", "mouse", pointer)) return;
      }
      if (!typing && command.type === "mouse" && command.action === "move" && !liveControlAllowed(false, "control", "mouse", "scroll")) return;
      if (!typing && command.type === "wheel" && !liveControlAllowed(false, "control", "wheel", "scroll")) return;
      const next = deskCommand(command, viewport, typing);
      if (!next) return;
      if (next.method === "resize") {
        await applyMetrics(next.params);
        return;
      }
      await cdp.send(next.method, next.params as never).catch((error: unknown) => {
        noteSendError(error);
      });
    },
    acceptFile(file) {
      fileWait?.(file);
      fileWait = null;
    },
    async goto(next) {
      if (stopped || reportedClosed || section !== "notifications") return;
      const target = parseDeskPage(next ?? null);
      if (!target || target.id === deskPage?.id) return;
      deskPage = target;
      safeUrl = deskPageUrl(target);
      const source = openPrefixSource(deskPageOpenPrefix(target));
      await page.addInitScript({ content: source }).catch(() => undefined);
      await page.evaluate(source).catch(() => undefined);
      goingHome = true;
      await page.goto(safeUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined).finally(() => {
        goingHome = false;
      });
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      sharp.stop();
      echo.stop();
      console.info(liveLog("fin", { accountId: input.accountId }));
      await cdp?.send("Page.stopScreencast").catch(() => undefined);
      // La pestaña se reutiliza (sync, otra sala): vuelve al viewport de la huella si seguía al panel.
      const fixedMetrics = livePageMetrics(undefined, undefined, "fixed");
      if (cdp && appliedKey !== null && appliedKey !== viewportKey(fixedMetrics)) {
        await cdp.send("Emulation.setDeviceMetricsOverride", fixedMetrics).catch(() => undefined);
        appliedKey = viewportKey(fixedMetrics);
      }
      await hints.detach().catch(() => undefined);
      // La siguiente sala reutiliza esta página: no se apilan guardias ni escuchas de la anterior.
      page.off("framenavigated", onNavigated);
      page.off("response", onResponse);
      if (windowWatch) clearInterval(windowWatch);
      if (stall) clearInterval(stall);
      clearInterval(loginWatch);
      await cdp?.detach().catch(() => undefined);
      cdp = null;
    },
  };
}

/** La página que ya está abierta. No crea otra ventana. */
function reusableLivePage(context: BrowserContext, needle: string): Page | null {
  const pages = context.pages();
  const match = pages.find((page) => {
    try {
      return page.url().includes(needle);
    } catch {
      return false;
    }
  });
  if (match) return match;
  const site = pages.find((page) => {
    try {
      return page.url().includes("onlyfans.com");
    } catch {
      return false;
    }
  });
  if (site) return site;
  const blank = pages.find((page) => {
    try {
      return page.url() === "about:blank";
    } catch {
      return false;
    }
  });
  return blank ?? pages[0] ?? null;
}

function onDeskPage(raw: string, page: DeskPage): boolean {
  try {
    const url = new URL(raw);
    return (url.hostname === "onlyfans.com" || url.hostname === "www.onlyfans.com") && deskPagePathMatches(page, url.pathname);
  } catch {
    return false;
  }
}

function pathOf(raw: string): string {
  try {
    return new URL(raw).pathname.toLowerCase();
  } catch {
    return "";
  }
}
