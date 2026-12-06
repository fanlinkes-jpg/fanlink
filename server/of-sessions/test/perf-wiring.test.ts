import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function src(rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

function between(hay: string, start: string, end: string): string {
  const i = hay.indexOf(start);
  assert.ok(i >= 0, `no se encuentra: ${start.slice(0, 80)}`);
  const j = hay.indexOf(end, i + start.length);
  assert.ok(j >= 0, `no se encuentra el cierre de ${start.slice(0, 80)}`);
  return hay.slice(i, j);
}

test("M3: refreshNow no pinta una lista idéntica (shouldPaintChatList)", () => {
  const text = src("src/features/real-chats.tsx");
  assert.match(text, /import \{ createRefreshCoalescer, shouldPaintChatList \} from "@\/lib\/refresh-coalescer"/);
  assert.match(
    text,
    /const planned = shouldPaintChatList\(lastListJson\.current, list\);\s*lastListJson\.current = planned\.text;\s*if \(!planned\.paint\) \{\s*setError\(null\);\s*return;/,
  );
  // Un setData de la lista no puede ir antes de esa guarda.
  const refresh = between(text, "async function refreshNow()", "setData(list)");
  assert.match(refresh, /if \(!planned\.paint\)/);
  assert.doesNotMatch(refresh, /setData\(/);
});

test("M2b: el plazo de 30 s en real-chats va por creadora:fan y no se muta el ref en el updater", () => {
  const text = src("src/features/real-chats.tsx");
  assert.match(text, /planCreatorSpendAsk\(spendCreator, spendIds, spendAskedAt\.current/);
  assert.match(text, /rememberSpendAsks\(spendAskedAt\.current, creator, ids/);
  assert.match(text, /forgetSpendAsks\(spendAskedAt\.current, creator/);
  assert.match(text, /resetSpendAsksOnCreatorChange\(spendAskedAt\.current, spendAskedCreator\.current, spendCreator\)/);
  const updater = between(text, "setFetchedSpend((current) => {", "}).catch(() => {");
  assert.doesNotMatch(updater, /spendAskedAt/);
  assert.doesNotMatch(text, /spendAskedAt\.current\.(set|delete)\(/);
  assert.doesNotMatch(text, /planSpendAsk\(/);
});

test("M4: la apertura usa openThreadMaxPages(input.first)", () => {
  const text = src("src/lib/of-sessions-runtime.server.ts");
  assert.match(text, /maxPages:\s*openThreadMaxPages\(\s*input\.first\s*\)/);
});

test("M6: readVisibleFanSpendView comparte la lectura en vuelo (single-flight)", () => {
  const text = src("server/of-sessions/sync/signed-views.ts");
  assert.match(text, /const spendFlights = createSingleFlight</);
  const view = between(text, "export async function readVisibleFanSpendView", "async function readVisibleFanSpendTimed");
  assert.match(view, /return await spendFlights\.run\(flightKey,/);
  assert.match(view, /\.slice\(0, 10\)/);
});

test("M9: si peek no deja a nadie por leer, se responde sin entrar en la cola", () => {
  const text = src("server/of-sessions/sync/signed-views.ts");
  const timed = between(text, "async function readVisibleFanSpendTimed", "return withAccountApiChat");
  assert.match(timed, /const peek = peekFanSpend\(/);
  assert.match(timed, /if \(peek\.missing\.length === 0\) \{/);
  assert.match(timed, /return \{ byFan: peek\.byFan, retryAfterMs: 0, blocked: false \}/);
  // La cola queda después del return de caché.
  assert.doesNotMatch(timed, /withAccountApiChat/);
});

test("el tope de 10 fans se aplica en la vista y en la pasada", () => {
  const views = src("server/of-sessions/sync/signed-views.ts");
  assert.match(views, /input\.fanIds\.filter\(\(id\) => \/\^\\d\{1,20\}\$\//);
  assert.equal([...views.matchAll(/\.slice\(0, 10\)/g)].length >= 2, true);
  const spend = src("server/of-sessions/sync/fan-spend.ts");
  assert.match(spend, /export const USER_SPEND_CAP = 10;/);
  assert.match(spend, /USER_SPEND_CAP/);
});
