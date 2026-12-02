import assert from "node:assert/strict";
import { test } from "node:test";
import { errorLogText, urlLogShape } from "../live/log-safe.ts";
import { mediaHeaderAttempts } from "../sync/media-bytes.ts";

const base = { accept: "image/*", referer: "https://onlyfans.com/", origin: "https://onlyfans.com", "user-agent": "UA-fijo", cookie: "sess=secreto" };

test("el CDN recibe cabeceras de recurso de navegador (Sec-Fetch, sin Origin) y el UA no cambia", () => {
  const [bare, withCookie] = mediaHeaderAttempts(base, "image", {});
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
  assert.equal(mediaHeaderAttempts({ ...base, cookie: "" }, "image", {}).length, 1);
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

import { logSafeText } from "../live/log-safe.ts";

test("logSafeText: tokens cortos, Bearer corto, Cookie con auth_id/fp, x-bc corto, emails y usernames en rutas", () => {
  const casos: Array<[string, string[]]> = [
    ["fallo access_token=abc", ["abc"]],
    ["token: x1", ["x1"]],
    ["ticket=t9 session=s7", ["t9", "s7"]],
    ["Authorization: Bearer abc123", ["abc123"]],
    ["se rechazó Bearer k3", ["k3"]],
    ["Basic dTpw falló", ["dTpw"]],
    ["Cookie: auth_id=12345; sess=zz; fp=ab12cd; st=9", ["12345", "zz", "ab12cd"]],
    ["Set-Cookie: sess=qq; Path=/", ["qq"]],
    ["x-bc=a1b2 usado", ["a1b2"]],
    ["auth_id=777 y fp=ff00", ["777", "ff00"]],
    ["usuario jose.garcia+vip@gmail.com no existe", ["jose.garcia", "gmail"]],
    ["GET /api2/v2/users/maria_perez falló", ["maria_perez"]],
    ["abre /maria_perez/media", ["maria_perez"]],
    ["en /my/chats/chat/987654321 no hay", ["987654321"]],
    ["password='mi clave' mal", ["mi clave"]],
  ];
  for (const [input, secretos] of casos) {
    const out = logSafeText(input);
    for (const secreto of secretos) assert.equal(out.includes(secreto), false, `«${input}» → «${out}» filtra ${secreto}`);
  }
  assert.match(logSafeText("GET /api2/v2/users/maria_perez falló"), /\/api2\/v2\/users\/:x falló/, "las palabras conocidas de la ruta se conservan");
  assert.equal(logSafeText("sin nada que ocultar: 3 listas"), "sin nada que ocultar: 3 listas");
});
