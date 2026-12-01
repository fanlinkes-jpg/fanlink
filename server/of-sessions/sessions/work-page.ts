import type { BrowserContext, Page } from "playwright";
import { isLivePage } from "../live/pages.ts";
import { newArmedPage } from "./page-fingerprint.ts";

/** Una pestaña de trabajo. No toca la bandeja que se está mostrando. */
export async function openWorkPage(context: BrowserContext): Promise<Page> {
  const usable = context.pages().filter((page) => !isLivePage(page));
  const blanks = usable.filter((page) => page.url() === "about:blank");
  const busy = usable.some((page) => page.url() !== "about:blank");
  const page = busy ? await newArmedPage(context) : (blanks[0] ?? await newArmedPage(context));
  for (const blank of usable) {
    if (blank !== page && blank.url() === "about:blank") await blank.close().catch(() => undefined);
  }
  return page;
}
