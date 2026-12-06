# Masivos y mensajes automáticos

Diseño cerrado con el dueño (copiado de Infloww, con nuestros nombres). Funciones → Mensajes masivos tiene dos pestañas: **Mensajes masivos** y **Mensajes automáticos**.

Todo lo que viene de Infloww está **sin probar contra OnlyFans**. Ningún número de esta pantalla se presenta como comprobado en OnlyFans.

## Barrera de envío real (solo cuentas de prueba)

El envío real de un masivo solo es posible si se cumplen las tres cosas (`src/lib/mass/gates.ts`):

- `FANLINK_ENABLE_SEND=true` (leída con `sendFlagEnabled`, como para el chat),
- `FANLINK_ENABLE_MASS_SEND=true` (exactamente `true`),
- la cuenta está en `FANLINK_MASS_TEST_ACCOUNTS`.

`FANLINK_MASS_TEST_ACCOUNTS` es una lista propia de masivos, separada de `FANLINK_SEND_ALLOW_ACCOUNTS`. Solo acepta el id de la sesión de OnlyFans (`of_session_account.id`), un UUID entero. `*`, `all`, `true`, handles, el `creator_id` del CRM o trozos de id se ignoran. Por defecto está vacía, y `FANLINK_ENABLE_MASS_SEND` está en `false`. El código no lleva ninguna cuenta escrita: el id de la cuenta de prueba lo confirma el Servidor en la base el día de la prueba.

**Cómo sale.** No es el envío 1:1 del chat (ese va por Chromium y `of_chat_outbound`). El masivo va firmado desde Node, como el broadcast de fans en línea: `POST /api2/v2/chats/{fan}/messages` (`server/of-sessions/send/mass-transport*.ts`). Su reserva por fan vive en `of_mass_recipient`. **Sin probar como masivo contra OnlyFans**.

**Quién lanza.** Solo la dueña o un admin (con acceso a esa creadora). Un chatter con el permiso «campanas» crea, guarda, ve la lista y el informe, pausa y cancela, pero no ve «Enviar ahora». El servidor lo comprueba, no solo el botón. La lista y el informe también exigen «campanas» en el servidor.

**Confirmación en dos pasos.** «Enviar ahora» pide al servidor un resumen (cuántos fans, el texto, si ahora saldría) y un código de un solo uso de 2 minutos (en la base solo va su hash, quién lo pidió y la caducidad según el reloj de la base). La ventana dice «¿Enviar este masivo?» con tres botones: **Volver**, **Probar sin enviar** y **Sí, enviar**. Muestra el texto con `{name}` ya resuelto en el primer fan (o explica que se sustituye por el apodo o el nombre). **Probar sin enviar** no gasta el código: después se puede pulsar «Sí, enviar» con el mismo, que sí lo consume (una vez, la misma persona, 2 minutos).

**Probar sin enviar (dry-run).** 0 envíos y no cambia ningún destinatario. Pasa por las mismas comprobaciones y dice a quién iría (nombres) y cómo queda el texto del primero. Solo `FANLINK_MASS_DRY_RUN=false` (exactamente) deja enviar de verdad. Cualquier otro valor (`true`, `TRUE`, `1`, `yes`, vacío o sin definir) deja solo esta prueba: «Sí, enviar» no aparece y, aunque se pida, va en seco.

**Reserva por fan (sin doble envío).** Antes de cada POST el fan pasa de `pendiente` a `enviando` con `UPDATE … SET state = 'enviando' WHERE state = 'pendiente' RETURNING`. Si otro lanzamiento ya lo tiene, se salta. Solo el lanzamiento que lo reservó lo cierra (`WHERE state = 'enviando'`). Además hay un candado por borrador (`launch_lock`): con dos pestañas o dos personas, el segundo lanzamiento dice «Este masivo ya se está enviando». El candado (`launch_lock_at`) se renueva al reservar cada fan y, durante las esperas, cada segundo: tanto en el hueco del cupo por minuto como mientras el turno espera en la cola de la cuenta (`sharedSendLimiter`). El mismo latido renueva el `claimed_at` de los fans en `enviando`. Los tests lo miden con un reloj de prueba: hay latidos a mitad de una espera de 15 s, antes del POST, y también a mitad de una espera larga en esa cola. Se da por muerto a los 10 minutos sin latido. En la pantalla, si está bloqueado, aparece hasta qué hora (como mucho 10 minutos tras una caída). Un `enviando` con reserva vieja (más de 2 minutos) solo pasa a `comprobar` si este lanzamiento tiene el candado o el candado está libre o caducado. Un «Probar sin enviar» no recupera a un fan cuyo lanzamiento sigue vivo (el test lo reproduce: `claimed_at` viejo, candado fresco, dry-run; el fan sigue en `enviando` y el POST posterior guarda el `message_id`). No está medido un espera real de más de 2 minutos contra OnlyFans ni en el servidor de producción.

**Estados de cada fan.** `pendiente`, `enviando` (reservado ahora), `enviado` (HTTP 200 con id de mensaje; se guarda el id), `comprobar` (200 sin id, corte de red, corte de 20 s o caída a medias: pudo salir; hay que mirarlo en OnlyFans), `fallido` (OnlyFans lo rechazó) y `omitido` (cancelado o filtrado). En «Por comprobar», la dueña o un admin ve **Salió** (pasa a enviado) y **No salió** (pasa a fallido y deja de contar en el tope; la pantalla y la API piden confirmación, y se avisa de que se le podrá volver a escribir). 401, 429, cuenta en pausa o masivo pausado/cancelado en la espera devuelven el fan a `pendiente` (o a `omitido` si se canceló): no salió.

**Ritmo.** El mismo cupo que el chat suelto y el broadcast en línea: `FANLINK_SEND_PER_MINUTE` (4 por defecto, máximo 30) con un hueco mínimo de 60000/por-minuto ms entre dos envíos de la cuenta, y dentro del lector de la cuenta 1,5 s (`awaitAccountGap`) respecto a cualquier otra petición firmada. Justo antes del POST, después de esas esperas, se vuelve a mirar si el masivo sigue activo: si lo cancelaron o pausaron mientras esperaba, no sale. Un 429 pausa la cuenta lo que diga `Retry-After` (60 s si no lo dice) y para el lote; un 401 la pausa 60 s y para el lote. Con la cuenta en pausa o la creadora desactivada no sale nada. **Esa pausa vive solo en la memoria del proceso**: un reinicio la borra. En esta primera prueba, si OnlyFans pide esperar, no recrees `app` hasta que pase el tiempo.

**Qué sale en el envío real.** «Todos los fans», precio por tipo de fan, PPV con medios de la bóveda (los medios que no son PPV salen como vista previa gratis; sin precio no hay vistas previas, igual que el 1:1) y «Parar si responde» (solo afecta a mensajes siguientes: con un solo mensaje no hay siguientes). El cuerpo del POST es el del 1:1 con medios (`buildPpvPost`: `price` en dólares, `mediaFiles`, `previews` y `rfTag`/`rfGuest`/`rfPartner` vacíos), una petición `POST /api2/v2/chats/{fan}/messages` por fan. Antes de lanzar se vuelve a mirar la bóveda: un medio que ya no está o que ha pasado a NO VENDER bloquea el masivo. **Sin probar contra OnlyFans como masivo.**

**Sigue bloqueado (no está implementado en el transporte).** Un solo mensaje (la colección de varios mensajes no sale: antes solo salía el primero y se marcaba enviado), sin desenvío automático (el «Anular envío» manual del informe sí existe) y sin etiquetar creadoras (no hay campo contra OnlyFans). Cada uno da un aviso en español. Son independientes del tope.

**«Consent not accepted».** Si OnlyFans rechaza un envío de pago con ese texto, el chatter ve «OnlyFans no deja enviar contenido de pago en esta cuenta hasta que la creadora acepte el consentimiento (Release forms) en OnlyFans.» (1:1 y masivos). En un masivo el fan queda «fallido» y el lote **se para** (es un bloqueo de la cuenta, no del fan); los demás siguen pendientes y «Enviar ahora» retoma cuando la creadora lo haya aceptado.

**Envíos largos.** «Sí, enviar» espera 3 s; si el masivo sigue, queda enviándose en el servidor (candado, reserva por fan y log como siempre) y la pantalla refresca el avance cada 10 s. El ritmo lo marca `FANLINK_SEND_PER_MINUTE` (4 por defecto, máximo 30): con 4 por minuto, 100 fans son unos 25 minutos.

**Tope.** `FANLINK_MASS_TEST_MAX_FANS` (3 por defecto) es el total de fans por cuenta durante la prueba, sumando todos los masivos (`enviando`, `enviado` y `comprobar`). Se cuenta otra vez al reservar cada fan, bajo un candado de cuenta, para que dos masivos lanzados a la vez no lo pasen. `0` u `off` quita este número (producción). El tope solo limita cuántos fans; no bloquea ningún tipo de masivo.

**Log.** Una línea por lanzamiento: `[fanlink:masivo] lanzamiento borrador=<id> cuenta=<8 hex> fans=<n> modo=<prueba|real> resultado=<estado> enviados= comprobar= fallidos= quien=<usuario>` y, si lo hay, `motivo="…"`. `quien=` es el sha256 del usuario recortado a 8 hex, no el id en claro. Sin textos de mensajes.

**Pantalla.** El aviso tras lanzar va en español llano y sin nada técnico (por ejemplo «El envío real está apagado. El masivo queda guardado.» o «OnlyFans pide esperar. Prueba otra vez en unos minutos.»). El motivo técnico va solo al log. «Programado» no sale solo a esa hora: hay que pulsar «Enviar ahora» (la etiqueta dice «Programado (no sale solo)»).

El envío masivo desde la bóveda (`/api/vault-send`, modo `mass`) ya no devuelve `sent: true` sin transporte: solo es `true` si el transporte confirma la entrega.

**Anular envío.** «Anular envío» (informe del masivo, `DELETE /api2/v2/messages/{id}` fan a fan) pasa por los mismos interruptores que el envío real del masivo (`massUnsendGate` en `server/of-sessions/campaigns/mass-unsend.ts`): `FANLINK_ENABLE_SEND=true`, `FANLINK_ENABLE_MASS_SEND=true`, la cuenta en `FANLINK_MASS_TEST_ACCOUNTS` y `FANLINK_MASS_DRY_RUN=false` (exactamente). `FANLINK_ENABLE_SEND` solo ya no basta. Con cualquiera cerrado no sale ningún DELETE y la pantalla dice que no se pudo anular. Si el masivo aún tiene fans pendientes, el clic para la cola del CRM (igual que «Cancelar») también con la compuerta cerrada: parar lo que el CRM aún no ha enviado es seguro y no toca OnlyFans. Sin probar contra OnlyFans. Con `FANLINK_MASS_DRY_RUN=true` (como hoy en el servidor) no se puede anular nada; tampoco habría nada que anular, porque en seco no sale ningún masivo.

## Modelo de datos (uno solo)

`of_campaign_draft` + `of_mass_recipient`. El asistente guarda aquí y la pantalla lee de aquí. Migraciones (`npm run db:migrate`):

- `0082_masivos_asistente.sql`: `wizard_json`, prioritario, `run_state`, autor, una fila por destinatario (`of_mass_recipient`) y los automáticos.
- `0083_masivos_informe.sql`: quién canceló y cuándo, y `run_state = 'cancelado'`.
- `0084_masivos_reserva.sql`: estados `enviando` y `comprobar`, `claimed_at` y `message_id` por fan, el candado del borrador (`launch_lock`, `launch_lock_at`) y la confirmación en dos pasos (`launch_confirm_hash`, `launch_confirm_user`, `launch_confirm_until`).
- `0085_masivos_anular.sql`: «Anular envío», `unsent_at`, `unsent_by_id`, `unsent_by_name` y `unsend_error` por fan.
- `0087_masivos_anular_reserva.sql`: `unsend_tried_at` y `unsend_claimed_at` (aparte de la 0085 para que las bases que ya la aplicaron las reciban).

Los borradores viejos de Campañas (sin `wizard_json`) no salen en la lista ni en el informe: no se envían y salían como «programado» con cientos de destinatarios.

Se ha quitado el modelo duplicado que no usaba ninguna pantalla: el dominio de `of_mass_message` (`src/lib/mass/{access,composer,dry-run,from-synced,queue,segments,smart,spend,stats,status,text,types,index}.ts`, `campaigns/mass-store.ts`) y el compositor antiguo de Campañas (`mass-composer.tsx`, `campaign-draft.tsx`, `of-campaigns.ts`, `campaign-runtime.server.ts`, `saveMass`/`previewMass`). La tabla `of_mass_message` (migración `0027`) sigue en la base: no se borra nada.

| Campo de `wizard_json` | Significado |
| --- | --- |
| `kind` | `general` o `prioritario`. |
| `audience.include` / `exclude` | Listas de OnlyFans (`of:fans`, `of:following`, `of:rebill_on`, `of:rebill_off`…), listas del CRM (`list:<id>`) o grupos inteligentes. |
| `audience.spendCents` / `tipsCents` | Gasto total y propinas (céntimos). Un fan sin el dato queda fuera como «sin datos». |
| `audience.online` / `months` / `onlyActive` | Solo prioritario. |
| `messages[]` | El general lleva 1; el prioritario hasta 5. Cada uno: `body`, `vaultIds`, `ppvVaultIds` (los que van como PPV), `prices` por tipo de fan y `delayMinutes`. |
| `tagCreatorIds` | Creadoras etiquetadas. Sin probar contra OnlyFans. |
| `limits` | Límite por fan y enfriamiento. Editable en el prioritario; el general usa el de por defecto. |
| `unsend` | Solo prioritario: retirar lo gratis y los PPV sin comprar pasadas `hours` h y `minutes` min. Sin probar contra OnlyFans. |
| `stopOnReply` | Solo prioritario: si el fan responde no recibe los que quedan. Marcado por defecto. |
| `skipAfterAutoHours` | Mejora 1. |
| `excludeBoughtPpv` | Mejora 2. Marcado por defecto. |

## Masivo general

El «OF mass message» de Infloww. Dos bloques:

1. **Enviar a**: listas de OnlyFans y del CRM para incluir y excluir, con su número de fans y buscador; filtro por gasto total y por propinas. El número de una lista de OnlyFans sale de `of_list_sync.fans_count` si la última lectura llegó al final; si no, «Sin datos», y esa lista no aporta fans (la audiencia queda con el aviso).
2. **Mensaje**: un solo mensaje con texto y emojis, `{name}`, medios de la bóveda (los NO VENDER salen bloqueados), cuáles van como PPV, precio por tipo de fan y creadoras etiquetadas.

   **Medios del mensaje.** El editor ya no lista ni rellena la bóveda. El botón «Abrir bóveda» abre el mismo modal que el chat (`VaultBrowser` + `VaultModalFrame`; lee la bóveda de la creadora del masivo solo al abrirlo). Lo elegido sale como miniaturas (`VaultOfferThumb`, la del chat) con quitar y un interruptor Gratis / De pago por medio. Como en el chat, hay un precio por mensaje (aquí por tipo de fan): un medio nuevo entra de pago si el mensaje ya tiene precio y gratis si no; pasar uno a «de pago» sin precio abre el diálogo de precio del chat (`MessagePriceDialog`) y lo pone a todos los tipos de fan de la audiencia, ajustable luego en la tabla de precios. Los gratis salen como vista previa (`previews`) y los de pago bloqueados. Hoy la prueba no envía masivos con medios ni precio (bloqueos de la prueba, más arriba). El modelo ya lo admitía (`vaultIds` + `ppvVaultIds` + `prices`): no hay cambio de backend. Sin probar contra OnlyFans. La misma pieza la usan los automáticos.

   **Precio obligatorio con medios de pago.** Si el mensaje lleva algún medio de pago, cada tipo de fan de la audiencia calculada (también «Sin datos de gasto») necesita un precio mayor que 0: el asistente no deja seguir y dice qué tipos faltan (`pieceErrors` en `src/lib/mass/wizard.ts`). Sin audiencia calculada esa comprobación por tipo no se hace en el editor, pero el transporte tampoco envía a 0 $: a un fan de un tipo sin precio no le sale el mensaje («Falta el precio de este tipo de fan. No se envía a 0 $.», `buildMassMessagePost` en `server/of-sessions/send/mass-transport.ts`). En el diálogo de precio del masivo el importe va de 3 a 200 $ en dólares enteros; guardar vacío o 0 no cierra el diálogo: avisa y el medio sigue gratis (o el precio no cambia, en «Cambiar precio»). Para quitar el precio se dejan todos los medios en gratis; entonces se quita solo y sale un aviso.

   **Permiso para abrir la bóveda desde el masivo.** El chat exige el permiso de mensajes. Desde el masivo (`purpose: "masivo"`) vale el permiso de bóveda o el de masivos (y también el de mensajes); sin ninguno, el error es «No tienes permiso para abrir la bóveda en los masivos. Hace falta el permiso de bóveda o el de masivos.» (`vaultReadAccessError` en `server/of-sessions/sync/vault-read.ts`). Ese permiso no abre la bóveda de una creadora no asignada: un chatter solo lee las suyas, en el chat y en el masivo (la dueña, todas). Sin probar contra OnlyFans.

## Masivo prioritario

Lo mismo y además: filtro online (solo en línea / quitar a los que están en línea; exige leer la lista de conectados), exclusiones (meses suscrito, solo suscripción activa, límite por fan y enfriamiento), colección de hasta 5 mensajes con espera entre ellos, desenvío automático y «parar la secuencia si el fan responde».

Límites que enseña Infloww: 5.000 fans por masivo prioritario y 700 mensajes por hora por creadora. El asistente no deja guardar un prioritario de más de 5.000 fans. **Dato de Infloww, sin probar contra OnlyFans.**

Al pasar de prioritario a general sale un aviso de confirmación con lo que se pierde (mensajes 2 y siguientes, filtro online, exclusiones, desenvío).

## Mejoras aprobadas por el dueño

1. **No pisar a los automáticos**: se salta a quien recibió un automático en las últimas X horas (6 por defecto). Lee `of_auto_send`. Hoy no hay motor de automáticos, así que esa tabla está vacía y no salta a nadie.
2. **No volver a vender lo ya comprado**: quita a quien ya compró alguno de los PPV del masivo según `of_vault_fan_send.purchased = true`. `purchased` nulo no cuenta como compra. Lo comprado fuera de lo que registra el CRM no se ve.
3. **Precio por tipo de fan**: cada mensaje lleva un precio por cluster de gasto (los de `src/lib/spend-tiers.ts`), con el sugerido de lo que han pagado de verdad en PPV o «Sin datos».
4. **Resultados por masivo**: enviados, pendientes, fallidos y omitidos salen de `of_mass_recipient`. Vistos, comprados e ingresos van «Sin datos»: OnlyFans no los ata hoy a un masivo del CRM.

## `{name}`

Orden del dueño (`massNameOf` en `src/lib/fan-name.ts`):

1. El apodo de la ficha del fan, si alguien lo puso (no cuenta la copia del nombre de OnlyFans ni un nombre automático).
2. El primer nombre real del fan tal cual viene de OnlyFans (primera palabra del nombre visible).
3. «baby» si no hay nombre o es el automático de OnlyFans (`u` + dígitos, p. ej. `u123456789`).

Nunca se deja el hueco. Sin probar contra OnlyFans.

## Mejorar con IA (Grok)

Dentro del editor de cada mensaje (masivo general, prioritario y automáticos): pastillas de categoría, botón «Mejorar con IA», hasta 3 ideas con «Usar», edición libre y «Deshacer». Código: `src/features/enhance-panel.tsx` (interfaz), `src/lib/mass/enhance.ts` (categorías, contexto permitido, prompt), `src/lib/mass/enhance-xai.ts` (llamada y límite), `src/lib/mass-enhance.server.ts` (clave, permiso `campanas`) y `src/lib/mass-enhance-api.ts` (server fn).

- La categoría cambia el prompt: Sexting, Dickrate, Personalizado, Videollamada, Bundle, Estreno, Película y Oferta flash.
- Contexto que sí viaja: borrador limpio de enlaces, dominios, correos, teléfonos y usuarios (también si Grok los devuelve: esa idea se descarta); categoría; idioma; tipo de masivo o disparador; nombres de las listas de OnlyFans y grupos inteligentes (de las listas propias del CRM solo el número, porque pueden llevar el nombre de un fan); rangos de gasto y propinas; precio por tipo de fan; PPV o gratis; número de medios. Nunca datos de un fan concreto, ids de cuenta ni secretos.
- `{name}` se conserva sin resolver. El precio solo se nombra si todos los tipos de fan pagan lo mismo.
- Configuración en `DEPLOY.md` (`XAI_API_KEY`, `FANLINK_XAI_MODEL`). Sin clave, el botón no se enseña.
- Coste medido con `grok-4.3`: ≈0,001 $ por clic. Recomendado: límite de gasto en console.x.ai (`DEPLOY.md`).
- Pruebas con API simulada y 3 llamadas reales a `grok-4.3`. **El resto, sin probar contra la API real de Grok ni contra OnlyFans.** No envía nada.

## Mensajes automáticos (fase 1)

Lista de 7 plantillas (online, bienvenida, compra PPV, caduca pronto, caducado, resuscripción y cumpleaños) y «empezar desde cero». El editor guarda en `of_auto_message`: disparador, frecuencia (una vez por fan / siempre), inicio y fin, días antes (caduca pronto), colección de mensajes con `{name}`, desenvío y «parar si responde».

**No hay motor**: guardar no activa nada y ningún automático se dispara. Los disparadores son de Infloww y están sin probar contra OnlyFans. El CRM no lee hoy el cumpleaños del fan.

## Pendiente (sin probar contra OnlyFans)

- Transporte del masivo y del automático (cola de OnlyFans, envío por fan, bandeja prioritaria, etiquetas, desenvío).
- «Masivos de OF»: leer los masivos hechos en OnlyFans. El chip enseña el aviso y ninguna fila.
- Programador: un masivo «programado» no se lanza solo.
- Motor de automáticos.
- Vistos, compras e ingresos por masivo.


## Informe de masivos

Vive en **Informes → Masivos** (submenú izquierdo de Dashboard: Resumen, Creadoras, Chatters, Fans, Campañas, Masivos, Message dashboard). No usa ninguna columna derecha del dashboard.

Pestañas Prioritarios / Generales / Automáticos. Filtros: buscar, estado, remitente, creadora, precio, fechas, restablecer y exportar CSV. Tabla ordenable, paginada y con scroll horizontal. Fila desplegable: mensajes de la colección, estadísticas por mensaje, quién lo vio / quién compró y comparación con la media de esa creadora.

Vistos, comprados, ingresos, tasas y las listas de fans que vieron o compraron salen **«Sin datos»**: OnlyFans no los ata hoy a un masivo del CRM. Sin probar contra OnlyFans.

Desde Mensajes masivos, cada fila tiene **Ver informe** (`/#masivos:<id>`).

### Cancelar y duplicar

- **Cancelar** (borrador, programado, en curso o en pausa): pide confirmación, para la cola del CRM, pasa los pendientes a `omitido` con motivo «Cancelado» y guarda quién y cuándo. No toca las filas ya «enviado» y **no deshace** un mensaje que ya hubiera salido en OnlyFans.
- **Duplicar**: abre el editor con una copia en borrador («Copia de …»). No envía nada.

## Plan de la primera prueba real (cuenta de Jose)

Lo hace el Servidor con el dueño. Este repo no enciende las banderas ni envía nada.

1. El Servidor confirma en la base el id de la sesión de OnlyFans de Jose (`of_session_account.id`, un UUID). No es el `creator_id` del CRM (ese no es un UUID) ni el handle. No dar por bueno ningún id escrito en un documento.
2. En el servidor, solo para esa prueba: `FANLINK_ENABLE_SEND=true`, `FANLINK_ENABLE_MASS_SEND=true` (exactamente `true`), `FANLINK_MASS_TEST_ACCOUNTS=<ese id>` (una sola cuenta), `FANLINK_MASS_TEST_MAX_FANS=3` y `FANLINK_MASS_DRY_RUN=true` (vale cualquier valor que no sea exactamente `false`). Aplicar con `docker compose up -d --force-recreate app` (reiniciar el contenedor no vuelve a leer el `.env`).
3. En el CRM, la dueña o un admin, en una sola pestaña: masivo **general**, una lista de **1 a 3 fans**, **solo texto** y gratis (la primera prueba conviene así aunque ya no esté bloqueado lo demás), un mensaje (por ejemplo `Hola {name}, prueba Fanlink`). Guardar.
4. **Dry-run primero**: «Enviar ahora» → «Probar sin enviar». Debe decir a quién iría (1–3 nombres) y no cambiar nada. El Servidor ve la línea `[fanlink:masivo] … modo=prueba resultado=simulado`.
5. Si todo cuadra: `FANLINK_MASS_DRY_RUN=false` y `docker compose up -d --force-recreate app`. «Enviar ahora» → «Sí, enviar», **un clic**, una pestaña. El Servidor mira los logs (`[fanlink:masivo] … modo=real`).
6. Comprobar en OnlyFans el chat de esos fans: el texto con `{name}` resuelto y sin precio. En el CRM, «enviado» solo con HTTP 200 e id; «Por comprobar» si pudo salir; nunca un enviado inventado. Si algo se tuerce, **Cancelar**.
7. **Apagar al terminar**: `FANLINK_ENABLE_MASS_SEND=false`, vaciar `FANLINK_MASS_TEST_ACCOUNTS`, `FANLINK_MASS_DRY_RUN=true` y `docker compose up -d --force-recreate app`.
