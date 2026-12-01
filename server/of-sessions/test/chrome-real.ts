/**
 * Utilidades para los tests con Chrome real y ventana (Xvfb), como
 * browser-fingerprint.test.ts. Solo corren con FANLINK_FP_HEADED=1: en CI y en
 * `npm test` en paralelo se saltan. Con Chrome estable instalado se usa
 * `channel: "chrome"` (identidad nativa, como en el contenedor).
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

export const HEADED = process.env.FANLINK_FP_HEADED === "1";
export const STABLE_CHROME = existsSync("/opt/google/chrome/chrome");

export async function startXvfb(): Promise<{ display: string; stop: () => void } | null> {
  if (process.platform !== "linux" || !existsSync("/usr/bin/Xvfb")) return null;
  for (let display = 90; display < 110; display += 1) {
    if (existsSync(`/tmp/.X${display}-lock`) || existsSync(`/tmp/.X11-unix/X${display}`)) continue;
    const child: ChildProcess = spawn("/usr/bin/Xvfb", [`:${display}`, "-screen", "0", "1920x1080x24", "-ac", "+extension", "RANDR"], {
      stdio: "ignore",
    });
    const ready = await new Promise<boolean>((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (existsSync(`/tmp/.X11-unix/X${display}`)) return resolve(true);
        if (Date.now() - started > 3_000) return resolve(false);
        setTimeout(tick, 50);
      };
      child.once("exit", () => resolve(false));
      tick();
    });
    if (!ready) {
      child.kill("SIGTERM");
      continue;
    }
    return { display: `:${display}`, stop: () => child.kill("SIGTERM") };
  }
  return null;
}

/**
 * Prepara el proceso del test como el contenedor: DISPLAY de Xvfb y, si está,
 * Chrome estable con identidad nativa. Devuelve null si no hay modo headed.
 */
export async function headedEnvironment(): Promise<{ stop: () => void } | null> {
  if (!HEADED) return null;
  const xvfb = await startXvfb();
  if (!xvfb) return null;
  const saved = { DISPLAY: process.env.DISPLAY, FANLINK_BROWSER_CHANNEL: process.env.FANLINK_BROWSER_CHANNEL };
  process.env.DISPLAY = xvfb.display;
  if (STABLE_CHROME) process.env.FANLINK_BROWSER_CHANNEL = "chrome";
  return {
    stop: () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      xvfb.stop();
    },
  };
}

/** Procesos principales de Chrome (sin `--type=`) con ese `--user-data-dir`. */
export function chromeMainPids(dir: string): number[] {
  return chromePids(dir, true);
}

export function chromePids(dir: string, mainOnly = false): number[] {
  let out = "";
  try {
    out = execFileSync("pgrep", ["-a", "-f", "--", `--user-data-dir=${dir}`], { encoding: "utf8" });
  } catch {
    return [];
  }
  return out
    .split("\n")
    .filter((line) => line.trim() && !line.includes("pgrep") && (!mainOnly || !line.includes("--type=")))
    .map((line) => Number(line.split(" ")[0]))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

export function killChrome(dir: string): void {
  for (const pid of chromePids(dir)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Ya no está.
    }
  }
}

export async function waitUntil(check: () => Promise<boolean> | boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error("tiempo agotado");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
