import assert from "node:assert/strict";
import { test } from "node:test";
import { errorLogText, urlLogShape } from "../live/log-safe.ts";
import { browserResourceHeaders, mediaHeaderAttempts } from "../sync/media-bytes.ts";

const base = { accept: "image/*", referer: "https://onlyfans.com/", origin: "https://onlyfans.com", "user-agent": "UA-fijo", cookie: "sess=secreto" };

test("el CDN recibe cabeceras de recurso de navegador (Sec-Fetch, sin Origin) y el UA no cambia", () => {
  const [bare, withCookie] = mediaHeaderAttempts(base);
  assert.equal(bare!.cookie, undefined);
  assert.equal(withCookie!.cookie, "sess=secreto");
  for (const attempt of [bare!, withCookie!]) {
    assert.equal(attempt["sec-fetch-dest"], "image");
    assert.equal(attempt["sec-fetch-mode"], "no-cors");
    assert.equal(attempt["sec-fetch-site"], "same-site");
    assert.equal(attempt.origin, undefined);
    assert.equal(attempt["user-agent"], "UA-fijo");
    assert.equal(attempt.referer, "https://onlyfans.com/");
  }
  assert.equal(mediaHeaderAttempts({ ...base, cookie: "" }).length, 1);
  assert.equal(browserResourceHeaders(base, "video")["sec-fetch-dest"], "video");
  assert.equal(base.origin, "https://onlyfans.com", "no muta la entrada");
});

test("el log de errores y de URL no deja pasar URLs, tokens ni consultas", () => {
  const error = new Error("fallo en https://cdn2.onlyfans.com/files/a.jpg?Signature=abcdef&Key-Pair-Id=K1 con token=abc123 y ZmFrZXRva2VuZmFrZXRva2VuZmFrZXRva2Vu");
  const text = errorLogText(error);
  assert.equal(/https?:|Signature|abc123|ZmFrZXRva2Vu/.test(text), false, text);
  assert.equal(errorLogText("no es error"), "error");
  assert.equal(errorLogText(null, 80, "desconocido"), "desconocido");
  const shape = urlLogShape("https://onlyfans.com/my/chats/chat/123456789?token=abc#frag");
  assert.equal(shape, "onlyfans.com/my/chats/chat/:id");
  assert.equal(urlLogShape("about:blank"), "about:blank");
  assert.equal(urlLogShape("no es url"), "url-mala");
});
