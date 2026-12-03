import assert from "node:assert/strict";
import { test } from "node:test";
import { browserLocale } from "../sessions/browser-factory.ts";
import { declaredProxyCountry, logProxyCountryNotice, proxyCountryNotice } from "../sessions/proxy-geo.ts";

test("sin país declarado se avisa al arrancar, con locale y tz y sin credenciales", () => {
  const notice = proxyCountryNotice("arranque", null, null, {});
  assert.equal(notice.level, "warn");
  assert.match(notice.line, /proxy-pais=sin-comprobar/);
  assert.match(notice.line, /contexto=arranque/);
  assert.match(notice.line, /locale=es-ES tz=Europe\/Madrid accept-language=es-ES/);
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

test("Accept-Language del aviso es el locale (es-ES), el mismo en la página y en el iframe del captcha", () => {
  assert.equal(browserLocale({}), "es-ES");
  assert.equal(browserLocale({ FANLINK_BROWSER_LOCALE: "pt-PT" }), "pt-PT");
  const notice = proxyCountryNotice("arranque", null, null, { FANLINK_BROWSER_LOCALE: "pt-PT" });
  assert.match(notice.line, /locale=pt-PT/);
  assert.match(notice.line, /accept-language=pt-PT/);
  assert.equal(notice.line.includes("FANLINK_BROWSER_ACCEPT_LANGUAGE"), false);
});
