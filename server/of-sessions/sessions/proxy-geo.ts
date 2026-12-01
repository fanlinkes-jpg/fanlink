import { browserAcceptLanguage, browserLocale, browserTimezone } from "./browser-factory.ts";
import { proxyPort } from "../proxy.ts";

/**
 * El país de la IP del proxy no se deduce ni se comprueba en el servidor: no
 * hay consulta de geolocalización. El operador lo verifica una vez (DEPLOY.md,
 * «Comprobar el país del proxy») y lo declara con FANLINK_PROXY_COUNTRY_CHECKED
 * (código de país de 2 letras). Sin esa declaración se registra un aviso.
 * Sin credenciales: solo el puerto del proxy.
 */
export function declaredProxyCountry(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.FANLINK_PROXY_COUNTRY_CHECKED?.trim().toUpperCase();
  return raw && /^[A-Z]{2}$/.test(raw) ? raw : null;
}

export function proxyCountryNotice(
  context: "arranque" | "asignado",
  proxy: { server: string } | null | undefined,
  accountId: string | null,
  env: NodeJS.ProcessEnv = process.env,
): { level: "info" | "warn"; line: string } {
  const country = declaredProxyCountry(env);
  const port = proxyPort(proxy);
  const env_ = `locale=${browserLocale(env)} tz=${browserTimezone(env)} accept-language=${browserAcceptLanguage(env)}`;
  const who = `${accountId ? ` cuenta=${accountId}` : ""}${port ? ` proxy.puerto=${port}` : ""}`;
  if (country) {
    return {
      level: "info",
      line: `[fanlink:red] proxy-pais=declarado pais=${country} contexto=${context}${who} ${env_} (lo declara el operador; el servidor no lo comprueba)`,
    };
  }
  return {
    level: "warn",
    line: `[fanlink:red] AVISO proxy-pais=sin-comprobar contexto=${context}${who} ${env_} motivo="no se ha comprobado que el país de la IP del proxy cuadre con locale y tz; ver DEPLOY.md y FANLINK_PROXY_COUNTRY_CHECKED"`,
  };
}

export function logProxyCountryNotice(
  context: "arranque" | "asignado",
  proxy: { server: string } | null | undefined,
  accountId: string | null,
  env: NodeJS.ProcessEnv = process.env,
  out: { info: (line: string) => void; warn: (line: string) => void } = console,
): void {
  const notice = proxyCountryNotice(context, proxy, accountId, env);
  if (notice.level === "warn") out.warn(notice.line);
  else out.info(notice.line);
}
