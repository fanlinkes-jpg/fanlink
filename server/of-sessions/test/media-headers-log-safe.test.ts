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

test("logSafeText (BAJOS): claves entre comillas/JSON, %3D, pass=, dominio sin esquema, texto del fan en errores de Postgres", () => {
  const casos: Array<[string, string[]]> = [
    ['respuesta {"access_token":"abc9","fp":"ff11","x-bc":"q1"}', ["abc9", "ff11", "q1"]],
    ["{'password': 'mi clave'}", ["mi clave"]],
    ["fallo ?token%3Dabc9&otro=1", ["abc9"]],
    ["falló pass=hunter2 y pwd:zz", ["hunter2", "zz"]],
    ["user_session=s77 y auth_id=900", ["s77", "900"]],
    ["visita onlyfans.com/maria_perez/media", ["maria_perez"]],
    ["cdn2.onlyfans.com/files/a.jpg?Signature=abc", ["Signature", "abc"]],
    ['invalid input syntax for type integer: "hola guapa, me llamo Ana"', ["hola guapa", "Ana"]],
    ['syntax error at or near "te echo de menos"', ["te echo de menos"]],
    ["Failing row contains (1, 'mi texto privado', 2026-12-01)", ["mi texto privado"]],
    ["duplicate key value violates unique constraint. Key (fan_key)=(123456) already exists.", ["123456"]],
    ['value "texto largo del fan" is out of range for type smallint', ["texto largo del fan"]],
    ["error DETAIL: Key (text)=(un mensaje del fan) conflict", ["un mensaje del fan"]],
  ];
  for (const [input, secretos] of casos) {
    const out = logSafeText(input);
    for (const secreto of secretos) assert.equal(out.includes(secreto), false, `«${input}» → «${out}» filtra ${secreto}`);
  }
  // Sigue diciendo qué falló, sin el valor.
  assert.match(logSafeText('invalid input syntax for type integer: "hola"'), /invalid input syntax for type integer/);
  assert.match(logSafeText("Key (fan_key)=(123456) already exists"), /Key \(fan_key\)=\(<valor>\) already exists/);
});

test("logSafeText (BAJOS): no redacta de más rutas de fichero, session:, keyword:, fps:, passed:", () => {
  const intactos = [
    "falló en /workspace/fanlink/server/of-sessions/sync/parse.ts:12:3",
    "at file:///app/src/lib/of-sessions-runtime.server.ts",
    "ENOENT /home/app/.cache/ms-playwright/chromium/chrome",
    "session: expirada, pulsa Reconectar",
    "keyword: ofertas",
    "fps: 30 y fps=24",
    "passed: 12 tests",
    "sin datos de keywords",
    "/var/lib/postgresql/data/base/1/2",
  ];
  for (const input of intactos) assert.equal(logSafeText(input), input, input);
});

test("urlLogShape (BAJOS): un username en la ruta sale como :x, las palabras de OnlyFans y los ids se tratan aparte", () => {
  assert.equal(urlLogShape("https://onlyfans.com/maria_perez"), "onlyfans.com/:x");
  assert.equal(urlLogShape("https://onlyfans.com/maria_perez/media?x=1"), "onlyfans.com/:x/media");
  assert.equal(urlLogShape("https://onlyfans.com/my/chats/chat/123456789"), "onlyfans.com/my/chats/chat/:id");
  assert.equal(urlLogShape("https://onlyfans.com/api2/v2/users/maria_perez"), "onlyfans.com/api2/v2/users/:x");
});

test("logSafeText: camelCase, palabras juntas, user-id, auth_uid_ y texto libre del fan", () => {
  const casos: Array<[string, string[]]> = [
    ["sessionid=s1 y sigue", ["s1"]],
    ["fallo apiKey: k1 en la petición", ["k1"]],
    ["cabecera user-id: 4242 rechazada", ["4242"]],
    ["auth_uid_=999 no vale", ["999"]],
    ["user_id=4242 y userid: 77", ["4242", "77"]],
    ["sessionId: s9 junto a api_key=z3", ["s9", "z3"]],
    ["text=te echo de menos otra vez", ["te echo de menos"]],
    ['error {"text":"hola guapa, me llamo Ana"}', ["hola guapa", "Ana"]],
    ["note: 'un mensaje del fan' al guardar", ["un mensaje del fan"]],
    ['{"message":"te echo de menos"}', ["te echo de menos"]],
  ];
  for (const [input, secretos] of casos) {
    const out = logSafeText(input);
    for (const secreto of secretos) assert.equal(out.includes(secreto), false, `«${input}» → «${out}» filtra ${secreto}`);
  }
});

test("logSafeText: APIKEY, csrftoken, JSESSIONID, sid, %XX, JSON escapado y name/value", () => {
  const casos: Array<[string, string[]]> = [
    ["APIKEY=s3cret1 y sigue", ["s3cret1"]],
    ["fallo apikey: k1enclaro", ["k1enclaro"]],
    ["csrftoken=tok123 al enviar", ["tok123"]],
    ["JSESSIONID=jsess99 caducó", ["jsess99"]],
    ["PHPSESSID=php55 inválido", ["php55"]],
    ["sid=sidabc en la cookie", ["sidabc"]],
    ["connect.sid=csid42 de express", ["csid42"]],
    ["access%5Ftoken=atok99 roto", ["atok99"]],
    ["x%2Dbc=xbc77 en cabecera", ["xbc77"]],
    ["user%2Did=4242 rechazado", ["4242"]],
    ['error "{\"sessionid\":\"s1esc\",\"apiKey\":\"k1esc\"}"', ["s1esc", "k1esc"]],
    ['{"name":"sess","value":"cookieval"}', ["cookieval"]],
    ['{"value":"revsecret","name":"sessionid"}', ["revsecret"]],
  ];
  for (const [input, secretos] of casos) {
    const out = logSafeText(input);
    for (const secreto of secretos) assert.equal(out.includes(secreto), false, `«${input}» → «${out}» filtra ${secreto}`);
  }
  assert.equal(logSafeText("session: expirada, pulsa Reconectar"), "session: expirada, pulsa Reconectar");
  assert.equal(logSafeText("keyword: ofertas"), "keyword: ofertas");
  assert.equal(logSafeText("fps: 30 y fps=24"), "fps: 30 y fps=24");
  assert.equal(logSafeText("passed: 12 tests"), "passed: 12 tests");
});
