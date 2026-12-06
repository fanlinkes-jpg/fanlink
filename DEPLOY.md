# Despliegue en un VPS

Esto no despliega nada por sí solo. Prepara Postgres, la app y Chromium, y deja `data/profiles` en un volumen.

## 1. Máquina

Hace falta Docker y un VPS con escritorio virtual solo si quieres ver la ventana de login. En un servidor sin pantalla, Conectar no puede abrir Chromium visible: el login de OnlyFans sigue pidiendo una persona delante. El resto de lecturas usa el perfil que ya guardaste. Ese directorio (`data/profiles/<cuenta>`) lo abre un solo Chromium por cuenta: Conectar cierra la sala y espera como mucho 25 s a que terminen las lecturas en curso. Si siguen, no abre la ventana. No cierra el navegador debajo de una lectura. Fans en línea no navega la página de la escucha. No arranques otro proceso sobre la misma carpeta. Al soltar el perfil, Fanlink reescribe la sesión cifrada para no guardar una `sess` vieja.

No generes otra `FANLINK_SESSION_KEY` si ya tienes `data/sessions`. Esa clave descifra las sesiones y los proxies.

## 2. Arranque

En el servidor, con la clave que ya usas:

```bash
export FANLINK_SESSION_KEY="la clave que ya tienes"
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
docker compose up --build
```

Si aplicas el complemento de `deploy/` (Caddy, entrypoint, `shm_size`, `/api/health`):
hace falta también `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` y `FANLINK_DOMAIN` en `.env`.
El entrypoint corre `npm run db:migrate` al arrancar. Caddy no debe bufferizar el SSE
(`deploy/Caddyfile` usa `flush_interval -1`). Si falta `FANLINK_ENABLE_SEND`, está vacía
o no vale exactamente `true`, no se envía. El Dockerfile la deja en `false`; el `.env`
del servidor debe tener `FANLINK_ENABLE_SEND=true`. En el Mac: `export FANLINK_ENABLE_SEND=true`
en `~/fanlink-start.sh`. `FANLINK_ENABLE_MASS_SEND` queda en `false` salvo que la pongas a `true` a propósito.
El 8080 ya no se publica; noVNC queda en `127.0.0.1:6080`.

Logs de Caddy (`deploy/Caddyfile`):

- `access.log` (en el volumen `caddy-data`, `/data/access.log`) omite los tokens: en `/invitacion/<token>`, `/restablecer/<token>` y `?token=` el valor sale como `[omitido]`, también en el `Referer`; `Cookie`, `Authorization`, `Proxy-Authorization` y `Set-Cookie` no se escriben.
- Rota a los 50 MiB y guarda como mucho 5 ficheros rotados; un fichero rotado se conserva hasta 30 días (`roll_keep_for 720h`) y después se borra.
- El Caddyfile va montado como fichero único (`./deploy/Caddyfile:/etc/caddy/Caddyfile:ro` en `docker-compose.yml`). Tras un `git checkout`/`pull` que lo cambie, el contenedor sigue viendo el fichero viejo: recréalo con `docker compose up -d --force-recreate caddy`.

- Postgres queda en el volumen `pgdata` y no publica el puerto 5432 al host.
- La contraseña sale de `POSTGRES_PASSWORD` (generarla en hex: `openssl rand -hex 32`). No hay una clave fija en el compose.
- El compose carga `env_file: .env` (además de interpolar las variables). Tiene que existir `/opt/fanlink/.env` (o el directorio del compose) con las obligatorias y las compuertas de envío.
- La app tiene `init: true` (reapera zombies de Chrome) y `mem_limit: 8g`.
- `VITE_AUTH_ENABLED` queda en `true`. Con `DATABASE_URL`, apagar el acceso dejaría la app cerrada a propósito.
- Al arrancar el proceso con Postgres, el planificador de sincronización también arranca. No hace falta abrir antes una página.
- `data/profiles`, `data/sessions` y `data/proxies` viven en el volumen `fanlink-data`, montado en `/app/data`. Su nombre en Docker es fijo, `fanlink_fanlink-data` (`name:` en `docker-compose.yml`): no depende de la carpeta desde la que lances el compose ni de `-p`. Ver «No borres el volumen de datos» (2d-ter).

La imagen usa `NITRO_PRESET=node-server` y arranca con `node .output/server/index.mjs`. Playwright va en la imagen base.

Para comprobar Postgres sin Docker, con la base ya creada:

```bash
export DATABASE_URL="postgres://fanlink:${POSTGRES_PASSWORD}@127.0.0.1:5432/fanlink"
npm run db:migrate
```

Tiene que listar las migraciones aplicadas, incluida `0019_chat_author.sql` y `0033_outbound_match_unique.sql`. `npm run db:migrate` es el paso que las aplica: la 0033 desempareja los borradores repetidos de un mismo mensaje y después crea el índice único. Los tests de la suite usan PGLite, que ejecuta los mismos SQL. Un test contra Postgres de verdad solo corre si `DATABASE_URL` apunta a una base vacía de pruebas: `node --experimental-strip-types --test server/of-sessions/test/postgres.test.ts`.

## 2b. Primera cuenta Owner

El registro está cerrado y las invitaciones no dan el rol Owner. En una base vacía, después de las migraciones, crea la primera cuenta así. La contraseña no se imprime; mínimo 12 caracteres:

```bash
# Dentro del contenedor de la app, o en el host con la base ya migrada:
OWNER_PASSWORD='…' node scripts/create-owner.mjs --email duena@agencia.com --name "FANLINK"
```

Si no pones `OWNER_PASSWORD`, el script la pide por stdin y no la muestra. Si ya hay un owner, sale con error y no toca nada. Con PGlite, usa `FANLINK_PGLITE_DIR` en lugar de `DATABASE_URL` (no abre `data/pglite` por defecto).

## 2c. Chrome estable

La imagen x86 instala Google Chrome estable del repositorio oficial de Google. Playwright lo lanza con `channel: "chrome"` porque `FANLINK_BROWSER_CHANNEL=chrome` va por defecto en el contenedor (Dockerfile y compose). Chrome va con su **identidad real** (UA, `navigator.platform`, `userAgentData` y `Sec-CH-UA` del binario Linux): no se pone ningún override de UA, plataforma ni client hints. La huella fija del Mac (Chrome/131 macOS, `MacIntel`) en un Chrome 158 Linux dejaba WebGL, fuentes, APIs y el iframe del captcha (al que no llegaba el override de la pestaña) diciendo otra cosa, y desde ese cambio todos los captchas del login daban «captcha wrong». Las peticiones de Node (api2 firmada, sondas, miniaturas, medios, HLS) usan el UA que da el propio Chrome. Al arrancar la app, antes de sync y lecturas, se abre un momento un Chrome sin cuenta (sin perfil de creadora, sin proxy, en about:blank), se lee `navigator.userAgent` y se cierra. El UA se guarda en `data/browser-identity.json` (0600, escritura atómica; solo UA, versión del binario y fecha) y al arrancar solo se acepta si la versión coincide con `/opt/google/chrome/chrome --version` (o `FANLINK_CHROME_BINARY`); si no, se borra. Mientras no hay UA, las peticiones esperan hasta 60 s y luego fallan con «UA nativo de Chrome aún sin leer…»: nunca salen con el UA del Mac. Si la lectura falla no se para el arranque: reintenta a los 5 s, 15 s, 1 min y luego cada 5 min. Logs: `identidad=nativa fichero=cargado|sin-fichero|otra-version|sin-version binario=…`, `lectura=ok|fallo intento=N motivo=…`, `identidad=nativa origen=navegador|fichero ua=…`. `npm run probe:sign` y `probe:vault` (otro proceso) toman el UA del fichero; sin él fallan y piden arrancar la app antes. El viewport del contexto sigue en 1440x900 y `screen` se declara 1920x1080 (para que `outer` no rebase la pantalla). Xvfb arranca en 1920x1080, al menos tan grande como `screen`. **Hay que recrear el contenedor** desde la imagen nueva (`docker compose up -d --build --force-recreate`): el tamaño de Xvfb lo fija el entrypoint de la imagen, y un `restart` (o `stop`/`up` sobre el contenedor existente) vuelve a ejecutar el entrypoint de la imagen anterior, con Xvfb a otra resolución. Tras recrear, comprobar con `docker compose exec app pgrep -a Xvfb` que el comando lleva `-screen 0 1920x1080x24`. Locale y zona horaria van en es-ES / Europe/Madrid por defecto (FANLINK_BROWSER_LOCALE, FANLINK_BROWSER_TIMEZONE). Accept-Language es el locale, «es-ES» a secas: cabecera, `navigator.languages` e Intl coinciden en la página y en los iframes de otro origen (el del captcha). El override CDP de una lista más larga (`es-ES,es`) no llega al iframe; `--accept-lang=es-ES,es` con `LANG=es_ES.UTF-8` igualaba página e iframe, pero Intl daba «es». Deben cuadrar con el país de la IP del proxy: el servidor no lo deduce ni lo comprueba; ver 3c. Al arrancar y al asignar un proxy se registra `[fanlink:red] AVISO proxy-pais=sin-comprobar …` (sin credenciales) hasta que se declare `FANLINK_PROXY_COUNTRY_CHECKED`. Log: `vista=live … ua-forzado=no`. `FANLINK_BROWSER_IDENTITY=mac` vuelve a la huella del Mac. Las sesiones hechas con la huella del Mac no valen con la nativa: hay que Reconectar. Todos los contextos (login, lecturas, supervisor, vista, `launch()` y la sonda) llevan `--disable-blink-features=AutomationControlled` (en Playwright 1.64 `--enable-automation` no se pasa: webdriver lo enciende `--remote-debugging-pipe` si falta ese flag). El teclado del login manda cada ASCII imprimible como una pulsación real de la distribución US (tabla de Playwright: `key`, `code` y `keyCode`, p. ej. punto = `Period`/190, `@` = `Digit2`/50): keyDown con `text`, keyUp y, para los que llevan Mayús (`@ # $ % & ( ) " : < > ? { } | ~ _ + ^ *` y las mayúsculas), Shift real (`modifiers` 8, keyDown/keyUp de Shift alrededor), con pausas variables; `insertText` queda para lo que no es ASCII (la contraseña también genera keydown/keypress/keyup). Un test con navegador real escribe los 95 ASCII imprimibles en un input de contraseña por la misma ruta que la vista del login y compara el valor exacto (antes el punto llegaba como Supr y `x@gmail.com` como `x@gmailcom`). El override CDP de la huella Mac no lleva `acceptLanguage` (evita «es-ES,es;q=0.9;q=0.9» y una cabecera distinta en el iframe del captcha). Toda pestaña propia se abre con `newArmedPage` (override de UA aplicado antes del primer `goto`): con solo el evento `page`, `newPage()`+`goto` sacaba `HeadlessChrome` en el primer documento. El supervisor relanza Chrome con backoff, jitter de ±20 % y un tope de 8 intentos seguidos. El contador solo vuelve a 0 con el primer keepalive bueno o tras 5 minutos abierto sin cerrarse (un Chrome que abre y muere enseguida no entra en bucle). Agotado el tope, la cuenta queda parada de verdad (el reconcile de cada 3 min no la reabre), con el aviso «El navegador de esta cuenta se paró tras varios cierres seguidos y no se reintenta solo. Pulsa Reconectar.» en el panel, hasta que alguien reconecte (o pause y reactive la creadora). Log: `estado=parado motivo=reintentos-agotados … accion=reconectar` y `estado=reanudado motivo=accion-manual`. El log de users/login distingue `rechazo=captcha` (400 código 102), `rechazo=401` y `rechazo=403`. No hay reintento automático tras «Captcha wrong». Log adicional: `[fanlink:login] cuenta=… webdriver=si|no|desconocido proxy.puerto=…` (sin credenciales). Diagnóstico del login embebido: `[fanlink:login] … envio=users/login campos=…` (solo nombres de campos), `respuesta=users/login status=… error.code=… error.message="…"` (saneado) y `captcha=<host/ruta> status=…`; nunca valores, cookies, cabeceras ni tokens. En el Mac no definas `FANLINK_BROWSER_CHANNEL`.

**Versión de Chrome y caché de Docker.** La capa de apt que instala Chrome (y Xvfb, noVNC, el cliente de Postgres) va en el `Dockerfile` antes de `COPY . .`: un cambio de código ya no la invalida y un `--build` normal reutiliza el mismo Chrome. Solo se rehace si cambia esa capa o la imagen base, o con `--no-cache`/`--pull`; entonces llega el Chrome estable del día (no se fija versión: Google no mantiene las antiguas en su repositorio). El primer `--build` tras este cambio sí rehace la capa (otra posición en el Dockerfile) y puede traer otro Chrome. Al arrancar, si la versión no es la de `data/browser-identity.json`, el log lo dice: `AVISO chrome-version=cambia antes=… ahora=… huella=cambia-con-la-version` (UA, client hints y WebGL van con la versión). La compilación de la app (`npm run build`) corre ahora con `TZ=Europe/Madrid`, que antes solo estaba en tiempo de ejecución.

Vista nativa en el servidor: el viewport es fijo en 1440x900 mientras haya reto de Cloudflare, formulario de login (texto del documento o campo de contraseña visible) o no haya sesión, y con la sesión iniciada sigue el tamaño del panel (`Emulation.setDeviceMetricsOverride` con los límites de siempre, 320-2560 x 240-1600, y `screen` siempre 1920x1080) para llenar el panel sin bandas; si vuelve el login, otra vez fijo, y al cerrar la sala la pestaña vuelve a 1440x900. Cambiar el viewport no para ni reinicia el screencast (medido con Chrome real: los fotogramas siguen en el mismo stream con el tamaño nuevo) y el resize del panel no cuenta como gesto. Calidad JPEG fija (FANLINK_LIVE_QUALITY, 80 por defecto); el canvas del cliente mantiene un buffer estable (2x del viewport) para que el 1x y la captura nítida no lo vacíen. Con el buffer del socket lleno, el último fotograma espera y sale al vaciarse (solo se sustituye uno anterior que seguía esperando). El login de Reconectar y el captcha siguen siempre en 1440x900. Log: `viewport=775x885 modo=panel|fijo motivo=panel|login|sesion|reto|reto-listo`. Sin probar contra OnlyFans: cómo se ve su diseño con un panel estrecho (puede cambiar a móvil). Cada llamada api2 deja `[fanlink:red] llamada cuenta=… tipo=api2-lectura GET /api2/v2/chats/:id/messages status=200 ms=360 salida=proxy` (ruta sin query ni ids; `FANLINK_NET_TIMING=false` lo apaga). Cada 10 s con actividad: `[fanlink:live] fotogramas cuenta=… enviados-1x=A enviados-2x=B capturas-nitida=C kb-medio=K descartados=D nitida-omitida=S kb-max=M input-a-fotograma-ms=medio/máx calidad=Q segundos=T hora=…` (`descartados` = fotogramas sustituidos por otro más nuevo mientras esperaban). Además, en Linux no se minimiza la ventana (Xvfb no tiene gestor de ventanas y el bucle «reoculto motivo=vigia» cada segundo desaparece; log `ventana=sin-ocultar motivo=linux`) y una página quieta ya no reinicia el screencast cada 10 s. Con la pantalla quieta se manda una captura nítida a 2x (`clip.scale=2`) sin cambiar `devicePixelRatio`. Cada captura emite además dos fotogramas 1x de eco (medido en Chromium: A, algo distinto, y luego B, el original; con la página quieta llegaban A,B,A,B…). Comparar solo con el fotograma anterior no basta, así que `ScreencastEcho` (`screencast-dedupe.ts`) retiene los fotogramas que llegan durante la captura y 300 ms después, los acusa sin pintarlos ni relanzar el temporizador, y al cerrarse la ventana mira todos: es cambio real cualquier fotograma que no sea el último pintado ni un eco aprendido de esa pantalla (la primera captura tras pintar una pantalla nueva aprende sus A y B). Así un cambio que aparece y se revierte dentro de la captura también se repinta y vuelve a quedar nítido, y una página quieta hace 1 captura y 2 fotogramas en 10 s. Un gesto del visor cierra esa ventana al instante (el scroll y las teclas no esperan), y con un campo de texto enfocado (`input`, `textarea`, `select`, `contenteditable`) no se hace la captura nítida porque el cursor parpadea y cada parpadeo es un cambio real. `FANLINK_LIVE_SHARP=false` (también `0`, `off` o `no`) apaga la captura 2x; por defecto sigue encendida. El log de fotogramas es `enviados-1x` / `enviados-2x`, `capturas-nitida` y `hora=` (Europe/Madrid con offset). Si se cierra el WebSocket de la vista (por ejemplo, al reiniciar el servidor), el visor reintenta solo hasta 5 veces seguidas con espera creciente (0,8 s, 1,6 s, 2,4 s…, unos 12 s), salvo un `bye` del servidor; el contador vuelve a cero al pintar el primer fotograma de cada conexión, no al abrir el socket. Los errores técnicos de red o de reinicio (como el `Invariant failed` del cliente de funciones de servidor, que aparece cuando el proxy contesta 502 sin `Content-Type`) no se enseñan: la app muestra «El servidor se está reiniciando…», reintenta sola y quita el aviso al reconectar (`src/lib/user-error.ts`).

Una sola fuente de sesión: antes de cada lectura api2, si el Chrome de la cuenta está abierto, sus cookies de onlyfans.com pasan al JSON cifrado (log `[fanlink:sesion] cookies=sincronizadas cambiadas=<nombres>`; nunca valores). Nunca se llama a logout.

Chrome y Node corren como `pwuser` (uid 1000, el usuario de la imagen Playwright) para poder usar el sandbox. El entrypoint arranca como root, hace `chown -R pwuser:pwuser /app/data` y `chmod 700` en `profiles`, `sessions` y `proxies`, y entonces baja a `pwuser`. No se cambia el UA ni la huella.

En volúmenes **ya existentes** (creados cuando la app corría como root), el bot Servidor debe, **antes o en el primer arranque de esta imagen**:

```bash
# Si el entrypoint corre como root (por defecto) ya hace este chown solo.
# Si hace falta hacerlo a mano, con la app parada:
docker compose run --rm --user root --entrypoint chown app -R pwuser:pwuser /app/data
# equivalente sobre el volumen:
# docker run --rm -v PROJECT_fanlink-data:/app/data --user root IMAGEN chown -R 1000:1000 /app/data
```

Sin ese `chown`, `pwuser` no puede escribir perfiles, sesiones ni proxies y Chrome no arranca.

La versión mayor de Chrome en el servidor tiene que coincidir con la del Mac. En el contenedor:

```bash
docker compose exec app google-chrome --version
```

En el Mac, abre Chrome → Acerca de Google Chrome, o en una terminal `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --version`. Si la mayor no coincide, actualiza Chrome en el Mac o reconstruye la imagen para que instalen la misma estable. No se usa `--headless=new`: en el VPS el navegador va con Xvfb (`DISPLAY=:99`).

### 2c-bis. Sandbox de Chrome en el host (Ubuntu 24.04)

Playwright añade `--no-sandbox` salvo que se pida el sandbox. En el contenedor `FANLINK_CHROME_SANDBOX=true` (compose) lo pide, y Chrome usa su sandbox de namespaces: crea un user namespace como `pwuser`. Sin más, Docker lo bloquea y Chrome muere con `Failed to move to new namespace… Operation not permitted` y `setuid sandbox: failed to move to new namespaces`. No se usa `--no-sandbox`, ni `privileged`, ni `CAP_SYS_ADMIN`, ni `seccomp=unconfined`. En el Mac no se define la variable y nada cambia.

El compose de la app lleva:

```yaml
security_opt:
  - seccomp=./deploy/seccomp/chrome.json   # default de Docker + clone/unshare/setns
  - apparmor=fanlink-chrome                # docker-default + userns (y unix/mqueue/io_uring, por abi 4.0)
```

- `deploy/seccomp/chrome.json` es el perfil por defecto de Docker (`deploy/seccomp/docker-default.json`, copia de `moby/profiles`) con una sola regla más: `clone`, `unshare` y `setns` permitidos sin `CAP_SYS_ADMIN`. Se regenera con `python3 deploy/seccomp/build-chrome-json.py`.
- `deploy/apparmor/fanlink-chrome` es el `docker-default` actual con `userns,` (lo exige `kernel.apparmor_restrict_unprivileged_userns=1`), y `unix,`, `mqueue,` e `io_uring,` (con abi 4.0 hay que nombrarlos). Sigue negando `mount`, escrituras en `/proc` y `/sys`, y señales o ptrace fuera del contenedor.
- La ruta de seccomp es relativa: ejecuta `docker compose` desde la carpeta del repo (`/opt/fanlink`).
- El compose no usa `no-new-privileges`. El sandbox de namespaces no lo necesita; solo afectaría al setuid sandbox, que Chrome usa como reserva.

**En el host, una vez (y tras cada cambio del perfil), como root:**

```bash
cd /opt/fanlink
sudo install -m 644 deploy/apparmor/fanlink-chrome /etc/apparmor.d/fanlink-chrome
sudo apparmor_parser -r -W /etc/apparmor.d/fanlink-chrome
sudo aa-status | grep fanlink-chrome        # tiene que salir
```

Persistencia: todo lo que hay en `/etc/apparmor.d/` lo carga `apparmor.service` en cada arranque (`systemctl is-enabled apparmor` → `enabled`). No toques `kernel.apparmor_restrict_unprivileged_userns`: queda en 1. Si el perfil no está cargado, `docker compose up` falla con `apparmor profile fanlink-chrome not found` (no arranca sin protección).

**Aplicar y comprobar:**

```bash
cd /opt/fanlink
git pull
docker compose up -d --build --force-recreate app
docker inspect -f '{{.AppArmorProfile}} {{json .HostConfig.SecurityOpt}}' $(docker compose ps -q app) | cut -c1-200
# Chrome con el mismo lanzador que el supervisor, perfil temporal, con sandbox:
docker compose exec -u pwuser app node --experimental-strip-types deploy/check-chrome-sandbox.ts
# → "[sandbox] OK: Chrome con sandbox de namespaces." (chrome://sandbox: "You are adequately sandboxed")
docker compose logs --since 5m app | grep -i -E "supervisor|sandbox|namespace"
```

`-u pwuser` es obligatorio: `docker compose exec` entra como root y Chrome no arranca como root con sandbox. Si sigue fallando, en el host `sudo journalctl -k --since "10 min ago" | grep -i -E "apparmor=\"DENIED\".*fanlink-chrome|userns"` dice qué regla falta.

### 2c-ter. Perfiles copiados y fallos de arranque de Chrome

Chrome nunca abre un perfil cuyo `SingletonLock` apunta a otro equipo (`MacBook-…-pid`, o el hostname de un contenedor anterior: cada `--force-recreate` cambia el hostname). Sale con el código 21 y Playwright solo dice `Target page, context or browser has been closed`. Antes de cada lanzamiento, Fanlink limpia `SingletonLock`, `SingletonSocket` y `SingletonCookie` si el pid ya no vive, si el cerrojo es de otro equipo y ese pid no es un Chrome con ese perfil (solo en Linux), o si `SingletonLock` es un fichero normal (un copiado que desreferenció el enlace). El log dice `cerrojo=limpiado motivo=otro-equipo|pid-muerto|roto`. **Guardia entre contenedores:** el pid de un cerrojo de otro hostname no se ve desde este contenedor (otro pid-namespace), así que ese cerrojo solo se limpia si `profiles/<cuenta>/.fanlink-owner` (hostname, pid y fecha, `600`) no existe o no se ha refrescado en 30 s. Quien tiene el Chrome abierto lo refresca cada 10 s y lo borra al cerrarlo. Si está fresco, Fanlink no lanza un segundo Chrome sobre el mismo perfil: log `cerrojo=ajeno propietario=fresco … accion=no-lanza` y el error «Hay otro Chromium con el perfil de esta cuenta…». Tras un `--force-recreate` normal el contenedor viejo ya ha cerrado sus Chrome (el fichero se borra) o lleva más de 30 s sin refrescarlo; si el nuevo arranca antes, el supervisor reintenta con su backoff hasta que el propietario caduca.

**Perfil ausente con sesión cifrada.** Si falta `data/profiles/<cuenta>` pero existe `data/sessions/<cuenta>.json`, las lecturas y la vista ya no abren un contexto efímero (`launch()` + storageState): Fanlink descifra antes la sesión, crea el directorio (`700`), abre el perfil persistente con la misma fábrica y la misma huella y lo siembra con las cookies y el `localStorage` de la sesión. Log: `perfil=recreado-desde-sesion uso=lectura|vista indexeddb=no-restaurado`. Si la sesión no se descifra (otra `FANLINK_SESSION_KEY`) o no se puede leer, no se crea ningún directorio ni se abre Chrome: el error queda en la cuenta. Si Chrome no abre el perfil recién creado, ese directorio se quita (`perfil=recreado-descartado`). Límites: IndexedDB no se restaura (no está en la sesión cifrada) y el perfil nuevo tiene otras semillas de Chrome en `Local State` (`client_id2`, `low_entropy_source3`). No está comprobado que OnlyFans acepte un perfil recreado así; si pide login, Reconectar.

Si Chrome no arranca, el log trae lo que Chrome escribió en stderr, sin la línea de argumentos ni credenciales:

```bash
docker compose logs --since 15m app | grep -A22 -E "chrome-no-arranca|estado=reintento"
```

El bloque incluye `env:` (uid, HOME y si es escribible, XDG_*, DISPLAY) y `flags:` (solo los nombres, sin valores). El entrypoint baja a `pwuser` con `HOME=/home/pwuser`: `setpriv` dejaba `HOME=/root`, que `pwuser` no puede escribir, y Chrome perdía crashpad (`chrome_crashpad_handler: --database is required`), NSS y la caché de fuentes. Si aun así el HOME heredado no es escribible, Fanlink le pasa a Chrome el HOME de su usuario (o `/tmp/fanlink-home-<uid>`) y lo dice con `entorno=corregido`.

Para comparar el entorno del proceso de la app con el de `exec -u pwuser` (solo rutas, sin secretos):

```bash
docker compose exec app sh -c 'p=$(pgrep -o -f "node .output/server/index.mjs"); echo "uid=$(stat -c %u /proc/$p)"; tr "\0" "\n" < /proc/$p/environ | grep -E "^(HOME|USER|LOGNAME|XDG_[A-Z_]+|DISPLAY|TMPDIR)="'
docker compose exec -u pwuser app sh -c 'id -u; env | grep -E "^(HOME|USER|LOGNAME|XDG_[A-Z_]+|DISPLAY|TMPDIR)="; test -w "$HOME" && echo home-escribible'
```

Si hace falta más detalle, pon `DEBUG=pw:browser*` en `.env`, recrea la app y filtra (quita el proxy de la salida):

```bash
echo 'DEBUG=pw:browser*' >> .env && docker compose up -d --force-recreate app
sleep 90; docker compose logs --since 3m app 2>&1 | grep -E "pw:browser|chrome-no-arranca|cerrojo" \
  | sed -E 's/--proxy-server=[^ ]+/--proxy-server=***/g; s#//[^ /@]+@#//***@#g' | tail -80
sed -i '/^DEBUG=pw:browser/d' .env && docker compose up -d --force-recreate app
```

### 2c-quater. Ventana del supervisor, barra de flags, «¿Restaurar páginas?» y reconectar

- **Pestaña visible.** Al abrir (`estado=abierto`) el supervisor **no navega**: cierra las `about:blank` de más y deja la pestaña en blanco (log `inicio=sin-navegar cerradas=N`). Con sesiones migradas de otro equipo, llevar la web de OnlyFans a esa pestaña hizo que la propia web pidiera `/users/me` con otra huella y recibiera 401, y el supervisor marcó las cuentas como caídas. `FANLINK_SUPERVISOR_OPEN_HOME=true` vuelve a abrir `https://onlyfans.com/` (solo con sesiones hechas en este servidor). El proxy se autentica por el contexto de Playwright, sin diálogo.
- **Señales de la web ≠ sesión caída.** Un 401 en la pestaña o la página de login ya no marcan la cuenta: el supervisor lo confirma con la API firmada y la sesión cifrada (la misma ruta que las lecturas). Si la API la acepta: `estado=sesion-web motivo=401|login api=no-confirma accion=sigue`. Solo con 401 o invitado confirmados: `estado=sesion motivo=…` y la cuenta pasa a caducada. La ventana tampoco guarda cookies mientras se ve el login (`sesion=no-guardo motivo=login-visible`), así que la sesión cifrada no se pisa. Fanlink no llama nunca a logout.
- **Al arrancar** el supervisor revisa una vez las cuentas marcadas caídas que aún tienen sesión guardada: `revisar-caida=revivida|caida|sin-dato`. «revivida» = la API firmada dio 200 y la cuenta vuelve a activa sin reconectar.
- **Huella x-bc.** Al abrir un perfil, Fanlink impone en `localStorage` el `bcTokenSha` de la sesión cifrada (si el perfil copiado traía otro).
- **Barra «flag no admitido».** La imagen instala la política gestionada `/etc/opt/chrome/policies/managed/fanlink.json` con `CommandLineFlagSecurityWarningsEnabled=false`. Solo quita la barra; `--disable-blink-features=AutomationControlled` sigue igual. Comprobar en noVNC: `chrome://policy` la muestra.
- **«¿Restaurar páginas?».** `stop_grace_period: 60s` en la app: en SIGTERM la app cierra cada Chrome y guarda las sesiones antes de salir (Docker mataba a los 10 s). Además, en Linux, antes de cada lanzamiento Fanlink marca `profile.exit_type=Normal` en `Default/Preferences` si quedó en `Crashed` (log `salida=marcada-limpia`). Sin flags nuevos.
- **Conectar o reconectar una cuenta** (todo dentro del CRM, sin noVNC ni ventanas nuevas):
  1. En el CRM: **Creadoras → la creadora → Reconectar**, o `/conectar?creadora=<id>`. Pulsa **Reconectar** (o **Iniciar sesión en OnlyFans**).
  2. En la misma ficha aparece la página de login de OnlyFans: es la pestaña del Chrome del servidor para esa cuenta (su proxy, su sandbox), enviada por screencast CDP por `wss://<dominio>/api/login-view`. Ratón, teclado y pegar (Ctrl/Cmd+V) van a esa pestaña; captcha y 2FA también. El tamaño de la página no cambia.
  3. Al llegar al feed, Fanlink guarda la sesión cifrada, la vista se cierra sola, la ficha pasa a activa y el supervisor adopta esa cuenta en el momento (Chrome sigue en el servidor 24/7).
  - El socket solo acepta el mismo origen que el CRM y un pase de un solo uso (30 s) que pide la dueña o un admin. Logs: `[fanlink:login] vista=crm abierta|cerrada cuenta=<id>`.
  - Log de entradas del login (sin texto, teclas sueltas ni coordenadas): `[fanlink:login] cuenta=<id> input=mouse action=down|up button=left|right|middle` y `input=key key=Enter|Tab|Escape down=si|no`. Cada clic deja dos líneas. Si termina en `ignorado=si`, ese evento no llegó a la página.
  - Doble envío. Solo se descartan los eventos de bajada (clic down y Enter down); el mouse up y el Enter up pasan siempre. El bloqueo se arma al aceptar un clic sobre un botón o un `input[type=submit]` o un Enter (no al pulsar un enlace o una etiqueta) y vale 3 s hasta que llega el POST a `users/login`, o mientras siga en vuelo una petición al proveedor del captcha que EMPEZÓ dentro de esa ventana (un captcha que empieza con la ventana caducada, por una recarga o una petición colgada, no bloquea nada). Si en 3 s no llega el POST ni hay captcha en vuelo, se suelta. El objetivo del clic se resuelve con `page.evaluate` (máx. 750 ms; ante la duda se trata como botón) ANTES de decidir: solo el botón submit y Enter se descartan; un clic sobre un campo, un enlace, una etiqueta o el iframe del captcha pasa siempre, también dentro de la ventana, y no la arma. Reserva BAJA (`login-view.ts`, 184-187): si la página está ocupada más de 750 ms, un clic en un campo se trata como botón y arma la ventana de 3 s; un Login legítimo en ese intervalo puede ignorarse (no hay doble POST). Un clic ignorado no alarga la ventana: solo el mouse up o Enter up de un down aceptado que armó la ventana la alarga (pulsar Login cada 2 s sin POST deja pasar un clic de cada dos). Con el POST en vuelo (`envio=users/login`) se ignoran clics y Enter de esa cuenta, aunque haya dos vistas abiertas. Cada POST se sigue por su petición y se libera con la respuesta, con un fallo de red (`requestfailed`) o al terminar; en un 400 («Captcha wrong») se libera al instante para poder resolver el captcha visible; tras otra respuesta hay un enfriamiento de 1,5 s; tras un fallo de red no hay enfriamiento. Un POST que sigue en vuelo más de 30 s no se suelta en silencio: un temporizador propio (independiente de los clics) registra `aviso=sigue-en-vuelo>30s` y el bloqueo se mantiene hasta que termine la petición, con un tope de 90 s. Doble POST posible, aceptado y sin probar contra OnlyFans: (1) a los 90 s, si el POST sigue vivo, el tope suelta el bloqueo y un clic o Enter puede enviar otro; (2) si el POST sale con un retraso de más de 3 s tras el clic sin captcha en vuelo, la ventana ya se soltó y un segundo clic puede enviar otro POST antes de que llegue el primero. Un captcha colgado que empezó dentro de la ventana bloquea solo Login/Enter hasta el tope de 90 s; los campos y el iframe siguen respondiendo. El bloqueo se borra al empezar un login nuevo y al cerrar la pestaña de login (cerrar otra pestaña del mismo contexto no lo suelta). Fanlink nunca reenvía `users/login` por su cuenta. Sin probar contra OnlyFans.
  - Caddy no necesita nada especial: `reverse_proxy` pasa el upgrade de WebSocket. En el arranque la app escribe `[fanlink:live] websocket=enganchado rutas=/api/live-view,/api/login-view`; sin esa línea, la imagen es anterior a este cambio.
  - noVNC (`127.0.0.1:6080`) queda solo para soporte técnico.

El supervisor 24/7 (`FANLINK_BROWSER_SUPERVISOR=true` en el contenedor; en el Mac no se define) se documenta en `docs/despliegue-notas.md`.

## 2d. Copias de seguridad

`deploy/backup.sh` se ejecuta en el **host**, no dentro del contenedor. Crea un directorio con `umask 077` y `chmod 700` (solo el usuario que lanza el cron puede leerlo). Comprueba el volumen `fanlink-data` con `docker volume inspect` (o el nombre real montado en `/app/data`). Si el volumen no existe sale con código 2; si el dump o el tar salen vacíos, con código 3. En ambos casos escribe un mensaje claro en stderr y no da la copia por buena.

Cron, por ejemplo a las 03:15 hora de Europe/Madrid, conservando 7 días (el propio script borra los directorios más viejos):

```bash
# /etc/cron.d/fanlink-backup  (ajustar usuario y rutas)
15 3 * * * root FANLINK_COMPOSE_DIR=/opt/fanlink BACKUP_DIR=/var/backups/fanlink /opt/fanlink/deploy/backup.sh >> /var/log/fanlink-backup.log 2>&1
```

Cada pasada deja `/var/backups/fanlink/AAAAMMDD-HHMM/fanlink.dump` (formato custom de `pg_dump`) y `fanlink-data.tgz` (profiles, sessions, proxies). El tar no incluye `data/backups`: las copias de un borrado de creadora no se mezclan con la copia diaria del host.

El dump incluye la tabla `of_chat_media_kept` (migración `0086_chat_anulados_miniatura.sql`): miniaturas de mensajes anulados, como mucho 2 MiB por imagen y 10 por mensaje, con un tope de 200 por creadora. Los mensajes anulados antes de aplicar esa migración no tienen miniatura guardada.

### 2d-bis. Copias al borrar una creadora

Al borrar una creadora desde Administrar → Creadoras (dueña o admin), primero se escribe una copia en el volumen de datos, en `data/backups/cuenta-<id>-<AAAAMMDD-HHMMSS>` (hora de Europe/Madrid), con permisos `700`/`600`. Ahí quedan `db.json` (filas de esa cuenta), `manifest.json`, un `pglite/` o `fanlink.dump` (`pg_dump -Fc`; la contraseña va en `PGPASSWORD`, no en la línea de comandos) y, si había ficheros, `archivos.tar.gz` (perfil, sesión, proxy y live-ready). Si esa copia falla, el borrado se aborta.

Esas carpetas se conservan 30 días o las 30 más recientes (lo que cubra más). No sustituyen la copia diaria del host. En el contenedor la ruta es `/app/data/backups`.


Restauración: hazla en un compose de prueba, nunca sobre el único original, y para la app antes de tocar el volumen:

```bash
# Postgres (el contenedor postgres tiene que estar arriba)
docker compose exec -T postgres pg_restore --clean --if-exists -U fanlink -d fanlink < /var/backups/fanlink/AAAAMMDD-HHMM/fanlink.dump

# Volumen data: sustituye PROJECT por el nombre del proyecto de compose (suele ser el de la carpeta).
docker compose stop app
docker run --rm -v PROJECT_fanlink-data:/data -v /var/backups/fanlink/AAAAMMDD-HHMM:/backup alpine   sh -c 'rm -rf /data/* /data/.[!.]* /data/..?* 2>/dev/null; tar xzf /backup/fanlink-data.tgz -C /data'
docker compose start app
```

Si el volumen aún no existe, un `docker compose up -d` previo lo crea vacío y entonces ya se puede descomprimir encima.

### 2d-bis-b. Limpiar la caché de un perfil (manual)

Un perfil crece con `Default/Cache`, `Default/Code Cache` y `Default/GPUCache` (cientos de MB). Para liberar espacio, **con la cuenta parada** (creadora en pausa o la app parada):

```bash
docker compose exec -u pwuser app node --experimental-strip-types deploy/limpiar-cache-perfil.ts <id-de-cuenta>
```

Borra solo esas tres carpetas; no toca cookies, `Local Storage`, IndexedDB, `Preferences` ni `Local State`. Si el perfil tiene un Chrome vivo o un `.fanlink-owner` fresco, no hace nada y sale con 2 (`en-uso`). No lo lanza nada solo (ni cron ni el arranque).

### 2d-ter. No borres el volumen de datos

`fanlink_fanlink-data` guarda los perfiles de Chrome, las sesiones cifradas y los proxies de todas las cuentas. Estos comandos lo **borran** y todas las creadoras vuelven a Conectar (y sus proxies hay que volver a darlos de alta):

- `docker compose down -v` (el `-v` borra los volúmenes del compose; `docker compose down` sin `-v` no los toca);
- `docker volume rm fanlink_fanlink-data`;
- `docker volume prune` (con la app parada el volumen cuenta como «sin usar»);
- `docker system prune --volumes`.

Tampoco cambies `FANLINK_SESSION_KEY`: descifra las sesiones y los proxies (`.bin`). Con otra clave el perfil sigue en disco pero la cuenta no abre (la sesión no descifra) y hay que Reconectar todas.

El nombre del volumen está fijado en el compose (`volumes.fanlink-data.name: fanlink_fanlink-data`). Antes de ese cambio era `<carpeta>_fanlink-data`; en `/opt/fanlink` daba el mismo `fanlink_fanlink-data` (comprobado con `docker compose config` en `fanlink/`, en otra carpeta y con `-p otro`). Antes del primer despliegue con este compose: `docker volume inspect fanlink_fanlink-data` tiene que existir; si no existe, para y avisa en vez de arrancar (se crearía uno vacío). `deploy/backup.sh` usa el volumen montado en `/app/data` y, si la app no corre, `fanlink_fanlink-data` (`FANLINK_DATA_VOLUME` lo cambia). `pgdata`, `caddy-data` y `caddy-config` siguen con el nombre del proyecto (`fanlink_…` desde `/opt/fanlink`).

### 2d-quater. Desplegar sin perder perfiles: antes y después (bot Servidor)

Hora en Europe/Madrid. No se abre nunca el perfil de una creadora para comprobar nada. Anota cada salida en el informe del despliegue.

**Antes**

```bash
cd /opt/fanlink
# 1. Copias previas: pg_dump y fanlink-data.tgz (mismo script que el cron).
FANLINK_COMPOSE_DIR=/opt/fanlink BACKUP_DIR=/var/backups/fanlink ./deploy/backup.sh
# 2. El volumen: anota Mountpoint y CreatedAt.
docker volume inspect fanlink_fanlink-data --format '{{.Name}} {{.Mountpoint}} {{.CreatedAt}}'
# 3. Lista (sin contenido) de perfiles, sesiones y proxies.
docker compose exec -u pwuser app sh -c 'ls -1 /app/data/profiles; ls -1 /app/data/sessions /app/data/proxies | grep -v "^$"'
# 4. Versión de Chrome que usa la app (línea binario= del arranque).
docker compose logs app | grep -E "identidad=nativa fichero=" | tail -1
```

Si `docker volume inspect fanlink_fanlink-data` falla, **para**: el compose crearía un volumen nuevo y vacío.

**Desplegar**

```bash
git pull
docker compose up -d --build --force-recreate app
```

**Después**

```bash
# 5. El mismo volumen: Mountpoint y CreatedAt iguales que en el paso 2.
docker volume inspect fanlink_fanlink-data --format '{{.Name}} {{.Mountpoint}} {{.CreatedAt}}'
# 6. Chrome de la imagen nueva (comparar con el paso 4).
docker compose logs --since 10m app | grep -E "identidad=nativa fichero=|chrome-version" | tail -3
# 7. Cerrojos del contenedor anterior limpiados (otro hostname tras --force-recreate).
docker compose logs --since 10m app | grep -E "cerrojo=(limpiado motivo=(otro-equipo|pid-muerto)|ajeno)"
# 8. El supervisor reabre cada perfil sin pedir login.
docker compose logs --since 10m app | grep -E "supervisor=encendido|supervisor perfil=.* estado=(abierto|sesion|parado)"
# 9. Renderer WebGL con un perfil temporal (nunca el de una creadora).
docker compose exec -u pwuser app node --experimental-strip-types deploy/check-webgl.ts
```

Debe salir `estado=abierto` por cada cuenta conectada y ningún `estado=sesion motivo=…` nuevo ni la pantalla de login. `cerrojo=ajeno propietario=fresco` justo tras recrear es normal si el contenedor viejo aún cerraba: el supervisor reintenta y a los 30 s debe abrir. Al terminar, deja escrito qué Chrome (`binario=` antes y después) y qué renderer (`[webgl] vendor=` y `renderer=`) salieron. En esta caja de pruebas (Chrome 156, Xvfb, sin GPU) salió `Google Inc. (Google)` / `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`; el servidor puede dar otro.

Test automatizado del perfil con Chrome real (lento, con Xvfb): `FANLINK_FP_HEADED=1 node --experimental-strip-types --test server/of-sessions/test/profile-e2e.test.ts server/of-sessions/test/profile-owner-guard.test.ts`.

## 3. Proxy por cuenta

En Proxys, o en Administrar → Creadoras (Más), la dueña puede guardar un proxy `http://`, `https://` o `socks5://` (cambio manual). El usuario y la contraseña se cifran con `FANLINK_SESSION_KEY` en `data/proxies/<cuenta>.bin`. Chromium de esa cuenta lo usa al conectar, comprobar y sincronizar. La contraseña no vuelve a la pantalla ni al log. Un mismo `server` (host y puerto) no se puede asignar a dos cuentas: «Ese proxy ya está asignado a otra cuenta.»

Al conectar una cuenta nueva, el paso «Proxy seguro de Fanlink» asigna solo el primer puerto libre del inventario. Lo puede hacer la dueña o un admin (por ejemplo al reconectar una cuenta sin proxy). El proxy personalizado sigue siendo solo de la dueña. La sesión de OnlyFans se crea antes de ese paso. Si la cuenta ya tiene `.bin`, se reutiliza. Si no queda ninguno: «No quedan IPs dedicadas libres en el servidor.» y no se abre Chrome. Borrar el proxy o la cuenta elimina `data/proxies/<cuenta>.bin` y el fichero de reserva, y ese puerto vuelve al pool.

Un mismo servidor se identifica por host:puerto normalizado, sin esquema y sin resolver DNS (un gateway con varias A no se desdobla): `http://` y `socks5://` en el mismo host y puerto son el mismo. `localhost`, `127.0.0.1` y `::1` se tratan como la misma máquina; el resto se compara por el nombre en minúsculas.

La reserva de un puerto es un fichero exclusivo `data/proxies/ports/<host_puerto>`, creado con `open(..., 'wx')` (un solo escritor, también entre procesos). El contenido es el id de la cuenta. Al liberar el proxy o al borrar la cuenta se elimina ese fichero. Un `.bin` que no se puede leer no cuenta como libre: si hay reserva de esa cuenta se trata como ocupado; si no, se lanza el error «Hay un fichero de proxy que no se puede leer.» El proxy personalizado también comprueba los `.bin`, no solo las reservas. Al arrancar se migran los `.bin` existentes a reservas. Si dos `.bin` apuntan al mismo host:puerto, solo uno obtiene reserva y se registra una línea `[fanlink:proxy] migracion bins_sin_reserva=<n> motivo=puerto-duplicado` (sin host ni contraseña). El barrido no borra una reserva si su cuenta está en el almacén (`knownAccountIds`) ni si el fichero es más reciente que un minuto (una asignación en curso no se libera). Solo se barre una reserva sin `.bin` de una cuenta que ya no está, y solo cuando ya no es reciente. La cola de escrituras vive en `globalThis` para que el build no la duplique entre `_ssr` y `_chunks`.

Con el supervisor encendido el proxy es obligatorio: sin `.bin` esa cuenta no arranca, el dashboard muestra «Falta el proxy de esta cuenta. No se ha abierto el navegador.» y las lecturas firmadas (también `readChatsDirect`, sin Chrome) no salen por la IP del servidor: devuelven «El proxy de la cuenta no responde. No se usa la IP del servidor.» El procedimiento de proxies (sin ids ni puertos en el repo) está en `docs/despliegue-notas.md`. Las credenciales no van en el repo ni en los logs.

### 3a. Inventario en el servidor

Los valores no van en el repo. En el `.env` del servidor:

- `FANLINK_PROXY_HOST` — host del proveedor, con o sin esquema (`http` por defecto). Si trae puerto, se ignora.
- `FANLINK_PROXY_PORTS` — lista o rango inclusivo (inicio-fin), o ambos, separados por comas o espacios.
- `DECODO_PROXY_USER` y `DECODO_PROXY_PASS` — comunes a todos los puertos.

Alternativa: `data/proxy-pool.bin`, cifrado con `FANLINK_SESSION_KEY`, con la lista JSON `{server, username, password}`. Si ese fichero existe y se puede leer, se usa y no las variables de lista. Si existe y no se puede leer, no hay reserva a las variables.

### 3b. Todo el tráfico de la cuenta por su proxy

No solo Chrome: api2 (lecturas y envíos), miniaturas/CDN, bóveda, avisos y el supervisor salen por el mismo proxy de la cuenta (`server/of-sessions/net/account-net.ts`, undici `ProxyAgent`/`Socks5ProxyAgent` por cuenta). Así OnlyFans ve una sola IP por sesión. El proxy se lee del mismo `data/proxies/<cuenta>.bin` que Chrome.

- Si la cuenta tiene proxy y el proxy falla (caído, 407, fichero ilegible o sin `FANLINK_SESSION_KEY`), **no** se usa la IP del servidor: la petición devuelve error «El proxy de la cuenta no responde. No se usa la IP del servidor.» y queda en el log `[fanlink:red] proxy=fallo cuenta=<id> tipo=<tipo> motivo=<código> salida=ninguna`. Un fichero ilegible tampoco abre Chrome sin proxy.
- Una línea por cuenta y tipo (se repite cada 10 min): `[fanlink:red] cuenta=<id> tipo=<api2-lectura|api2-envio|boveda|cdn|avisos|supervisor> salida=<proxy|directa>`. `salida=directa` solo aparece si la cuenta no tiene proxy guardado.
- El log de la red nunca lleva usuario, contraseña, host ni puerto del proxy. Los avisos de login y de país del proxy (`[fanlink:login] … proxy.puerto=…`, `[fanlink:red] … proxy.puerto=…`) llevan solo el puerto, nunca credenciales ni host.
- Lo único que sigue saliendo directo es la descarga de las reglas de firma (GitHub, sin cookies ni sesión).

### 3c. Comprobar el país del proxy

Locale (`es-ES`, y con él Accept-Language) y zona horaria (`Europe/Madrid`) tienen que cuadrar con el país de la IP de salida del proxy; si no, OnlyFans ve un navegador español saliendo por otro país. El servidor no consulta ninguna geolocalización: lo comprueba una persona, una vez por puerto del inventario y cada vez que cambie el proveedor o el inventario.

1. Para cada puerto del inventario, pedir la IP de salida por ese proxy desde un shell del servidor, sin escribir la contraseña en el historial (las credenciales ya están en el `.env` del servidor): `curl -s --proxy "http://$FANLINK_PROXY_HOST:PUERTO" --proxy-user "$DECODO_PROXY_USER:$DECODO_PROXY_PASS" https://ipinfo.io/country` (o el servicio de geolocalización que se prefiera). Debe devolver el país esperado (`ES` si se mantienen los valores por defecto).
2. Si un puerto sale de otro país: o se cambia ese proxy, o se ajustan `FANLINK_BROWSER_LOCALE` y `FANLINK_BROWSER_TIMEZONE` a ese país (valen para todas las cuentas del servidor; Accept-Language sigue al locale).
3. Con todos los puertos comprobados, declarar en el `.env` `FANLINK_PROXY_COUNTRY_CHECKED=ES` (código de 2 letras). Es una declaración del operador, no una comprobación automática.
4. Sin esa variable, el log de arranque y el de cada asignación llevan `[fanlink:red] AVISO proxy-pais=sin-comprobar contexto=arranque|asignado … locale=… tz=… accept-language=…` (el accept-language es el locale; sin credenciales, solo el puerto). Con ella: `proxy-pais=declarado pais=ES`.

## 4. WhatsApp

Sin estas variables, el aviso se queda en el log como `simulado` y el teléfono sale enmascarado. No pongas claves de ejemplo reales.

Twilio:

```bash
export FANLINK_WHATSAPP_PROVIDER=twilio
export FANLINK_TWILIO_ACCOUNT_SID=
export FANLINK_TWILIO_AUTH_TOKEN=
export FANLINK_TWILIO_WHATSAPP_FROM=
```

Cloud API de WhatsApp:

```bash
export FANLINK_WHATSAPP_PROVIDER=cloud
export FANLINK_WHATSAPP_TOKEN=
export FANLINK_WHATSAPP_PHONE_ID=
```

`FANLINK_ALERT_QUIET_MIN` es el mínimo entre avisos del mismo fan. `FANLINK_ALERT_MODE` vale `all` (defecto: todos los chatters con avisos), `assigned` (solo quien tiene la cuenta) o `users` (la lista `FANLINK_ALERT_USERS`, ids separados por comas). El teléfono de cada miembro se guarda en Administrar, pestaña Chatters.

## 5. Envío real de un chat

Si falta `FANLINK_ENABLE_SEND` (o no vale exactamente `true`) no se envía. El Dockerfile trae `false`; el `.env` del servidor debe tener `FANLINK_ENABLE_SEND=true`. En el Mac hace falta `export FANLINK_ENABLE_SEND=true` en `~/fanlink-start.sh`. También hace falta `FANLINK_SEND_ALLOW_ACCOUNTS`. No cambia `FANLINK_SESSION_KEY`. Los masivos de Funciones inteligentes también exigen esta puerta, y además `FANLINK_ENABLE_MASS_SEND=true` y la cuenta en `FANLINK_MASS_TEST_ACCOUNTS` (sección 8). Un `docker compose restart` no vuelve a leer el `.env`: hay que `docker compose up -d --force-recreate app`.

```bash
export FANLINK_ENABLE_SEND=true
export FANLINK_SEND_ALLOW_ACCOUNTS=<id-cuenta>,@handle
export FANLINK_SEND_PER_MINUTE=4
```

Solo esas cuentas (el id o el handle que tenga guardado la ficha o la comprobación) pueden salir de verdad. El servidor rechaza cualquier otra aunque la petición llegue igual. Hace falta el perfil de Chromium de Conectar. El envío abre `/my/chats/chat/{id}`, escribe en la caja y pulsa Send; el precio pasa por el modal nativo. No llama `api2` firmado. En el CRM la burbuja sale al instante, antes de esa espera. Si OnlyFans no devuelve el mensaje propio, el borrador queda en error: se puede reintentar a mano con el mismo id. Un envío ya marcado como enviado no se reintenta aunque hayan pasado 30 segundos. «Pendiente de confirmar» se muestra y no se reintenta; la dueña puede marcarlo como revisado, sin volver a mandarlo. Si el navegador ya se abrió y algo falla antes de confirmar, o el cliente no obtiene respuesta en 45 s, queda «Pendiente de confirmar» para no mandarlo dos veces: el POST puede haber salido. Un error o un descartado no frena los textos nuevos del hilo; una fila `sending` o un pending no caducado (sin «Pendiente de confirmar» ni programado) sí, también tras recargar. Si el POST del cliente no vuelve en 3 minutos, se libera el hilo y la burbuja sigue en «Pendiente de confirmar», sin reenvío. Un rechazo de OnlyFans (`sent:false` con motivo) después de los 45 s pasa a error y se muestra el motivo al chatter, sin texto técnico. Un rechazo de la API firmada (status ≥ 400) se anota en el log como `[fanlink:send] … rechazado status=… code=… mensaje=…` (sin cuerpo, cookies ni tokens). Un 5xx queda «Pendiente de confirmar» y no se reintenta. Un 429 también escribe esa línea de log. La clave anti-duplicado incluye al autor. Con los flags apagados el botón no se pulsa, Enter no encola y no se abre el navegador. No hace falta ninguna variable nueva y no cambia `FANLINK_SESSION_KEY`. Mientras el navegador tenga envíos en cola que aún no están confirmados en el servidor, cerrar la pestaña avisa: no se crea la fila al encolar. Cambiar de sección no tira esa cola. Un usuario vacío mientras la sesión carga tampoco. `reset()` solo corre si el cierre de sesión ha salido bien. Un envío que sigue vivo renueva su lease (`claimed_at` y el id del proceso, migración `0043_outbound_lease.sql`) y no se da por fallido aunque tarde más de 3 minutos. Si el proceso deja de latir, pasa a «Pendiente de confirmar» y no se reintenta. `0043` solo añade esas dos columnas, se puede volver a aplicar y no borra filas. El error de otro chatter no frena el hilo. La bóveda pide las carpetas de 50 en 50 (`vault/lists?view=main`) y los medios de 40 en 40 (`vault/media?limit=40&offset&sort=desc&list=all`, y `list_id` al abrir una carpeta). Es lectura, no el camino de Send, que no llama a `api2`. Si falla, se muestra el error y no se pulsa el compositor. Un medio comprado no se candado.

### PPV con medios: consentimiento de la creadora y etiquetas (`FANLINK_CONSENT_AUTO`, `FANLINK_CONSENT_ACCEPTED_ACCOUNTS`, `FANLINK_PPV_RELEASE_FORMS`)

Algunas creadoras tienen en OnlyFans `needConsent` (lo da `GET /api2/v2/users/me`, junto a `needConsentState`, `consentStatus` e `ivStatus`). En la web oficial, al enviar un mensaje con medios (no solo audio) con `needConsent`, sale un modal («Doy mi consentimiento para la distribución de este contenido en OnlyFans… Puedo retirar mi consentimiento…», CANCELAR / SÍ; texto en `message.consent_confirmation_text` y captura del dueño del 6 dic) y, al pulsar SÍ, el POST lleva `isConsentAccepted: true`. Sin ese campo OnlyFans responde 400 «Consent not accepted» (Gaby y Alexa fallaban siempre desde el CRM). Sale del bundle del cliente web (`getDataObject` y `makeSubmitMessage` de MakeFeedPost, módulo 574303 y `chats.js`, release `202612031640-e740476ef0`). **Sin probar contra OnlyFans**: ningún POST real se ha repetido aún con el campo.

Decisión de producto: el modal es «siempre sí», sin preguntar al chatter. Para cada envío con medios (1:1, PPV y masivo a fans en línea):

- **Automático.** La lectura de notificaciones ya pide `users/me`; de ahí se guardan en memoria solo `needConsent`, `needConsentState`, `consentStatus`, `ivStatus` e `isPerformer` (sin cookies ni tokens; una línea `[fanlink:consent]` en el log solo cuando cambian). Si la cuenta tiene `needConsent=true`, **cada** POST con medios lleva `isConsentAccepted: true` (no se asume que OnlyFans lo recuerde por cuenta, medio o sesión). Sin peticiones extra. Tras un reinicio, hasta que corra la primera lectura de notificaciones, la cuenta no se conoce.
- **Reintento.** Si OnlyFans rechaza con «Consent not accepted» un POST que no llevaba la marca, se reintenta **una vez** con `isConsentAccepted: true` dentro de la misma llamada (misma reserva; un 4xx significa que el mensaje no se creó, así que no hay duplicado) y la cuenta queda recordada como `needConsent` en memoria hasta reiniciar. En el masivo a fans en línea el resto de fans ya sale con la marca. Sin aviso ni botón para el chatter. No se guarda en BD.
- `FANLINK_CONSENT_AUTO=false`: apaga el automático y el reintento. **Si falta, está encendido.**
- `FANLINK_CONSENT_ACCEPTED_ACCOUNTS`: ids o `@handle` (como `FANLINK_SEND_ALLOW_ACCOUNTS`). **Vacía por defecto.** Fuerza `isConsentAccepted: true` en esas cuentas aunque `users/me` aún no se haya leído. Es la declaración de consentimiento de la creadora: el responsable confirma que la creadora la ha autorizado.
- Limitación: el cliente oficial no manda la marca si el mensaje lleva solo audio; el CRM no distingue el tipo de medio y la manda con cualquier medio.
- `FANLINK_PPV_RELEASE_FORMS=true`: antes de cada envío con medios (1:1, PPV y masivo a fans en línea), **una** lectura `GET /api2/v2/vault/media/release-forms?media_ids=id1,id2` (la misma que hace el cliente web al añadir medios de la bóveda a un mensaje; lotes de 50) y `rfTag`/`rfGuest`/`rfPartner` con los formularios devueltos (`user` → rfTag, `guest` → rfGuest, `link` y `document` → rfPartner). Un medio sin nadie etiquetado no manda nada. **Apagada por defecto, sin probar contra OnlyFans** (se desconoce la forma exacta de la respuesta): si la lectura falla o llega una forma que no se entiende, el mensaje no sale y el log `[fanlink:send] etiquetas no leídas` trae el estado o las claves (nunca valores). Conviene activarla con una cuenta y mirar ese log antes de dejarla.
- Los masivos de campaña (`mass-transport.ts`) no están en este cambio: `buildPpvPost` y `withPpvExtras` aceptan `releaseForms` y `consentAccepted` para que se pasen desde allí al rebasar.

## 5b. Marcar leído al abrir un hilo

Apagado si no se define. No usa `FANLINK_ENABLE_SEND` y no cambia `FANLINK_SESSION_KEY`.

```bash
export FANLINK_CHAT_MARK_READ=true
export FANLINK_SEND_ALLOW_ACCOUNTS=<id-cuenta>,@handle
```

Cualquier conversación que queda a la vista en el CRM (clic, flechas, la primera al abrir Mensajes, un aviso o el panel en línea) manda `POST /api2/v2/chats/{id}/mark-as-read` tras unos 800 ms seguidos con la pestaña visible, firmado con la regla actual, sin cuerpo y sin la ruta masiva. La primera conversación se elige una sola vez: un mensaje nuevo arriba no la cambia, y si la pastilla ya no la incluye sigue en la lista. La cuenta tiene que estar en `FANLINK_SEND_ALLOW_ACCOUNTS`. Con el flag apagado, o con otra cuenta, no sale ningún POST. La lista, el respaldo de Chromium y la vista en directo siguen sin poder marcar leído. Un 2xx pone `unread` a 0 y la negrita desaparece para todos los chatters. Un fallo deja el número como estaba. Un 401 o un 429 pausan la cuenta (respetando `Retry-After`). Un 401 deja la sesión rechazada solo si esa petición empezó en la generación actual: un 401 que ya iba en vuelo no tumba la sesión que acaba de reconectar. Si el chat se lee en OnlyFans, la siguiente lista firmada que traiga ese hilo lo deja con el número que traiga, también si es mayor que 0. Una lista que empezó antes de ese POST no repone el número viejo. Un hilo que la lista no trae conserva el suyo. El log es `creator=` y `ruta=mark-as-read status=` y no lleva ids de hilo ni tokens. Abrir otra vez un hilo que ya está en 0 no repite el POST. El gasto bajo el avatar no sale de `/chats` ni de `users/list`. Se lee de `subscriptions/subscribers?type=active` y, si un hilo visible sigue vacío, de como mucho 10 `GET /users/{id}` por pasada. Un `totalSumm` 0 se muestra `$0.00`. Sin ese campo, «Sin datos». Esas lecturas son GET, no marcan leído y no abren Chromium.

Un HTTP 200 de la lista firmada pone `connection` en `live` y no borra `sessionRejected`. Si `sessionRejected` es cierto o `connection` es `login_required`, la lista, las notificaciones y los fans en línea no piden esa cuenta y la pantalla dice «Sesión caducada, reconecta». Un 401 de fans en línea o de la bóveda no marca la sesión hasta confirmarlo con la lista de chats o con `users/me` de invitado, y esa confirmación no se repite durante 30 s. Reconectar borra ese margen. Solo el login que termina bien pone `sessionRejected` en false y la conexión en Aceptada. `users/me` con HTTP 200 e `isAuth` distinto de true, o sin id o sin username, es sesión caducada. `FANLINK_ENABLE_SEND`, `FANLINK_CHAT_MARK_READ`, `FANLINK_NOTIF_MARK_READ` y `FANLINK_ENABLE_ONLINE_BROADCAST` siguen sin definirse en este despliegue.

## 5c. Refresco del hilo abierto

Encendido si no se define. Solo lectura: no usa `FANLINK_ENABLE_SEND` y no cambia `FANLINK_SESSION_KEY`. Hacen falta las migraciones `0089_hueco_hilo_abierto.sql` (tabla `of_chat_open_gap`) y `0092_hueco_hilo_abierto_enlace.sql` (columnas `linked_top` y `upper_cursor`, con `if not exists`); `scripts/migrate.mjs` las aplica solas, en ese orden. La 0089 no se toca una vez aplicada: lo nuevo va en la 0092.

```bash
# apagar el refresco (0, off, false o no); sin la variable queda encendido
export FANLINK_OPEN_THREAD_REFRESH=0
# páginas de mensajes que espera la persona al abrir (por defecto 1, tope 5). Los refrescos de fondo siguen a 5.
export FANLINK_OPEN_THREAD_UI_PAGES=1
# keep-alive del cliente de lecturas api2 por el proxy, en ms (por defecto 15000; 0 deja el de undici, 4 s)
export FANLINK_PROXY_KEEPALIVE_MS=15000
```

Al abrir un hilo, y cada 45 s mientras sigue abierto y visible, se pide `GET /api2/v2/chats/{fan}/messages` (página más reciente) y se guarda. Como mucho una petición cada 15 s por hilo entre todas las pestañas, pasando por la cola y el ritmo de la cuenta; la apertura va con prioridad de persona y los refrescos de 45 s de fondo. Respeta la pausa de la cuenta (`accountPause`) y un 429 deja la espera. Si hay más de 50 mensajes sin enlazar con lo guardado, o una página falla, se guarda lo recogido y el cursor del hueco, y los refrescos siguientes (cada 16 s mientras haya hueco) siguen hacia atrás hasta enlazar. El enlace del hueco es el `linked_top` (el mensaje más nuevo de la historia ya continua), no un mensaje suelto reciente. Con el hueco abierto se pide primero la página reciente y después el hueco. No se avisa de mensajes viejos ni de las páginas del hueco (`alerts: false`); en la página reciente solo si el `sent_at` tiene menos de 15 minutos. Log: `[fanlink:chat] hilo abierto creator=... estado=... nuevos=N hueco=si|no prioridad=ui|background`, sin ids de hilo ni textos. Rollback: poner la variable a `0` y reiniciar; la tabla puede quedarse. `FANLINK_OPEN_THREAD_UI_PAGES` (por defecto `1`, tope `5`) limita las páginas de mensajes que espera la persona al abrir; los refrescos de fondo siguen pidiendo hasta 5. `FANLINK_PROXY_KEEPALIVE_MS` (por defecto `15000`, entre 1000 y 60000; `0` deja el de undici, 4 s) es el keep-alive del cliente de **lecturas** api2 por el proxy (aparte del de envíos, bóveda y CDN). Una lectura GET que falla por conexión cortada (`ECONNRESET`, `EPIPE`, `UND_ERR_SOCKET`, `UND_ERR_CLOSED`) se repite una vez; los envíos no se reintentan. Sin probar contra OnlyFans.

## 6. Bandeja

Mensajes es la bandeja del CRM. No se monta la página de OnlyFans dentro del chat. Con el directo apagado, o en este proceso de despliegue (el socket solo existe con `npm run dev`), esa bandeja sigue siendo la pantalla. No se borra hasta que el directo funcione aquí.

Teclear, pulsar Enter y subir un archivo exigen además `FANLINK_ENABLE_SEND=true`. Si está apagado, la pestaña es solo lectura. Hay dos secciones: el chat (`/my/chats` y la API de chats y mensajes), para la dueña o un miembro con permiso de mensajes, y las notificaciones (`/my/notifications` y `users/notifications`), solo para la dueña. `/my/statements`, `/my/statistics`, banca, pagos y ajustes quedan bloqueados, también si la página intenta cambiar la ruta por dentro. No se recorre el resto de OnlyFans. No se abren popups ni descargas. `FANLINK_LIVE_VIEW_CHROME_PATH` elige el binario, `FANLINK_LIVE_VIEW_DEBUG=true` enciende el diagnóstico y `FANLINK_LIVE_VIEW_HEADLESS=true` abre la vista sin ventana. `FANLINK_LIVE_FPS` va de 1 a 30 y por defecto es 16. Al cerrar la sala se quitan esas guardias, para que la misma pestaña no las acumule si se vuelve a abrir. Una sala vacía se cierra a los 60 segundos (`FANLINK_LIVE_GRACE_MS`) y suelta el perfil. Una sala que no llegó a abrir no se queda en memoria. La sincronización y el envío del resto de la cuenta siguen usando el mismo perfil, el único Chromium de esa cuenta. Con `VITE_AUTH_ENABLED=false` en localhost funciona sin login. Con el acceso encendido hace falta una sesión con permiso de mensajes. El log es `[fanlink:live]` y no guarda lo que se escribe.

## 7. Tiempo real del chat

`GET /api/chat-live` es un stream SSE. El proxy no puede acumular la respuesta: nginx necesita `proxy_buffering off;` y la app ya manda `X-Accel-Buffering: no`. El timeout de lectura tiene que aguantar la conexión abierta (minutos, no el timeout corto de una API). Sin eso el navegador se entera del mensaje tarde o la conexión se corta.

Al guardar la sesión, si la cuenta no se ha leído o la última lectura es más vieja que el intervalo, parte una primera sincronización. Respeta la pausa de la cuenta y el hueco entre peticiones. El log es `[fanlink:sync]`. Con la bandeja abierta, los hilos abiertos piden la primera página de mensajes cada 2 s. De un hilo que nadie tiene abierto no se pide `/messages`: de la lista se guarda solo el último mensaje. `FANLINK_CHAT_MESSAGE_PAGES` (1, 2 o 3; por defecto 1) limita las páginas de `/messages` si el llamador no pasa las suyas; la bandeja pide una. La primera página de `/api2/v2/chats` va cada 15 s y la lista completa cada 2 min, hasta `FANLINK_CHAT_LIST_CAP` (por defecto 60). La bandeja, el bucle de lista y la sincronización manual son un solo lector por cuenta, con al menos 300 ms entre peticiones. Un 401 pasa la cuenta a Expirada, o a Pendiente de login si la ventana de acceso ya está abierta, y no abre Chromium. Un 400 deja en la fila «OnlyFans rechazó la firma» y espera el backoff; la primera lectura correcta borra ese texto. Un 429 también. Si GitHub no entrega las reglas, se usa la última válida y no se reintenta antes de 5 min. Las `Set-Cookie` de esta lectura se parsean y no se escriben aquí. Al soltar el perfil se reescribe el JSON cifrado con las cookies del navegador. No hace falta otra clave y no se define `FANLINK_SESSION_KEY` aquí. Los tests de esta lectura usan `fetch` simulado y no llaman a onlyfans.com.

`npm run db:migrate` aplica también `0019_chat_author.sql` (autor del mensaje y borradores salientes), `0020_chat_card.sql` (ficha del fan), `0025_outbound_send.sql` (enviado o error del borrador), `0026_chat_history.sql` (cursor del histórico, me gusta, cita y aviso), `0027_mass_messages.sql` (borrador de masivos), `0033_outbound_match_unique.sql` (un borrador por mensaje y el índice único), `0034_notifications.sql` (avisos de cada cuenta y la marca de leído por persona), `0035_notification_first_seen.sql` (la columna `first_seen_at` si la tabla ya existía sin ella) y `0036_notification_key_text.sql` (quita el hash del texto de las claves antiguas sin id, conserva el `first_seen_at` más antiguo y copia las marcas de leído; no toca una clave nueva larga) y `0047_notification_counts.sql` (contadores de no leídas y `of_unread`), `0046_notification_fan_card.sql` (avatar, @usuario, listas, renovación y lastSeen; no se reescribe) y `0048_notification_post.sql` (texto y enlace de la publicación, `add column if not exists`). Sin ese comando la 0033 no entra y un despliegue con duplicados antiguos no arranca. `0034`, `0035` y `0036` se pueden volver a aplicar. Si `first_seen_at` se rellena en una fila vieja, usa `coalesce(first_seen_at, occurred_at, synced_at, now())`: la fecha del aviso va antes que `synced_at`, que es la última vez que se vio y no la primera. Hace falta Node `>=22.3`.

El espejo del hilo incluye el reproductor. Foto, vídeo y audio salen de `GET /api/chat-media`. La miniatura de la bóveda sale de `GET /api/vault-media`. Las dos exigen sesión: sin cookie responden 401, y un rol sin permiso 403. El cuerpo es el archivo, no una redirección al CDN. El log es `[fanlink:media]` con la cuenta y el id; no se escribe la URL firmada.

`npm run db:migrate` aplica también `0037_vault_mirror.sql` (piezas, listas y el puente si ya existía la bóveda antigua), `0038_vault_fan_filter.sql` (envíos a un fan y los filtros guardados de cada chatter), `0039_outbound_media.sql` (medios de un borrador) `0050_vault_list_counts.sql` (conteos de fotos, vídeos, GIF y audios de cada lista, y `list_ids` en el medio) `0051_vault_list_media.sql` (`has_media` de la lista y `thumb_url` del medio) , `0052_vault_clip.sql` (el clip de `videoSources`, si viene) , `0053_vault_list_covers.sql` (las portadas de cada lista, sin URL) y `0054_vault_list_members.sql` (qué medio pertenece a cada carpeta). Se pueden volver a aplicar. No borran filas. Hay que migrar antes de servir: sin la 0050 el panel no guarda esos conteos. La búsqueda y los filtros de la bóveda (`POST /api/vault-query`) corren en el servidor y no disparan otra primera página aparte del paseo: se enganchan a la misma lectura. Un chatter no puede pedir el filtro de otro. `POST /api/vault-send` rechaza `NO VENDER` en el chat y en el masivo antes de abrir el navegador. El envío real de medios sigue sin existir: si el borrador lleva una pieza, no se abre OnlyFans. La lectura firma `vault/lists?view=main&limit=50` y `vault/media?limit=40&offset&sort=desc&list=all`. Una carpeta o subcarpeta firma `vault/lists/{id}/media?limit=40&offset&list={id}&field=recent&sort=desc`, por la cola de la cuenta (`withAccountApi`, 300 ms). La licencia Widevine de un adjunto de chat que OnlyFans sirva por `/drm/post` o `/drm/message` puede volver 4xx: el detalle está en LEEME, «Licencia Widevine y carpetas». No abre la página de la bóveda ni un segundo Chromium. Las tarjetas del panel son cuadradas. Las miniaturas las sirve `GET /api/vault-media` desde una caché en memoria (160 entradas, 10 minutos). La URL firmada se pide primero sin cookie; un 403 se reintenta con la sesión (`[fanlink:vault] miniatura status=403 intento=sin-cookie` y, si entra, `reintento=sesion`). Si sigue en 403 o 410, o la URL caducó, se vuelve a pedir esa página de `vault/media` una sola vez. Si sigue rechazado, también en un GET suelto, los bytes salen una vez del lease del perfil (`borrowProfile`) y se suelta. Ese «un solo Chromium» lo pone el dueño del perfil: sin él, login y `borrowProfile` podían abrir dos sobre la misma carpeta. La caché son 160 entradas o 24 MB. La migración `0044_vault_thumb_page.sql` guarda esa página; se puede volver a aplicar y no borra filas. Sin miniatura el cuadro dice «Sin miniatura». El log lleva el status y el intento, no la URL. No pulsa el compositor.

`0022_message_media.sql` y `0026_chat_history.sql` guardan los metadatos del mensaje. La reproducción pasa por el proxy autenticado, no por una URL suelta.

## 8. Masivos

`FANLINK_ENABLE_MASS_SEND` no se define, o no vale exactamente `true`. Para que la compuerta del masivo se abra hacen falta `FANLINK_ENABLE_SEND=true`, `FANLINK_ENABLE_MASS_SEND=true` y la cuenta (UUID entero de `of_session_account.id`, no el `creator_id` del CRM) en `FANLINK_MASS_TEST_ACCOUNTS`, que es la lista propia de masivos (no `FANLINK_SEND_ALLOW_ACCOUNTS`) y va vacía por defecto. En este despliegue no se abren. Variables de la prueba: `FANLINK_MASS_TEST_MAX_FANS` (3 por defecto; fans en total por cuenta sumando todos los masivos; `0`/`off` quita solo ese número, no los bloqueos de «Todos los fans», PPV, medios, varios mensajes, desenvío, «Parar si responde» y etiquetas) y `FANLINK_MASS_DRY_RUN` (solo la cadena exacta `false` deja enviar; `FALSE` o ` false ` no lo abren; cualquier otro valor: solo «Probar sin enviar», 0 envíos). Migraciones, en este orden: `0082_masivos_asistente.sql`, `0083_masivos_informe.sql`, `0084_masivos_reserva.sql` (reserva por fan `enviando`/`comprobar`, candado del borrador y confirmación en dos pasos), `0085_masivos_anular.sql` (solo añade `unsent_*` y `unsend_error` de `of_mass_recipient`, para «Anular envío») y `0087_masivos_anular_reserva.sql` (solo añade `unsend_tried_at` y `unsend_claimed_at`; van aparte porque `migrate.mjs` aplica por nombre y una base que ya tenía la 0085 no la repite; `ADD COLUMN IF NOT EXISTS`, se puede volver a aplicar); `npm run db:migrate` antes de servir. Sin la 0087, «Anular envío» no llama a OnlyFans.

«Anular envío» (informe del masivo, `DELETE /api2/v2/messages/{id}` fan a fan) pasa por los mismos interruptores que el envío real del masivo (`massUnsendGate` en `server/of-sessions/campaigns/mass-unsend.ts`): `FANLINK_ENABLE_SEND=true`, `FANLINK_ENABLE_MASS_SEND=true`, la cuenta en `FANLINK_MASS_TEST_ACCOUNTS` y `FANLINK_MASS_DRY_RUN=false` (exactamente). `FANLINK_ENABLE_SEND` solo ya no basta. Con cualquiera cerrado no sale ningún DELETE y la pantalla dice que no se pudo anular. Si el masivo aún tiene fans pendientes, el clic para la cola del CRM (igual que «Cancelar») también con la compuerta cerrada: parar lo que el CRM aún no ha enviado es seguro y no toca OnlyFans. Sin probar contra OnlyFans.

El transporte va firmado desde Node con el cupo de `FANLINK_SEND_PER_MINUTE` y 1,5 s entre peticiones de la cuenta; no reutiliza el envío 1:1. Lanzar es solo de la dueña o un admin. Log: una línea `[fanlink:masivo] lanzamiento …` por lanzamiento, sin textos. Plan de la primera prueba: `docs/masivos.md`.

### Revertir 0082-0087

Si hay que quitar este despliegue de masivos, lo seguro es restaurar el `pg_dump` hecho justo antes de migrar (apartado 2d), con la app parada. Si solo se revierten estas cinco, también con la app parada y **sin tocar** `0027_mass_messages.sql` (el borrador de campañas anterior), en este orden:

0. **0087 y 0085.** Quitar de `of_mass_recipient` las columnas `unsend_tried_at` y `unsend_claimed_at` (0087) y `unsent_at`, `unsent_by_id`, `unsent_by_name` y `unsend_error` (0085). Es solo quitar columnas; los mensajes ya anulados en OnlyFans no se recuperan.
1. **0084.** Quitar el índice `of_mass_recipient_test_cap_idx` y las columnas `claimed_at` y `message_id` de `of_mass_recipient`, y `launch_lock`, `launch_lock_at`, `launch_confirm_hash`, `launch_confirm_user` y `launch_confirm_until` de `of_campaign_draft`. El `CHECK` de `state` no puede volver al de 0082 (`pendiente`, `enviado`, `fallido`, `omitido`) mientras queden filas en `enviando` o `comprobar`: hay que decidir qué hacer con ellas (o restaurar el dump) antes de apretar el constraint.
2. **0083.** Quitar `canceled_at`, `canceled_by_id` y `canceled_by_name` de `of_campaign_draft`. El `CHECK` de `run_state` no puede volver a (`listo`, `pausado`) mientras queden filas en `cancelado`.
3. **0082.** Borrar las tablas `of_auto_send`, `of_auto_message` y `of_mass_recipient` (en ese orden: `of_mass_recipient` apunta al borrador). Quitar de `of_campaign_draft` el constraint `of_campaign_draft_run_state_chk` y las columnas `wizard_json`, `priority`, `run_state`, `created_by_id` y `created_by_name`.


`FANLINK_ENABLE_ONLINE_BROADCAST` es otra compuerta, solo del botón «Escribir a todos los fans en línea». No abre los masivos de Campañas. También exige `FANLINK_ENABLE_SEND=true` y la cuenta en `FANLINK_SEND_ALLOW_ACCOUNTS`. No se define en este despliegue. El ritmo de esos POST es `FANLINK_SEND_PER_MINUTE`: por defecto 4 por minuto y como máximo 30. En la cuenta de prueba se puede subir con esa variable. Este despliegue aplica `0049_online_broadcast_dedupe.sql` (`npm run db:migrate`) antes de servir. Añade `dedupe_key` y `sending_at`, que la lista del hilo ya lee. El #17 ya usa `0047` y `0048`, así que esta no comparte número. La carrera de dos conexiones que no duplican el envío solo está probada en Postgres: el candado va en su propia sentencia, entre `begin` y `commit`, en la misma conexión. El botón sigue apagado hasta que se encienda su compuerta. La migración del borrador de campañas es `0027_mass_messages.sql`. Aunque las dos estén en `true`, una pieza marcada `NO VENDER` o `SIN EDITAR` (o colgada de una carpeta que lo esté, o de una cadena rota) no se envía.

Aunque esa compuerta se abriera, lanzar no es un flag. La dueña o un admin pide un código. La base guarda solo su hash, quién lo pidió y una caducidad de 2 minutos (`now()` de la base más el intervalo). La misma persona lo presenta en una segunda petición, que lo consume en la misma sentencia y solo si coincide y no ha caducado. Otro usuario, un chatter o un código viejo no lo consumen.

### Mejorar con IA (`XAI_API_KEY`)

El botón «Mejorar con IA» de Mensajes inteligentes llama a xAI desde el servidor: `POST https://api.x.ai/v1/responses` (Responses API; el endpoint `/v1/chat/completions` está marcado como obsoleto en docs.x.ai y no se usa).

1. Crea una clave en console.x.ai (la cuenta necesita crédito) y ponla solo en el `.env` del servidor (`chmod 600`): `XAI_API_KEY=...`. El nombre está en `deploy/env.example`; el valor nunca va en el repo, en la imagen ni en el compose. `docker-compose.yml` ya carga `.env` con `env_file`.
2. Opcional: `FANLINK_XAI_MODEL` (vacío: `grok-4.3`, con razonamiento apagado). Con `grok-4.5`, `4.6` o `4.7` se pide razonamiento `low`.
3. Recrea solo `app`: `docker compose up -d --force-recreate app`.
4. Sin `XAI_API_KEY` el botón no se enseña. Si xAI rechaza la clave (401) o no da permiso (403: puede ser un permiso, un modelo no habilitado o una cuenta sin crédito, no solo una clave mala), el chatter ve un aviso en castellano llano («La IA no está bien configurada…» o «La IA no está disponible con esta cuenta ahora mismo…») y que avise a quien administra el servidor. El motivo exacto se mira en `console.x.ai`; el log lleva solo el código HTTP.
5. **Coste y límite de gasto.** `grok-4.3` cuesta 1,25 $ por millón de tokens de entrada y 2,50 $ por millón de salida (0,20 $ por millón de entrada en caché). Medido en 3 llamadas reales (≈700–850 tokens de entrada, 45–90 de salida, sin razonamiento): 0,00095–0,00114 $ por clic, **unos 0,001 $** (≈1.000 clics por dólar). Con otro modelo el precio cambia. Si el borrador lleva `{name}` y la primera respuesta no lo conserva, se reintenta una vez: **en el peor caso ese clic dobla el coste** (dos llamadas). Si tras el reintento sigue sin `{name}`, el chatter ve «No he podido dejar el nombre del fan en las ideas» (código `sin-nombre`). El panel corta a los ~58 s (dos intentos de 25 s, con un margen) y dice «La IA está tardando demasiado. Inténtalo otra vez.» Pon un **límite de gasto mensual** en console.x.ai (Billing) para que una clave filtrada o un bucle no se coma el saldo; el tope de 10 usos por usuario y minuto de la app es por proceso y no sustituye al de xAI.

Límite de 10 usos por usuario y minuto, en memoria y por proceso (un reinicio lo pone a cero). La petición se manda con `store: false`: xAI no guarda la conversación. El log `[fanlink:ia]` lleva el resultado, el modelo, el tiempo y los tokens (si hay reintento, la suma de los dos intentos); nunca la clave, el borrador ni las ideas. Mejorar un texto no envía nada a OnlyFans: `FANLINK_ENABLE_SEND` y `FANLINK_ENABLE_MASS_SEND` siguen como estén. Probado contra la API real de Grok solo con 3 llamadas a `grok-4.3` (la petición se acepta y devuelve 3 ideas válidas); el resto de categorías, el límite contra xAI y la pantalla completa del CRM con clave siguen sin probar. Sin probar contra OnlyFans.


### Traductor del chat (`GOOGLE_TRANSLATE_API_KEY`)

El chat traduce en el servidor con Google Cloud Translation Basic v2 (NMT): `POST /api/translate` (hace falta sesión; dueño o miembro con permiso «mensajes»).

1. Crea una clave en Google Cloud (API «Cloud Translation», Basic v2) y ponla solo en el `.env` del servidor (`chmod 600`): `GOOGLE_TRANSLATE_API_KEY=...`. El nombre está en `deploy/env.example`; el valor nunca va en el repo, en la imagen ni en el compose. Conviene restringir la clave a esa API.
2. `npm run db:migrate` aplica `0088_translation_cache.sql` (caché por hash del texto y idioma destino: la misma traducción no se paga dos veces; el texto original no se guarda). Esta migración no choca con la `0086` de los mensajes anulados ni con las `0085` y `0087` de anular masivos.
3. Recrea solo `app`: `docker compose up -d --force-recreate app`.
4. Con clave, el chat traduce siempre por el servidor. Sin clave se usa el traductor de Chrome si lo hay; si no, el chatter ve «La traducción no está disponible ahora mismo. Avisa a tu responsable.».
5. **Límite de ritmo.** `FANLINK_TRANSLATE_PER_MINUTE` (vacío: 60; máximo 300) es el tope de peticiones POST de traducción o detección por usuario y minuto, en memoria y por proceso (un reinicio lo pone a cero). El `GET /api/translate` (solo dice si hay clave) no cuenta. Si se llega al tope, o si Google responde 429, el chatter ve «El traductor está ocupado. Prueba de nuevo en un momento.» (HTTP 429). El log `[fanlink:translate]` lleva el recuento o el código HTTP; nunca la clave, el texto ni la traducción.

Sin probar contra Google ni OnlyFans.

## 9. Notificaciones

El proceso lee las notificaciones de cada cuenta activa con sesión guardada por api2 firmada, sin abrir Chromium. La primera página sale cada 45 segundos, con un lector por cuenta y 1,5 s entre peticiones. Ese hueco es el de la cuenta, no 300 ms. La bóveda del chat pide la primera página al abrirla y las siguientes al hacer scroll, cada una tras 3 s más un jitter de hasta 1,5 s. El fondo, que arranca en `POST /api/vault-query`, sigue una sola lista y una sola creadora, y se detiene si OnlyFans responde 429. La vista «Todas» ya no está: cada pantalla es de una creadora. `FANLINK_SYNC_ENABLED=false` apaga también ese bucle. No hace falta otra variable. Un 401 en la lista deja la cuenta en Expirada con la generación que tenía al empezar la lectura, y la campana dice «Sesión caducada, reconecta». El log de una cuenta que no se pide dice `se omite (sesión rechazada)`. `GET /users/me` solo se usa para `newTagsCount`. `npm run db:migrate` aplica `0047_notification_counts.sql`, `0046_notification_fan_card.sql` (avatar, @usuario, listas, renovación y lastSeen; no se reescribe) y `0048_notification_post.sql` (texto y enlace de la publicación, `add column if not exists`). Marcar leída en OnlyFans exige `FANLINK_NOTIF_MARK_READ=true`; si no, no hay POST. Ya no hace falta `FANLINK_SEND_ALLOW_ACCOUNTS` para esa marca. Esa marca, cuando sale, vale para todos los que miran la cuenta. Lo que tiene fecha y supera 90 días se borra en la siguiente pasada. Un aviso sin fecha cuenta esos 90 días desde `first_seen_at`. En una fila nueva es el momento del primer guardado y no se mueve si el aviso vuelve. En una fila que ya estaba, `0035_notification_first_seen.sql` la rellena con `coalesce(first_seen_at, occurred_at, synced_at, now())`. La ficha del chat pide solo los hilos visibles, no todos los fans. `listChatFanCards`: un chatter ve gasto, compras, propinas, suscripción, renovación y estado de cualquier cuenta de la bandeja. No recibe ingresos totales, beneficios, pagos ni el dashboard agregado. Si falta un dato, la ficha dice Sin datos.

### CSS 404 tras el build (`/assets/styles-<hash>.css`)

Causa: Vite construye el CSS en el entorno client (se sirve) y otra vez en el ssr (no se sirve), con hash distinto (en 97b8fa6: SSR `styles-D0UbBVdl.css`, cliente `styles-B40cyiRo.css`), y el HTML del SSR enlazaba el nombre de la copia SSR. `npm run build` ejecuta ahora `scripts/css-assets.mjs`, que reescribe en la salida del servidor cada enlace a un CSS inexistente por el del cliente y hace fallar el build si no hay equivalente (`[css-assets] …`). Sin probar en el servidor real: se comprobó con `NITRO_PRESET=node-server npm run build` en la caja (`.output`).

### Menores del despliegue

- `listCreatorSessions` ya no se pide cada 2 s: 2 s solo con un login en marcha o pendiente, 15 s en calma, y nada con la pestaña oculta (al volver se pide al momento).
- El Dockerfile fija `NODE_ENV=production` después del build (`npm ci` y vite necesitan las devDependencies). Solo afecta a `client.server.ts`, que ignora `GROK_CONNECTOR_ACCESS_TOKEN` en producción.
- Caddy comprime con `encode zstd gzip`. Sin probar en el servidor (hace falta recargar Caddy: `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`, o recrear).

### Ingresos por la API firmada (`FANLINK_EARNINGS_SIGNED`, `FANLINK_EARNINGS_DAYS`)

- La lectura pasiva de `/my/statements/earnings` no ve el gráfico de ingresos: OnlyFans no lo pide en esa página. Con solo `payouts/transactions` la cuenta queda «ok» pero sin serie diaria ni por tipo. Por eso, tras cada lectura sin filas de gráfico, se hace **un** `GET /api2/v2/earnings/chart?startDate=…&endDate=…` firmado, por la cola de la cuenta (prioridad de fondo, margen entre peticiones), sin reintentos ni paralelo.
- `FANLINK_EARNINGS_SIGNED=false` lo apaga (no hace falta redesplegar código; basta la variable y recrear la app). `FANLINK_EARNINGS_DAYS` (por defecto 30, máximo 90) es la ventana en días naturales de Madrid.
- Qué escribe: solo con un 200 y un gráfico reconocible, y solo en esa ventana (idempotente). Un gráfico vacío reconocido guarda un total de 0 por día de la ventana (el único «0 $» real); con 401/403/429/5xx, tiempo agotado o forma desconocida no se toca nada. La lectura pasiva ya no borra `of_earning` cuando no trae filas de gráfico, y cuando sí trae solo reemplaza los días que trae.
- Log: `[fanlink:ingresos-firmados] creator=… ruta=… status=… resultado=… filas=… fecha=<formato> claves=… escrito=…`. `fecha=` es solo el formato de la fecha del primer punto (`NNNN-NN-NN`…), nunca fechas ni importes. Un 401/403 deja además una línea `AVISO`; un 429 pausa la cuenta. `[fanlink:lectura] … resultado=` sale después de confirmar fans e ingresos y refleja el estado final guardado.
- **Sin probar contra OnlyFans:** los nombres `startDate`/`endDate`, el formato de fecha de los puntos y la forma de la respuesta. Si OnlyFans espera otra cosa, el resultado queda en `changed`/`pending` y no se escribe nada. Tras desplegar, comprobar en el log del primer corte `status=` y `fecha=` de una cuenta que factura.

### Diagnóstico de las listas de OnlyFans (`FANLINK_LISTS_DEBUG`)

Con `FANLINK_LISTS_DEBUG=true` en el `.env` de la app, cada lectura de listas deja en el log una línea `[fanlink:listas-of:debug]` por página y una del índice `/lists`. Solo lleva la forma de la respuesta: ruta sin query, status, tipo de la raíz, nombres de clave, longitud de cada array, `hasMore`, cuántos elementos hay, cuántos dan fila y cuántos se descartan y por qué (`no-objeto`, `isAuth`, `isPerformer`, `sin-identidad`), y los nombres de clave del primer elemento. Nunca un valor: ni nombres, ni ids, ni usernames, ni importes. Se apaga quitando la variable y recreando solo `app`. Activarla: añadir `FANLINK_LISTS_DEBUG=true` al `.env` y `docker compose up -d --force-recreate app` (hace falta recrear, `restart` no relee el `.env`); luego pulsar «Actualizar» en Listas de la creadora de Jose (o esperar al ciclo) y leer `docker compose logs --since 10m app | grep "fanlink:listas-of"`. Líneas a mirar: `indice … tipos=… id_rebill_on=si|no` (si dice `no`, OnlyFans no dio el id de Renew On/Off en `/lists`: esas listas ya no se piden con el tipo como id, quedan «Sin datos»), `lista=… pagina=… elementos=N filas=M veredicto=… performers=… envueltas=… elemento=<claves>` (N>0 y M=0: forma no reconocida) y, con o sin la variable, `forma-no-reconocida` y `sin-id-en-indice` (una lista con elementos o con total declarado en `/lists` y 0 filas queda incompleta, «Sin datos», nunca 0). Para miniaturas: `grep "fanlink:vault\] miniatura"` (`status=403 intento=sin-cookie|sesion`, `politica-ip=`). Las líneas `[fanlink:live] control` llevan una marca de 8 caracteres de quien controla, no su identificador, y el texto libre del log de la vista en directo sale sin URLs ni valores `token=`, `ticket=`, `sess=`.

### Respuesta rápida de /_serverFn (chat, bóveda, avisos, gasto)

La UI pinta primero lo ya sincronizado y refresca detrás. Al abrir un hilo, la persona espera como mucho `FANLINK_OPEN_THREAD_UI_PAGES` páginas (por defecto 1); el resto va en refrescos de fondo (hasta 5). `readChatVault` devuelve la página guardada (`cached: true`) y no espera a las miniaturas (van en segundo plano). `readVisibleFanSpend` reutiliza `spent_cents` de `of_chat_thread`, la ficha y una caché corta (10 min con total, 1 h si no hay total): si no falta nadie, responde sin entrar en la cola de la cuenta. Los GET `/users/{id}` que faltan van de uno en uno, cada uno tras el hueco de 1,5 s (`awaitAccountGap`). Después del primero, el lote cede si hay una apertura (`ui`) o la bóveda esperando; un 429/401 corta antes del siguiente. Un GET que se corta o no responde en 20 s no guarda «sin dato» ni pausa la cuenta: el panel reintenta a los 15 s. La misma lectura en vuelo se comparte (ficha y lista). `ensureNoticeTab` no bloquea si ya hay avisos guardados. `listCreatorChats` lee las tablas auxiliares en paralelo; en el cliente las peticiones de lista se juntan, no repintan si el JSON es el mismo y no corren con la pestaña oculta. `loadOlderMessages` no vuelve a pedir un hilo ya marcado como completo. Log de cada serverFn: `[fanlink:serverfn] fn=readVisibleFanSpend cuenta=<marca de 8 hex> ms=42` (sin ids ni cuerpos; `FANLINK_NET_TIMING` no lo apaga). Los tramos van en `[fanlink:fases]`. Sin probar contra OnlyFans.

| Dato | Tipo | TTL / ritmo | Dónde se guarda |
| --- | --- | --- | --- |
| Bóveda y sus listas o colecciones | persistente | se pinta de lo guardado; refresco de fondo o de reposo | Postgres (bóveda) y caché de página en memoria (10 min) |
| Listas de fans (Fans, Seguidos, Expired) | persistente | se pinta de Postgres; sync de fondo y de reposo | `of_list_member`, `of_fan_read` |
| Gasto histórico y ficha del fan | persistente | dato de `of_chat_thread`; caché de `/users/{id}` 10 min; refresco incremental en reposo, sin recorrer todas las páginas de suscriptores en la UI | `of_chat_thread.spent_cents`, `of_fan_read` |
| Perfil y @ de la creadora | persistente | se guarda al conectar y al leer `users/me` | cuenta / perfil |
| Mensajes antiguos ya leídos | persistente | no se vuelven a pedir si el hilo está `done` | mensajes + cursor de histórico |
| Mensajes nuevos | inmediato | se piden al momento (lista / hilo abierto) | API de chats + store |
| Fans en línea | inmediato | se piden al abrir, TTL corto | API de online |
| Notificaciones | inmediato | se piden al momento; cabeza 45 s | store de avisos + API |
| Estado de la sesión | inmediato | 2 s si hay login en curso, 15 s si no | sesiones en memoria / store |

### Rendimiento del chat: bandeja, contadores y cursor (migración 0090)

**Sin probar contra OnlyFans.** Nada de esto toca el ritmo de peticiones a OnlyFans, el límite de envíos por minuto ni el carril de envío.

- **Migración `0090_indice_chat_hilo.sql`** (la 0089 queda reservada para el hueco de #35). Dos `CREATE INDEX IF NOT EXISTS` sobre `of_chat_message`: `(creator_id, thread_key, sent_at desc, message_key desc)` (el `message_key` final es el desempate de mensajes con el mismo `sent_at`) y `(creator_id, synced_at desc)`. No cambian datos ni columnas. **Se aplica ANTES de desplegar el código**: sin los índices, la consulta nueva de la bandeja tarda unos 21 s con datos de prueba grandes (medido por QA); con ellos, milisegundos. El código viejo funciona igual con los índices puestos.
- **Aplicar la 0090 sin bloquear escrituras.** El migrador (`scripts/migrate.mjs`, y `src/lib/db.ts` en local) mete cada fichero en `BEGIN/COMMIT` y `CREATE INDEX CONCURRENTLY` no puede ir en una transacción, así que la migración no lo usa. Si se deja a la migración, **bloquea las escrituras en `of_chat_message`** (las lecturas siguen) mientras se crean los índices: unos segundos con ~160k filas (estimación, sin medir en el servidor). Para no bloquear, Servidor, **con copia de seguridad hecha y antes del despliegue**, ejecuta a mano, fuera de una transacción (`psql`, una sentencia cada vez, autocommit):
  ```sql
  create index concurrently if not exists of_chat_message_thread_sent_idx on of_chat_message (creator_id, thread_key, sent_at desc, message_key desc);
  create index concurrently if not exists of_chat_message_synced_idx on of_chat_message (creator_id, synced_at desc);
  ```
  Después el despliegue aplica `0090` con `if not exists` y no hace nada. **Comprobar que no quedó un índice inválido** (si un `CONCURRENTLY` se corta deja el índice marcado inválido y `if not exists` no lo arregla): `select indexrelid::regclass from pg_index where not indisvalid and indrelid = 'of_chat_message'::regclass;` Si sale alguno: `drop index concurrently <nombre>;` y repetir el `create`. Volver atrás: `drop index if exists of_chat_message_thread_sent_idx, of_chat_message_synced_idx;` (el código funciona sin ellos, solo más lento). Sin probar en el servidor.
- **Bandeja (`listChats`, modo resumen)**: por hilo, el último mensaje, el último propio y hasta 2 de propina o compra, buscados por el índice nuevo, en vez de tres `row_number()` sobre todos los mensajes. Fuera del hilo abierto el cuerpo va recortado a 500 caracteres y sin `media_preview` ni `media_json`; el hilo abierto sale completo. Los mismos mensajes que antes (prueba contra el SQL anterior), **incluidos los mensajes huérfanos** (los de un hilo sin fila en `of_chat_thread`): se tratan como un hilo más (último, último propio, 2 avisos). **Matiz:** los hilos *con* fila se buscan por el índice; el subselect de huérfanos (`chat-store.ts`, `group by` de `of_chat_message` de las creadoras pedidas) hace un seq scan de esas cuentas, no un barrido global de toda la tabla de todas las creadoras. Con el mismo `sent_at` el orden es determinista: se desempata por `message_key`.
- **Histórico abierto (`listOpenHistory`) y cursor del primer mensaje (`noteHistoryCursor`)**: los hilos con fila usan el índice. `noteHistoryCursor` ya no recorre ni ordena toda la tabla de la creadora. En `listOpenHistory`, el subselect de huérfanos agrupa los mensajes de *esa* creadora (seq scan acotado a ella, no a toda la tabla de todas).
- **Contadores ligeros** (`listChatCounters`, serverFn GET): solo hilos y no leídos. Los usan la columna de creadoras y el icono de Mensajes; ya no piden hilos ni mensajes.
- **`synced_at`**: el guardado solo escribe filas que cambian (`ON CONFLICT DO UPDATE ... WHERE ... IS DISTINCT FROM`), así que releer lo mismo no mueve el cursor del tiempo real. Único lector de `synced_at`: `/api/chat-live`. **Acciones locales del CRM**: anular, ocultar, fijar, guardar, dar like y la atribución de autor ponen `synced_at = now()` a propósito, para que muevan el cursor y el resto de pestañas las vea en el siguiente ciclo del tiempo real (sondeo de 2 s + memo del cursor de 1 s, ≤3 s), no a los 5 s del refresco del front.
- **SSE `/api/chat-live`**: parámetro `scope` (la creadora de la bandeja); sin él se usa `creatorId`. Un chatter solo ve el cursor de las cuentas que `creatorIdsForChats` / `canAccessCreator` le permiten (las mismas que el resto del chat); si pide una ajena, la ruta responde 403 «Sin datos», como `/api/chat-media`, y no lee su marca. Sin parámetro, la dueña (o quien tiene «todas») sigue viendo el cursor global; un chatter, solo el de las suyas. `creatorId` de una ajena tampoco se vigila (`noteThreadWatch`). Memo de 1 s con una sola consulta a la vez, con clave por alcance (no se comparte el global con un chatter).
- **Memos en memoria**, con una sola carga a la vez y invalidación al escribir (`FANLINK_CHAT_VIEW_MEMO_MS`, 1500 por defecto, máx. 10000, 0 la apaga; `FANLINK_ACCESS_MEMO_MS`, 3000, 0 la apaga). Ventanas de antigüedad: bandeja ≤1,5 s y acceso/permisos ≤3 s (se invalida antes si cambia `staff_profile` o `creator_grant` por esta instancia). **Los memos son por proceso**: con varias instancias del servidor, una escritura hecha en una instancia invalida solo su memo, y las otras pueden enseñar la bandeja hasta 1,5 s tarde y un permiso revocado hasta 3 s tarde. Con una sola instancia no hay retraso añadido. Si importa, `FANLINK_CHAT_VIEW_MEMO_MS=0` y `FANLINK_ACCESS_MEMO_MS=0` los apagan.
- **`information_schema`**: `threadHasColumn`/`messageHasColumn` y los chequeos de columnas de `of_chat_outbound` se recuerdan por proceso cuando existen; antes eran 6 consultas por `listChats`.
- **Reglas de firma**: un temporizador de 60 s las renueva en segundo plano 10 min antes de caducar; si la descarga falla se queda la guardada.
- **Gasto visible**: no cambia respecto a main (#47): todo el barrido va por el carril `chat` (`withAccountApiChat`) y suelta el turno entre fan y fan si hay un envío esperando (`accountApiSendWaiting`). Este PR ya no lo toca; solo precalienta las reglas de firma. El hueco de 1,5 s por cuenta no cambia.
- **Logs**: `[fanlink:serverfn] fn=<nombre> cuenta=<marca> ms=<n>` ahora también en `listChatCounters`, `listChatFanCards`, `markChatOpened`, `readThreadHistory`, `loadMoreChats`, `searchCreatorChats` y `sendChatMessage`.
- **Pendiente (no incluido)**: ETag/304 y `since` en `listCreatorChats` y paginación de hilos (cambian el contrato con el front, que el frontend hará aparte).
- **Seguimiento (no en este PR, reservas menores del auditor del #48)**: invalidar el memo de la bandeja *antes* del COMMIT (hoy, si el COMMIT falla, puede quedar un memo de un cambio que no se guardó); incluir `of_sync_state` en el cursor del tiempo real; un test del cableado `setQueryObserver` → `invalidateChatViews` en el runtime; que `deleteChatMessage` mueva `synced_at` (o un equivalente) para que borrar un mensaje despierte el SSE.

### Refresco de reposo (datos persistentes)

Con la cuenta en reposo (sin actividad del chatter durante `FANLINK_IDLE_REFRESH_IDLE_MIN` minutos, 5 por defecto, y sin peticiones urgentes en cola) un planificador por cuenta refresca de una en una, de forma incremental, el gasto, las listas, la bóveda y los mensajes antiguos. Cede en cuanto llega una petición de la UI. Ritmo suave: una lectura firmada a la vez, pausa `FANLINK_IDLE_REFRESH_GAP_MS` (2,5 s) más jitter (1,5 s) y tope diario `FANLINK_IDLE_REFRESH_DAILY_PAGES` (80). Se apaga con `FANLINK_IDLE_REFRESH=false` o con `FANLINK_SYNC_ENABLED=false`. Solo usa las rutas api2 que ya recorre el código. Log: `[fanlink:reposo] tipo=spend paginas=3 cupo=77 cuenta=<marca>`. Sin probar contra OnlyFans ni en el servidor.

#### Prioridad de las peticiones a OnlyFans y reposo seguro

- Prioridad en la cola por cuenta (CDF-49), de mayor a menor: **`send`** (mensaje y PPV del chat; `withAccountApiSend`; no espera detrás de lecturas), **`chat`** (hilo abierto / `pullList`, subir historial a mano, marcar leído, buscador, gasto del fan, scroll de la lista; `withAccountApiChat`), **`ui`** (bóveda que mira una persona, escrituras de bóveda, difusión, «Sincronizar» a mano; `withAccountApiUi` / `withAccountApiVault`) y **fondo** (`withAccountApi` por defecto). Todas las de persona cuentan como actividad del chatter. El ritmo no cambia: una petición a la vez por cuenta y hueco de 1,5 s (`REQUEST_GAP_MS`). El ciclo de notificaciones pasa `"background"` de forma explícita y `timedServerFn` solo mide: ya no marca actividad. Los fans en línea (la lectura firmada de la bandeja), las listas de fans (leer y escribir) y los motivos de reporte pasaron de `withAccountApiUi` a `withAccountApiChat`. También van por el carril `chat` `writeMessageAction` y el gasto / buscador.
- **Ceder el turno (reservas del auditor del #47):** las lecturas largas miran `accountApiYieldWaiting` ANTES de cada petición y, si hay un envío esperando, terminan ahí sin error: `readChatsDirect` (entre hilo e hilo abierto, entre páginas de la lista y entre fans del gasto de `pullList`) y el gasto visible (`visible-spend.ts`). La lectura que cede se marca `yielded`, no pausa la cuenta, y `readThroughPace` devuelve el ritmo al anterior para repetirla en el siguiente ciclo (antes un `pullList` de 20 hilos podía retrasar un envío unos 31 s). El gasto visible que cede devuelve `retryAfterMs` de 1,5 a 3 s (`yieldRetryMs`). El buscador de la lupa respeta el hueco de 1,5 s también en su primer GET (`awaitAccountGap` con `accountId` y `sleep` desde `searchChatsView`) y va por el carril `chat`. **Buscador de la lupa (seguimiento #37):** `fetchSignedChatSearch` va entero (hasta 5 páginas de 10 + `/users/list` + fichas sueltas `/users/{id}`) en UN solo trabajo del carril `chat`, y `pumpAccountApi` solo deja pasar un envío por delante cuando arranca un trabajo; así que antes un envío encolado a mitad esperó hasta 43,5 s (peor caso: 35 peticiones, 51 s; caso normal: 13,5 s y 10,5 s de espera, medido por el auditor con reloj virtual). Ahora la búsqueda recibe `shouldYield: () => accountApiYieldWaiting(account.id)` y lo mira ANTES de cada petición (página, `/users/list` y cada ficha) y otra vez DESPUÉS del hueco de 1,5 s, igual que `visible-spend.ts`. Si hay un envío (o la bóveda) esperando, para y devuelve lo reunido con `hasMore: true` y `partialReason: "yielded"`: el envío espera 0 peticiones más (como mucho una si llegó justo cuando salía la petición). La primera petición de cada búsqueda siempre sale, para que una cola de envíos seguidos no la deje sin avanzar nunca. Además hay un tope de tiempo total de 12 s (`CHAT_SEARCH_MAX_TOTAL_MS`, contado desde que arranca su trabajo, `partialReason: "time_limit"`) y el tope de 5 páginas (`CHAT_SEARCH_MAX_PAGES`, `partialReason: "page_limit"`). Si el chatter lanza otra búsqueda en la misma cuenta, la anterior de ese mismo chatter para antes de su siguiente petición (`startAccountChatSearch(cuenta, usuario)`, `partialReason: "superseded"`); la búsqueda de otro chatter no se toca. Contrato de `searchChatsView` (`searchCreatorChats`): además de `ok`, `hits`, `reason`, `hasMore` y `untested`, devuelve `partialReason`: `yielded`, `time_limit`, `superseded`, `rate_limited` (429), `session_rejected` (401), `signature_rejected` (400), `unavailable` (5xx, respuesta rara o corte de red) o `page_limit`; es null si vino todo o si no vino nada (entonces `reason` lleva el fallo). `reason` conserva el aviso «Hay más resultados en OnlyFans.» y le añade el motivo en lenguaje sencillo (`chatSearchPartialNote`); el frontend solo enseña ese texto. El contador de no leídos: la búsqueda guarda el `unreadMessagesCount` que trae OnlyFans; si lo manda con un 0 real, el contador del hilo se limpia; si no lo manda, se conserva el que había (nunca se inventa un 0). Todo sin probar contra OnlyFans.
- **Bóveda abierta = máxima prioridad (tras un envío):** mientras un chatter pide páginas o carpetas de la bóveda (`withAccountApiVault`), esa cuenta tiene «bóveda abierta» (`noteVaultOpen`, `VAULT_OPEN_MS` 8 s desde la última petición, tope seguido `VAULT_OPEN_MAX_MS` 60 s y luego descanso `VAULT_OPEN_REST_MS` 5 s para que el chat avance). En ese estado la cola arranca antes la petición de bóveda que el chat, el gasto, los avisos o el fondo (solo un `send` pasa delante), y las lecturas largas (`pullList`, gasto) la dejan pasar entre hilo e hilo (`accountApiYieldWaiting`). Al cerrar la bóveda no hay más peticiones y a los 8 s vuelve la prioridad normal (`closeAccountVault` la quita al momento). La precarga de fondo NO cuenta como bóveda abierta: va con prioridad de fondo. Sin probar contra OnlyFans.
- **Tope del POST de envío:** los dos POST de envío (PPV y texto) llevan `AbortSignal.timeout(SEND_POST_TIMEOUT_MS)` (30 s, por debajo de los 45 s de la burbuja). Si se agota, `deliverPpvPost` y `deliverTextReplyPost` devuelven «Pendiente de confirmar» y NO reintentan (el POST pudo llegar), igual que el #40. Sin probar contra OnlyFans.
- Con la bóveda abierta, las lecturas de fondo de esa cuenta esperan `VAULT_HOLD_MS` (6 s), con un tope seguido de `VAULT_HOLD_MAX_MS` (15 s). Lo que espera una persona (send, chat, ui) sigue pasando. Para las peticiones `ui` que no son de la bóveda abierta (difusión, «Sincronizar»), si el chat es continuo, tras un chat la cola cede un turno a la `ui` y, al caducar el freno, al fondo, para que no se queden parados. Sin probar contra OnlyFans.
- El refresco de reposo (gasto, listas, bóveda, histórico) no pide nada con la cuenta en pausa (`accountPause`), mira la pausa antes de CADA petición y otra vez dentro del callback de la cola de gasto (si la pausa llega mientras espera turno, el GET no sale). Llama a `noteAccountBlock` ante un 429 (un 400 suelto de una lista o de un fan es el fallo de esa lectura; solo una lectura que dice «firma rechazada» pausa la cuenta) y a `noteApiSessionRejected` (con la generación leída antes) ante un 401, y el histórico respeta `FANLINK_HISTORY_ENABLED=false`. El borrado de una creadora espera a que la cuenta esté libre (`waitUntilAccountIdle`) antes de encolar, no dentro de `withAccountApiUi`: si esperara dentro, ocuparía la cola que las lecturas en curso necesitan y el borrado bloquearía hasta 180 s y fallaría.
- Panel: un error real sale en ámbar; si faltan cuentas o datos (sin leer, sin permiso de lectura o cifra de respaldo) se muestra «Parcial» en gris y con palabras sencillas, sin «blocked».

#### Cabeceras de las descargas al CDN (miniaturas, imágenes, vídeo)

- Los fetch al CDN usan `mode: "no-cors"` (si no, undici fuerza `sec-fetch-mode: cors`), `Accept` de imagen o `*/*` en vídeo, `Range: bytes=0-…` acotado a 2 MiB e `identity` en vídeo, y `accept-encoding` con lo que undici decodifica.
- `sec-ch-ua*`, `sec-ch-ua-mobile`, `sec-ch-ua-platform` y `accept-language` **no se inventan ni se fijan**: se COPIAN de lo que el Chrome real ya manda en sus propias peticiones (observación pasiva en `net/cdn-headers.ts`). Sin ellas todavía, no se añaden. El log `[fanlink:cdn] cabeceras copiadas del Chrome real: nuevas=N presentes=…` dice cuáles se han copiado (solo nombres, nunca valores). No se cambia el UA ni la huella.
- Límite de undici: siempre añade `accept-language: *` si no se le da uno, y no se puede quitar; solo se sustituye por el copiado del Chrome real. Sin probar contra OnlyFans que el CDN acepte estas cabeceras: verificarlo en el servidor con `[fanlink:cdn]` y el porcentaje de miniaturas 403.

#### Limpieza de logs

Todo texto de error que llega al log pasa por `logSafeText`/`errorLogText`: quita cabeceras sensibles (Cookie, Authorization, `x-bc`, `sign`…), Bearer (cualquier longitud), pares `auth_id=`/`fp=`/`token=` incluso cortos dentro de Cookie, también camelCase y palabras juntas (`sessionid=`, `apiKey:`, `user-id:`, `auth_uid_=`), el texto libre de un fan (`text=`, JSON), emails, usernames en rutas (`/user/nombre` → `/user/:x`) y tokens largos. `live-socket` ya no registra `error.message` sin limpiar.

#### Interbloqueo de la primera lectura y prioridades (reservas del Auditor 4/4)

- `kickFirstSync` ya no mete `readCreatorChats` dentro de `withAccountApi`: la lectura ya se encola sola en la cuenta (`readThroughPace`) y, anidada, esperaba a su propio turno para siempre («sincronización en curso» en todas las cuentas). Hay un test con `SessionManager` real que reproduce el cuelgue anidado y comprueba que la llamada directa termina. Dos `kickFirstSync` casi a la vez de la misma cuenta no duplican la lectura: la segunda sale al ver que ya hay una en curso.
- `readCreatorChats`, `readPacedChats` y `readThroughPace` son de fondo por defecto. La bandeja abierta (`pullList`) va como `chat`. «Sincronizar» a mano sigue en `ui`.
- Bóveda: `fetchSignedVault` acepta `priority` (de fondo por defecto). `walkVault` va en UI con `background:false` y de fondo con `background:true` (reposo); `vault-read`, `vault-query` y `vault-media` piden en UI.
- Listas: si OnlyFans declara más usuarios (`usersCount` del índice) de los que se leyeron, descontadas creadoras y la propia cuenta, se registra `total-menor` y la lista no queda en «Sin datos» (OnlyFans a veces duplica usuarios entre páginas o trae un contador desfasado). Sin probar contra OnlyFans.
- CDN: `zstd` solo se anuncia si este Node lo decodifica (Node ≥ 22.15; el CI usa 22.13, ahí va `gzip, deflate, br`). Con `Range`, undici (spec de fetch) añade él un segundo `identity` en vídeo: «identity, identity»; con `fetch` no se evita.
- HLS: la lectura de la lista de reproducción manda el UA nativo y el referer como el resto del CDN (antes `node` sin referer). Los segmentos HLS siguen con `Origin` y modo `cors` por defecto, que es lo que hace un reproductor MSE; sin probar contra OnlyFans.
- Logs: los nombres secretos se detectan por segmentos, camelCase y palabras juntas (`sessionid=`, `apiKey:`, `user-id:`, `auth_uid_=`); `keyword:`, `fps:`, `session:`, `passed:` no se redactan. Se cubren claves entre comillas/JSON, `%3D`, `pass=`, el texto libre de un fan, dominios sin esquema, usernames en `urlLogShape` y los valores que Postgres copia en sus errores; las rutas de fichero salen intactas.


### Bóveda: carga completa por partes (lazy loading) y carpetas al momento

- **Por partes, hasta el final.** El panel pide la primera página (40 medios) y la siguiente al llegar al final del scroll; si la rejilla no desborda (pocos medios o filtro por tipo) pide la siguiente sola (`vaultNeedsMore`). Cada respuesta trae `hasMore` y `nextOffset`; se sigue hasta `hasMore=false`. La copia en disco ya no da la bóveda por completa: su `hasMore` es verdadero hasta que OnlyFans diga que se acabó (`vaultEndSeen`, 10 min). Sin tope práctico de offset: `clampVaultOffset` (`src/lib/vault-offset.ts`) solo sanea el número y deja una cota de cordura de 1 000 000 (antes 2 000 en `fetchSignedVault`, `vault-listen`, `vault-store`, `vault-thumbs` y `chat-media`, y 10 000 en el recorrido). Con una bóveda de 10 000 o 12 000 medios llegan todos, sin repetir offset. Sin probar contra OnlyFans con una bóveda real de más de 2 000 medios.
- **Precarga de fondo.** Al abrir una lista (offset 0) el servidor sigue leyendo el resto de páginas (`continueVaultSlowly`, hasta `VAULT_PREFETCH_PAGES` = 250 páginas) con prioridad de FONDO y solo metadatos (las miniaturas se piden cuando la persona llega a esa página). Las páginas leídas se guardan por offset (`pageMemo`) y se sirven al scroll sin otra petición. Se apaga con `FANLINK_VAULT_PREFETCH=false`. El panel vuelve a pedir el espejo cada 3 s mientras `loading` es verdadero.
- **Pausa entre páginas de la precarga.** 2 s más un jitter de hasta 1 s (`VAULT_PREFETCH_GAP_MS`) tras cada página leída de verdad (no tras una servida de la copia), además del hueco de 1,5 s por cuenta. `FANLINK_VAULT_PREFETCH=false` apaga TODA precarga de fondo: la del panel del chat y la que lanza `/api/vault-query` (`continueVaultSlowly` mira la variable).
- **El chat detrás de la bóveda.** El umbral de cola es `VAULT_CHAT_MAX_WAIT_MS` (3 s): a partir de ahí el chat sale antes que la siguiente petición de bóveda. Lo medido no es una espera pared de 3 s: de base el chat espera 5-7 s (una petición de bóveda ya en curso más el hueco), y con un lote de anulaciones en el peor caso llega a unos 16 s (máximo de anular ~9,5 s más el turno mínimo del lote). Antes, con dos peticiones de bóveda siempre pendientes, podía esperar hasta ~65 s. Sin probar contra OnlyFans.
- **«Anular envío» del masivo.** Va al carril chat en lote (`withAccountApiChatBulk`): por delante de bóveda de fondo y del resto, pero detrás de lo que un chatter espera en la conversación. Cada acción sobre un mensaje tiene un tope de 8 s (`MESSAGE_ACTION_TIMEOUT_MS`): si OnlyFans no contesta no se da por hecha y el turno queda libre. Un 404 cuenta como anulado solo si el llamador pasa retried (tras un tope, un fallo de red o un 5xx sin respuesta clara); un 404 o un 4xx no registran ese intento. En el primer intento, también con un HTML o un {}, es un error, no se adivina el cuerpo de OnlyFans. El máximo que puede retrasar a un chat que llega justo después es ese tope más el hueco de la cuenta (`REQUEST_GAP_MS`), unos 9,5 s. Si el lote lleva más de `BULK_MAX_WAIT_MS` (15 s) en cola, es la siguiente petición en arrancar, justo detrás de un envío: así no se queda sin turno con la bóveda abierta. Sin probar contra OnlyFans.
- **Carpetas al momento.** `/api/vault-query` ya no espera a OnlyFans: contesta con las carpetas y medios de la copia y el refresco va por detrás (`refreshVaultInBackground`, no más de uno por creadora ni más de uno cada 20 s). Solo la primera vez, sin ninguna carpeta guardada, espera como mucho 3 s (`VAULT_COLD_WAIT_MS`).
