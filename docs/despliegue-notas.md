# Notas de despliegue: Chrome 24/7

Estas notas cubren el supervisor de navegadores persistentes en el servidor. No sustituyen a `DEPLOY.md`; lo complementan.

## Variable de entorno

`FANLINK_BROWSER_SUPERVISOR` solo se enciende con `true`, `1`, `on` o `yes`.

- En el contenedor va en `true` (Dockerfile y `docker-compose.yml`). Tras las migraciones del entrypoint, la app reabre todos los perfiles conectados.
- En el Mac no se define. Así no se abren Chromes en el portátil al arrancar `npm run dev`.
- Para apagarlo en el VPS: `FANLINK_BROWSER_SUPERVISOR=false` en el `.env` y recrear el contenedor.

`FANLINK_BROWSER_KEEPALIVE_MS` es el intervalo base del keep-alive (mínimo 30 s, máximo 15 min, defecto 3 min). Cada cuenta añade un jitter de ±20 %.

`FANLINK_BROWSER_CHANNEL=chrome` y el modo headed con Xvfb (`DISPLAY=:99`) no cambian. Nunca se usa `--headless=new`. El UA y la huella son los nativos de ese Chrome.

Si falta `FANLINK_ENABLE_SEND`, está vacía o no vale exactamente `true`, no se envía. El Dockerfile la deja en `false`. El `.env` del servidor debe tener `FANLINK_ENABLE_SEND=true`. En el Mac: `export FANLINK_ENABLE_SEND=true` en `~/fanlink-start.sh`.

## Qué hace el supervisor

1. **Arranque persistente.** Después de las migraciones abre cada cuenta conectada (`hasStorageState`, sin login en curso, sin identidad cruzada ni sesión rechazada) con `leaseAlwaysOn`: el mismo directorio `data/profiles/<cuenta>` y el mismo proxy cifrado. Si el Chrome muere, lo relanza con backoff (1 s, 2 s, 4 s… hasta 5 min), siempre con ese perfil y ese proxy. Estas cuentas no se aparcan a los 10 minutos (`FANLINK_LIVE_KEEP_MS`).

2. **Reinicios de la app.** Al volver a arrancar se reabren todos los perfiles; la sesión vive en el directorio de Chromium y en el JSON cifrado de `data/sessions/`. Un cierre ordenado (`SIGTERM` o `SIGINT`) para el supervisor, persiste y cierra los contextos. **No borra** `data/profiles/`, `data/sessions/` ni `data/proxies/`. En el servidor se usa `docker compose stop` o `kill -SIGTERM`, nunca `kill -9`.

3. **Keep-alive ligero.** Cada pocos minutos, desde una pestaña ya abierta, se firma una lectura barata a `/api2/v2/users/notifications/count` con el `navigator.userAgent` nativo y se hace el `fetch` dentro de la página (mismas cookies y TLS). No se fuerza otro UA ni otra huella. Si falta una pestaña de OnlyFans, se usa la que haya; si la firma falla, se omite el tick y no se tumba la sesión.

4. **Aviso solo si OnlyFans pide login de verdad.** Si el contexto abierto navega a la URL de login o recibe un 401 en `users/me`, la lista de chats o el keep-alive, se llama a `markLoginRequired` y el dashboard avisa a la dueña o a un admin: «sesión caducada. Pulsa Reconectar.» Un reto transitorio (`/challenge`, Cloudflare), un relanzamiento del Chrome o un error de firma no generan aviso: solo salen en el log (`estado=reto`, `estado=cerrado`, `estado=reintento`). Un 401 de un estático u otra ruta no cuenta. Hasta que la reconexión termina bien, esa cuenta no se relanza.

5. **Proxy obligatorio por cuenta.** Sin `data/proxies/<cuenta>.bin` (o sin `FANLINK_SESSION_KEY` para leerlo) esa cuenta no arranca. La dueña o un admin ven en el dashboard: «Falta el proxy de esta cuenta. No se ha abierto el navegador.» Chatters y el resto de la agencia no ven ese aviso. Se usa el almacén y el cifrado actuales (`readAccountProxy` / `writeAccountProxy`). La contraseña no vuelve a la pantalla ni al log. Con el supervisor apagado (Mac) el proxy sigue siendo opcional, como antes.

Un login (Reconectar) hace ceder el Chrome del supervisor, abre la ventana exclusiva (en el servidor, sobre Xvfb; no es `--headless=new` y no cambia la huella) y, si el login termina bien, el supervisor vuelve a adoptar el mismo perfil.

## Visibilidad en el CRM

Los Chrome del servidor van con ventana sobre Xvfb. Eso no se enseña en el CRM. Para chatters y el resto de la agencia (Account Manager, Team Manager, Supervisor, Analyst) no hay estados del navegador, vista en vivo ni botones de Reconectar o Conectar: el CRM sigue funcionando con «Sin datos» si una cuenta no puede leer. Solo la dueña o un admin ven Operaciones, `/conectar`, el aviso de sesión caducada, el aviso de proxy y los botones de Reconectar.

## Proxies

Proxies HTTP del proveedor contratado, con usuario y contraseña comunes a todos los puertos, un puerto fijo por cuenta. Este repo no lleva host, usuario, contraseña, ids de cuenta ni puertos.

El inventario se configura en el `.env` del servidor con `FANLINK_PROXY_HOST`, `FANLINK_PROXY_PORTS` (lista o rango inclusivo), `DECODO_PROXY_USER` y `DECODO_PROXY_PASS`. Alternativa: `data/proxy-pool.bin` cifrado con `FANLINK_SESSION_KEY`. Si el fichero existe y se puede leer, se usa ese y no las variables de lista. Detalle en `DEPLOY.md` §3a.

Al conectar con «Proxy seguro de Fanlink», la app crea la sesión si falta y escribe `data/proxies/<accountId>.bin` con el primer puerto libre. Lo puede hacer la dueña o un admin; el proxy personalizado sigue siendo solo de la dueña. Si la cuenta ya tiene `.bin`, lo reutiliza. Si no queda ninguno, no abre Chrome y muestra «No quedan IPs dedicadas libres en el servidor.» Un mismo host:puerto no se comparte (sin esquema y sin resolver DNS; `localhost` y `127.0.0.1` son el mismo). El personalizado también mira los `.bin`, no solo las reservas. Al arrancar se migran los `.bin` existentes a `data/proxies/ports/<host_puerto>`. Si dos `.bin` comparten host:puerto, solo uno queda reservado y el log anota cuántos se han quedado sin reserva (`bins_sin_reserva`, sin host ni contraseña). El barrido no toca la reserva de una cuenta que sigue en el almacén ni una reserva reciente (menos de un minuto), para no liberar una asignación en curso. Solo se barre una reserva sin `.bin` de una cuenta que ya no está, cuando el fichero ya no es reciente. Al borrar el proxy o la cuenta se eliminan el `.bin` y esa reserva (creada con `open(..., 'wx')`, un solo escritor entre procesos) y el puerto vuelve al pool. Un `.bin` ilegible no cuenta como libre: se trata como ocupado si hay reserva de esa cuenta, o se lanza «Hay un fichero de proxy que no se puede leer.»

Formato de cada `.bin`: `http://HOST:PUERTO` más usuario y contraseña, cifrado con `FANLINK_SESSION_KEY`. No se imprimen cookies, tokens ni credenciales del proxy.

Con el supervisor encendido, sin `.bin` no se lanza Chrome y las lecturas no salen por la IP del servidor. Si falta el fichero de una cuenta ya conectada, el supervisor lo reintenta a los 5 minutos por si ya se ha escrito.

## Cómo probarlo en el servidor

Después de desplegar el SHA de esta rama en `feat/despliegue-servidor` (nunca en `main`):

1. Confirmar variables en el contenedor: `FANLINK_BROWSER_SUPERVISOR=true`, `FANLINK_BROWSER_CHANNEL=chrome`, `DISPLAY=:99`. El compose carga `.env` (`env_file`). No hace falta tocar el puerto 8080. En el primer arranque como `pwuser`, confirmar que el volumen `fanlink-data` es de uid 1000 (`chown` del entrypoint, o a mano si el contenedor no arranca como root).
2. Confirmar en el `.env` del servidor `FANLINK_PROXY_HOST`, `FANLINK_PROXY_PORTS`, `DECODO_PROXY_USER` y `DECODO_PROXY_PASS` (solo en el servidor, no en el repo). Las cuentas nuevas reciben un `.bin` al conectar. Las que ya tenían `.bin` lo reutilizan. Sin fichero y sin inventario, esa cuenta no abre Chrome y el dashboard muestra el aviso de proxy.
3. Recrear el contenedor desde la imagen nueva: `docker compose up -d --build --force-recreate`. Hace falta por Xvfb: el entrypoint de la imagen arranca `Xvfb :99` a 1920x1080 (la pantalla que se declara al navegador), y un `restart` o un `stop`/`up` sobre el contenedor existente vuelve a ejecutar el entrypoint de la imagen anterior, con Xvfb a otra resolución. Comprobar con `docker compose exec app pgrep -a Xvfb` que el comando lleva `-screen 0 1920x1080x24`. Después, en los reinicios normales (SIGTERM, `stop`/`up`) ya no hace falta recrear: el entrypoint quita un `/tmp/.X99-lock` huérfano (y los pid de x11vnc/noVNC) si el proceso ya no es un Xvfb vivo, espera a que el display :99 responda y entonces arranca la app y el supervisor. Tras el health 200, en los logs debe verse `supervisor=encendido` y `supervisor perfil=<id> estado=abierto` por cada cuenta conectada. `google-chrome --version` sigue siendo la estable de la imagen.
4. Comprobar en noVNC que hay un Chrome headed por cuenta, con su perfil, no headless.
5. Una vez recreado el contenedor con la imagen nueva (paso 3), un `docker compose stop` y `up` posterior (sin `--force-recreate`) debe arrancar otra vez el Xvfb de esa imagen a 1920x1080, sin quedarse en «Server is already active for display 99», y reabrir los mismos perfiles sin pedir login (si la sesión de OnlyFans sigue viva). Eso no sustituye el `--force-recreate` de la primera vez: un `stop`/`up` sobre el contenedor antiguo volvería a ejecutar el entrypoint anterior.
6. Si se mata solo el proceso de Chrome (no la app), el supervisor lo relanza en segundo plano con backoff y el mismo perfil/proxy. En el log sale `estado=cerrado` / `estado=reintento`. Mientras reintenta (antes del tope de 8), el dashboard no avisa. Si se agotan los 8 intentos, la cuenta queda parada y el dashboard muestra «El navegador de esta cuenta se paró tras varios cierres seguidos y no se reintenta solo. Pulsa Reconectar.»
7. Un login real de OnlyFans (navegación a `/login` o 401 de `users/me` / chats / keep-alive) avisa solo a la dueña o a un admin: «sesión caducada. Pulsa Reconectar.» Un reto transitorio no avisa; en el log sale `estado=reto`.
8. Entrar como chatter o como un rol de agencia que no sea admin: no debe verse Reconectar, Conectar, Operaciones ni avisos de sesión/proxy. Entrar como dueña o admin: sí.

No probar con `kill -9`. No imprimir cookies, tokens ni contraseñas de proxy.

## Qué cubren los tests automáticos

Hay tests de unidad de los cinco puntos (supervisor, cierre sin borrar, keep-alive con UA nativo y sin cookie en la página, aviso de login real, proxy obligatorio) más el flag de entorno, el backoff, el jitter, que un reto o un relanzamiento no avisan, que el login hace ceder el perfil, y que chatters/agencias no ven avisos de sesión. No lanzan una granja de Chromes reales en CI.

## Tras importar el volcado (login de la dueña)

Después de copiar el PGlite del Mac a Postgres (`FANLINK_PGLITE_DIR=… DATABASE_URL=… node deploy/pglite-to-postgres.mjs`; las migraciones del destino ya tienen que estar aplicadas), el entrypoint del volcado serializa solo las columnas `json`/`jsonb` que declara el esquema. Los arrays nativos de Postgres (`text[]` y similares) se dejan como están.

Para crear o resetear el login owner, aunque el volcado ya traiga otro owner:

```sh
OWNER_PASSWORD='…' node scripts/set-owner-login.mjs --email <email-del-owner>
```

O, sin variable de entorno, el script pide la contraseña por stdin (no se muestra). Nunca se pasa en argumentos ni se escribe en el log. Mínimo 12 caracteres.

- Si el email ya existe, lo convierte en owner (`role` y `level` owner, todos los permisos, estado activo) y cambia la contraseña. El hash es el de Better Auth, el mismo que al aceptar una invitación.
- Si no existe, crea la cuenta con rol owner. El `--name` es opcional (si falta, usa el nombre que ya tuviera o la parte local del correo).
- No quita el rol owner a otras cuentas que ya lo tuvieran. Después, entra en el CRM con ese email y la contraseña nueva.

`scripts/create-owner.mjs` sigue sirviendo solo para una base vacía (se niega si ya hay un owner). Tras un import, usa `set-owner-login.mjs`.
