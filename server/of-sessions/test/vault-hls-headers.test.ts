import assert from "node:assert/strict";
import { test } from "node:test";
import { effectiveUserAgent } from "../sessions/native-identity.ts";
import { readBoundedPlaylist } from "../sync/vault-hls.ts";

test("la lectura de la lista de reproducción manda el UA nativo y el referer del resto del CDN, no «node»", async () => {
  const seen: Headers[] = [];
  const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return new Response("#EXTM3U\n", { status: 200 });
  }) as typeof fetch;
  const body = await readBoundedPlaylist("https://cdn2.onlyfans.com/hls/a.m3u8", fetchImpl);
  assert.equal(body, "#EXTM3U\n");
  assert.equal(seen[0]!.get("user-agent"), effectiveUserAgent());
  assert.notEqual(seen[0]!.get("user-agent"), "node");
  assert.equal(seen[0]!.get("referer"), "https://onlyfans.com/");
  assert.equal(seen[0]!.get("accept"), "*/*");
  assert.equal(seen[0]!.get("cookie"), null, "sin ticket no hay cookies");
});

test("un host que no es de OnlyFans no se pide", async () => {
  let calls = 0;
  const out = await readBoundedPlaylist("https://ejemplo.invalid/a.m3u8", (async () => { calls += 1; return new Response("x"); }) as typeof fetch);
  assert.equal(out, null);
  assert.equal(calls, 0);
});
