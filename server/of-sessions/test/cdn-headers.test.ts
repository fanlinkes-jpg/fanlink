import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { fetch as undiciFetch } from "undici";
import { cdnResourceHeaders, clearCopiedChromeHeaders, copiedChromeHeaders, imageAcceptEncoding, observeChromeHeaders, rememberChromeHeaders } from "../net/cdn-headers.ts";
import { CDN_FETCH_MODE, mediaHeaderAttempts } from "../sync/media-bytes.ts";

const base = { accept: "image/avif,image/*", referer: "https://onlyfans.com/", origin: "https://onlyfans.com", "user-agent": "UA-fijo", cookie: "sess=secreto" };

test("imagen: no-cors, sin Origin, br/zstd; sin copiar nada no hay sec-ch-ua ni accept-language", () => {
  clearCopiedChromeHeaders();
  const [bare] = mediaHeaderAttempts(base, "image");
  assert.equal(bare!["sec-fetch-mode"], "no-cors");
  assert.equal(bare!["sec-fetch-dest"], "image");
  assert.equal(bare!["accept-encoding"], imageAcceptEncoding());
  assert.equal(bare!.origin, undefined);
  assert.equal(bare!["user-agent"], "UA-fijo");
  for (const name of ["sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "accept-language"]) assert.equal(name in bare!, false, name);
});

test("vídeo: accept genérico, identity y dest video", () => {
  const out = cdnResourceHeaders({ ...base, range: "bytes=0-1023" }, "video", {});
  assert.equal(out.accept, "*/*");
  assert.equal(out["accept-encoding"], "identity");
  assert.equal(out["sec-fetch-dest"], "video");
  assert.equal(out.range, "bytes=0-1023");
});

test("solo se copian del Chrome real las cabeceras permitidas, con forma de cabecera; el UA nunca", () => {
  clearCopiedChromeHeaders();
  const kept = rememberChromeHeaders({
    "Accept-Language": "es-ES",
    "sec-ch-ua": '"Chromium";v="158", "Google Chrome";v="158"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Linux"',
    "user-agent": "OTRO-UA",
    cookie: "sess=secreto",
    "sec-ch-ua-arch": "x86",
  });
  assert.equal(kept, 4);
  assert.deepEqual(Object.keys(copiedChromeHeaders()).sort(), ["accept-language", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform"]);
  assert.equal(rememberChromeHeaders({ "accept-language": "es\nX-Evil: 1" }), 0, "un valor con salto de línea no entra");
  const [bare] = mediaHeaderAttempts(base, "image");
  assert.equal(bare!["accept-language"], "es-ES");
  assert.equal(bare!["sec-ch-ua-platform"], '"Linux"');
  assert.equal(bare!["user-agent"], "UA-fijo");
  clearCopiedChromeHeaders();
});

test("observeChromeHeaders copia de la primera imagen real a OnlyFans/CDN y no de otras peticiones", async () => {
  clearCopiedChromeHeaders();
  type Req = { resourceType: () => string; url: () => string; allHeaders: () => Promise<Record<string, string>> };
  let listener: ((request: Req) => void) | null = null;
  observeChromeHeaders({ on: ((_event: string, fn: (request: Req) => void) => { listener = fn; }) as never });
  const req = (type: string, url: string, headers: Record<string, string>): Req => ({ resourceType: () => type, url: () => url, allHeaders: async () => headers });
  listener!(req("script", "https://onlyfans.com/app.js", { "accept-language": "xx" }));
  listener!(req("image", "https://otro.example.com/a.png", { "accept-language": "yy" }));
  assert.deepEqual(copiedChromeHeaders(), {});
  listener!(req("image", "https://cdn2.onlyfans.com/files/a.jpg?Signature=abc", { "accept-language": "es-ES", "sec-ch-ua-mobile": "?0", "user-agent": "NO" }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(copiedChromeHeaders(), { "accept-language": "es-ES", "sec-ch-ua-mobile": "?0" });
  clearCopiedChromeHeaders();
});

test("en el cable: con mode no-cors undici deja sec-fetch-mode: no-cors; sin él lo pisa con cors (global fetch y undici)", async () => {
  const seen: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => { seen.push(req.headers); res.end("ok"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/a.jpg`;
    const [bare] = mediaHeaderAttempts(base, "image", {});
    for (const run of [globalThis.fetch, undiciFetch as unknown as typeof fetch]) {
      seen.length = 0;
      await (await run(url, { headers: bare, redirect: "manual", mode: CDN_FETCH_MODE })).text();
      await (await run(url, { headers: bare, redirect: "manual" })).text();
      assert.equal(seen[0]!["sec-fetch-mode"], "no-cors");
      assert.equal(seen[1]!["sec-fetch-mode"], "cors", "sin mode: la razón de CDN_FETCH_MODE");
      assert.equal(seen[0]!["sec-fetch-dest"], "image");
      assert.equal(seen[0]!.origin, undefined);
      assert.equal(seen[0]!["accept-encoding"], imageAcceptEncoding());
      assert.equal(seen[0]!["user-agent"], "UA-fijo");
      assert.equal(seen[0]!.referer, "https://onlyfans.com/");
      assert.equal(seen[0]!["accept-language"], "*", "limitación de undici: sin copiar nada pone «*» y no se puede quitar");
      assert.equal(seen[0]!["sec-ch-ua"], undefined);
    }
  } finally {
    server.close();
  }
});

test("zstd solo se anuncia si este Node lo decodifica (Node 22.13 del CI no lo trae)", () => {
  assert.equal(imageAcceptEncoding(true), "gzip, deflate, br, zstd");
  assert.equal(imageAcceptEncoding(false), "gzip, deflate, br");
  assert.equal(cdnResourceHeaders({}, "image", {})["accept-encoding"], imageAcceptEncoding());
});

test("accept-encoding y accept no se duplican por nuestra parte aunque lleguen con otra capitalización; el «identity, identity» con Range es de undici", async () => {
  const input = { Accept: "video/webm", "Accept-Encoding": "gzip", "Sec-Fetch-Mode": "cors", Origin: "https://onlyfans.com", Range: "bytes=0-1023" };
  const out = cdnResourceHeaders(input, "video", {});
  assert.equal(Object.keys(out).filter((key) => key.toLowerCase() === "accept-encoding").length, 1);
  assert.equal(Object.keys(out).filter((key) => key.toLowerCase() === "accept").length, 1);
  assert.equal(Object.keys(out).some((key) => key.toLowerCase() === "origin"), false);
  const seen: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => { seen.push(req.headers); res.end("ok"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v.mp4`;
    await (await fetch(url, { headers: out, mode: CDN_FETCH_MODE })).text();
    // Límite de undici (spec de fetch): con Range añade él un segundo «identity»; no es nuestro duplicado y no se puede evitar con fetch.
    assert.equal(seen[0]!["accept-encoding"], "identity, identity");
    assert.equal(seen[0]!.accept, "*/*");
    assert.equal(seen[0]!["sec-fetch-mode"], "no-cors");
    assert.equal(seen[0]!.range, "bytes=0-1023");
    const sinRange = Object.fromEntries(Object.entries(out).filter(([key]) => key.toLowerCase() !== "range"));
    await (await fetch(url, { headers: sinRange, mode: CDN_FETCH_MODE })).text();
    assert.equal(seen[1]!["accept-encoding"], "identity", "sin Range: una sola vez");
  } finally {
    server.close();
  }
});

test("con no-cors y redirect manual un 302 llega con su Location y los bytes se leen enteros (arrayBuffer y stream), no opacos", async () => {
  const bytes = Uint8Array.from({ length: 4096 }, (_, index) => index % 251);
  const server = http.createServer((req, res) => {
    if (req.url === "/salto.jpg") {
      res.writeHead(302, { location: "/final.jpg" });
      res.end();
      return;
    }
    res.writeHead(206, { "content-type": "image/jpeg", "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}` });
    res.end(Buffer.from(bytes));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base_ = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    for (const run of [globalThis.fetch, undiciFetch as unknown as typeof fetch]) {
      const [headers] = mediaHeaderAttempts(base, "image", {});
      const jump = await run(`${base_}/salto.jpg`, { headers, redirect: "manual", mode: CDN_FETCH_MODE });
      assert.equal(jump.status, 302);
      assert.equal(jump.type === "opaqueredirect", false);
      assert.equal(jump.headers.get("location"), "/final.jpg");
      await jump.arrayBuffer().catch(() => undefined);
      const final = await run(`${base_}/final.jpg`, { headers, redirect: "manual", mode: CDN_FETCH_MODE });
      assert.equal(final.status, 206);
      assert.equal(final.headers.get("content-type"), "image/jpeg");
      assert.deepEqual(new Uint8Array(await final.arrayBuffer()), bytes);
      const again = await run(`${base_}/final.jpg`, { headers, redirect: "manual", mode: CDN_FETCH_MODE });
      const reader = again.body!.getReader();
      let total = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
      }
      assert.equal(total, bytes.length);
    }
  } finally {
    server.close();
  }
});
