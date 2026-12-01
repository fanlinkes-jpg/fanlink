import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptLanguageList, browserAcceptLanguage, DEFAULT_ACCEPT_LANGUAGE } from "../sessions/browser-factory.ts";
import { declaredProxyCountry, logProxyCountryNotice, proxyCountryNotice } from "../sessions/proxy-geo.ts";

test("sin país declarado se avisa al arrancar, con locale y tz y sin credenciales", () => {
  const notice = proxyCountryNotice("arranque", null, null, {});
  assert.equal(notice.level, "warn");
  assert.match(notice.line, /proxy-pais=sin-comprobar/);
  assert.match(notice.line, /contexto=arranque/);
  assert.match(notice.line, /locale=es-ES tz=Europe\/Madrid accept-language=es-ES,es;q=0\.9/);
});

test("al asignar proxy el aviso lleva la cuenta y el puerto, nunca usuario, clave ni host", () => {
  const notice = proxyCountryNotice(
    "asignado",
    { server: "http://usuario:secreto@10.0.0.7:8123" } as { server: string },
    "acc-1",
    {},
  );
  assert.equal(notice.level, "warn");
  assert.match(notice.line, /cuenta=acc-1 proxy\.puerto=8123/);
  for (const forbidden of ["usuario", "secreto", "10.0.0.7", "@"]) {
    assert.equal(notice.line.includes(forbidden), false, `el aviso filtra ${forbidden}`);
  }
});

test("con FANLINK_PROXY_COUNTRY_CHECKED el operador declara el país y no hay aviso", () => {
  assert.equal(declaredProxyCountry({ FANLINK_PROXY_COUNTRY_CHECKED: " es " }), "ES");
  assert.equal(declaredProxyCountry({ FANLINK_PROXY_COUNTRY_CHECKED: "españa" }), null);
  const lines: string[] = [];
  const warns: string[] = [];
  logProxyCountryNotice("arranque", null, null, { FANLINK_PROXY_COUNTRY_CHECKED: "ES" }, { info: (l) => lines.push(l), warn: (l) => warns.push(l) });
  assert.equal(warns.length, 0);
  assert.match(lines[0]!, /proxy-pais=declarado pais=ES/);
  logProxyCountryNotice("arranque", null, null, {}, { info: (l) => lines.push(l), warn: (l) => warns.push(l) });
  assert.equal(warns.length, 1);
});

test("FANLINK_BROWSER_ACCEPT_LANGUAGE se usa si es válida y si no vale el de por defecto", () => {
  assert.equal(browserAcceptLanguage({}), "es-ES,es;q=0.9");
  assert.equal(DEFAULT_ACCEPT_LANGUAGE, "es-ES,es;q=0.9");
  assert.equal(browserAcceptLanguage({ FANLINK_BROWSER_ACCEPT_LANGUAGE: "pt-PT, pt;q=0.9" }), "pt-PT,pt;q=0.9");
  assert.equal(browserAcceptLanguage({ FANLINK_BROWSER_ACCEPT_LANGUAGE: "fr-FR" }), "fr-FR");
  for (const bad of ["", "es-ES\r\nX-Evil: 1", "es-ES;q=2", "<script>", "a".repeat(120)]) {
    assert.equal(browserAcceptLanguage({ FANLINK_BROWSER_ACCEPT_LANGUAGE: bad }), "es-ES,es;q=0.9", JSON.stringify(bad));
  }
});

test("al override CDP solo se le pasa la lista de idiomas: Chrome añade los q (si no, «;q=0.9;q=0.9»)", () => {
  assert.equal(acceptLanguageList("es-ES,es;q=0.9"), "es-ES,es");
  assert.equal(acceptLanguageList("fr-FR"), "fr-FR");
});
