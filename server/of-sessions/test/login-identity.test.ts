import test from "node:test";
import assert from "node:assert/strict";
import { BROWSER_FINGERPRINT } from "../sessions/browser-factory.ts";
import { effectiveUserAgent, NativeUserAgentUnavailableError, rememberNativeUserAgent, resetNativeUserAgent } from "../sessions/native-identity.ts";
import { bodyFieldNames, loginDiagKind, loginResponseSummary, safeRoute, scrubText } from "../sessions/login-diag.ts";

const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const CHROME = { FANLINK_BROWSER_CHANNEL: "chrome" } as NodeJS.ProcessEnv;

test("con Chrome estable, Node usa el UA real que dio el navegador y nunca el del Mac", () => {
  resetNativeUserAgent();
  assert.throws(() => effectiveUserAgent(CHROME), NativeUserAgentUnavailableError);
  rememberNativeUserAgent(LINUX_UA);
  assert.equal(effectiveUserAgent(CHROME), LINUX_UA);
  // El Mac y FANLINK_BROWSER_IDENTITY=mac siguen con la huella fija.
  assert.equal(effectiveUserAgent({}), BROWSER_FINGERPRINT.userAgent);
  assert.equal(effectiveUserAgent({ ...CHROME, FANLINK_BROWSER_IDENTITY: "mac" }), BROWSER_FINGERPRINT.userAgent);
  resetNativeUserAgent();
});

test("nunca se guarda un UA de HeadlessChrome ni basura", () => {
  resetNativeUserAgent();
  rememberNativeUserAgent(LINUX_UA.replace("Chrome/", "HeadlessChrome/"));
  rememberNativeUserAgent("curl/8");
  assert.throws(() => effectiveUserAgent(CHROME), NativeUserAgentUnavailableError);
  resetNativeUserAgent();
});

test("el diagnóstico del login reconoce users/login y los captchas", () => {
  assert.equal(loginDiagKind("https://onlyfans.com/api2/v2/users/login"), "login");
  assert.equal(loginDiagKind("https://onlyfans.com/api2/v2/users/me"), null);
  assert.equal(loginDiagKind("https://www.google.com/recaptcha/api2/userverify?k=abc"), "captcha");
  assert.equal(loginDiagKind("https://api.hcaptcha.com/checkcaptcha/xyz"), "captcha");
  assert.equal(loginDiagKind("https://www.google.com/search?q=x"), null);
  assert.equal(safeRoute("https://www.google.com/recaptcha/api2/userverify?k=SECRETKEY123"), "www.google.com/recaptcha/api2/userverify");
});

test("del envío solo salen los nombres de los campos, nunca los valores", () => {
  const body = JSON.stringify({ email: "jose@example.com", password: "hunter2", "e-recaptcha-response": "03AFcWeA".padEnd(300, "x") });
  const names = bodyFieldNames(body);
  assert.deepEqual(names, ["e-recaptcha-response", "email", "password"]);
  assert.equal(names.join(",").includes("hunter2"), false);
  assert.deepEqual(bodyFieldNames("email=a%40b.c&password=x"), ["email", "password"]);
  assert.deepEqual(bodyFieldNames(null), []);
});

test("la respuesta de users/login sale con status y error saneado", () => {
  const line = loginResponseSummary(400, JSON.stringify({ error: { code: 102, message: "Captcha wrong" } }));
  assert.equal(line, 'status=400 error.code=102 error.message="Captcha wrong" claves=error');
  const leaky = loginResponseSummary(401, JSON.stringify({ message: "Usuario jose@example.com token abcdefghijklmnopqrstuvwxyz0123456789" }));
  assert.equal(leaky.includes("jose@example.com"), false);
  assert.equal(leaky.includes("abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(loginResponseSummary(403, "<html>blocked</html>"), "status=403 cuerpo=no-json longitud=20");
  assert.equal(loginResponseSummary(204, ""), "status=204 cuerpo=vacio");
  assert.equal(scrubText("a\nb\"c"), "a b c");
});
