# Funciones inteligentes

Todo sale de lo que el CRM ya lee de OnlyFans. Un dato que falta se muestra como «Sin datos»: no se inventa un cero.
`FANLINK_ENABLE_MASS_SEND` sigue en `false`: los masivos son borrador o programado y no se envía nada.

## Listas inteligentes (Funciones → Listas)

Migración `0076_listas_fans.sql` (`fan_list`, `fan_list_member`). Por creadora, nunca mezcladas. Un fan puede estar en varias listas.
Cada lista enseña su número de fans (y cuántos están «Sin datos»), «Ver fans» (con «Abrir chat») y «Usar en un masivo».
Se recalculan en cada corte (00:00, 08:00 y 16:00 Madrid, tras leer a la creadora), al pulsar «Actualizar», al editar una lista y al abrir la pantalla si lo calculado tiene más de 8 horas.

**Unidad del gasto:** la que enseña el CRM en la ficha del fan, es decir el bruto (el `totalSumm` neto de OnlyFans entre 0,8). Con esa misma unidad se calculan ahora los segmentos, la alerta de whale en línea y el PPV sugerido por segmento. Los importes de las listas van en dólares del bruto.

**Listas base** (se crean solas por creadora, no se borran; se editan las cifras y hay «Volver a valores por defecto»):

| Lista | Regla por defecto (editable) | Dato |
| --- | --- | --- |
| Whale | gasto de 201 $ o más | `of_fan_read.spent_cents` |
| Top spender / Spender / Low spender | 101–200 / 51–100 / 1–50 $ | ídem |
| Freeloader | más de 30 días suscrito y 0 $ | ídem y `subscribed_at` |
| Nuevos | suscrito en los últimos 30 días | `subscribed_at` |
| Inactivos | gastó antes y lleva más de 30 días sin comprar | última compra: movimientos (`of_transaction`), PPV pagados del chat y avisos de compra |
| A recuperar | gasto de más de 100 $ y 14 días o más sin escribir ni comprar | último mensaje del fan y última compra |
| Renovación en riesgo | activo con renovación desactivada o que caduca en 7 días | `renew_auto`, `expires_at` |
| Con renovación activa / Sin renovación activa | activo con la renovación automática activada / desactivada | `renew_auto` |
| Fans | todos con suscripción activa | `status` |
| Gastó en los últimos 7 días | pagó (compra, propina o suscripción) en 7 días | movimientos, chat y avisos |
| Compra PPV pero no da propinas | PPV comprado y 0 en propinas | desglose de OnlyFans por fan (`of_chat_thread.messages_cents` / `tips_cents`) |
| Caducados con gasto | suscripción caducada y gasto mayor que 0 | `status`, `spent_cents` |

**Lista propia («Crear lista»):** gasto total (mín. y máx.), antigüedad de la suscripción, días desde la última compra, estado (activa o caducada), renovación y «compra PPV pero no da propinas». Se guarda, se edita y se borra.

**Datos que faltan (siempre «Sin datos», nunca un cero inventado):**
- Fan sin gasto, sin fecha de suscripción o sin dato de renovación: no entra en las listas que lo usan y se cuenta aparte.
- «Inactivos» y «Gastó en 7 días»: si un fan gastó pero no hay fecha de compra, solo se decide si los movimientos sincronizados cubren esa ventana (se compara con el primer movimiento de la creadora).
- «Compra PPV pero no da propinas»: solo para fans con ficha leída (el desglose lo da OnlyFans por fan); el resto, «Sin datos».
- **«Seguidos» (Following) no se crea:** OnlyFans solo da los nombres de las listas del fan en las fichas ya leídas, y el nombre de la lista por defecto depende del idioma, sin verificarlo. Haría una lista incompleta que parecería completa.

**Permisos:** la dueña, o quien tenga asignada la creadora con permiso de mensajes o campañas, ve sus listas (nunca las de otra creadora). Crear, editar y borrar: dueña o permiso `campanas`.
**Masivos:** las listas son los grupos de fans del masivo (`list:<id>`); la audiencia se calcula con los criterios al momento. Siguen siendo borrador o programado.

## Apodo y {nombre}

Al sincronizar, el fan sin apodo (y que nadie ha editado) recibe su nombre de OnlyFans como apodo (`of_fan_profile.nickname`). Se edita en la ficha del fan.
El apodo es solo del CRM: no se escribe nunca en OnlyFans. `{nombre}` es la primera palabra del apodo (o del nombre si no hay apodo).
Si no hay ninguno, el texto conserva `{nombre}` y la vista previa dice «Sin datos».

## Masivos (Mensajes inteligentes → Mensajes masivos)

Una pantalla: creadora, modo (general u online), grupos de fans, copy por servicio, medio, PPV por segmento, vista previa y guardado.

- **Masivo general:** audiencia por grupos (suma sin repetir fans) o todos los fans. Se puede guardar o programar.
- **Masivo online:** solo los fans conectados ahora (la misma lectura «En línea» del chat). Solo borrador: los destinatarios se vuelven a leer al enviar.
- **PPV por segmento:** una fila por tramo de gasto con el sugerido (mediana, al dólar, entre 3 y 200 $, de los PPV que sus fans pagaron de verdad) y un precio editable. Sin compras: «Sin datos». Precio vacío: sin PPV.
- **Plantillas de copy** por servicio (Sexting, Videollamada, Personalizado, Bundles) en `mass_copy_template`. Las edita la dueña o quien tenga el permiso `estadisticas`.
- Los chatters ven y usan las listas y los precios sugeridos solo de las creadoras que tienen asignadas.

## PPV sugerido por fan (chat)

En la ficha del fan («PPV sugerido») y en el diálogo del precio del mensaje, con «Usar». Orden: compras del fan, si no las de su segmento de gasto y si no las de la creadora (se indica el origen). Sin ninguna compra: «Sin compras todavía».

## Avisos en la campana

Campana en la cabecera. Avisa de: fan escribe, compra, suscripción nueva y propina; cada tipo se activa o apaga, con sonido y notificación del navegador opcionales (preferencias en el navegador).

- Fuente: filas nuevas de `of_notification` (compra, suscripción, propina: se leen de OnlyFans cada 45 s) y `of_fan_message_event` (mensajes de fans: cada 15 s). No es instantáneo.
- La primera lectura al abrir la app es la línea base: no avisa de lo viejo. Se pregunta cada 20 s (60 s con la pestaña oculta).
- Cada persona recibe solo los avisos de sus creadoras y necesita el permiso `mensajes`.

### Whale en línea

Aviso «Whale en línea: Nombre ($X gastados)» cuando un fan con 201 $ o más aparece en la lista «En línea» de una creadora.

- Fuente: cada lectura buena de «En línea» (los cortes, el intervalo opcional `FANLINK_ONLINE_SNAPSHOT_MIN` entre cortes y el panel de fans en línea del chat). No se añade ninguna petición nueva a OnlyFans.
- Por defecto solo se lee en los cortes (00:00, 08:00 y 16:00) y cuando alguien abre «En línea»: el aviso llega con ese retraso. Para avisar más a menudo hay que poner `FANLINK_ONLINE_SNAPSHOT_MIN` (por ejemplo 10), que añade una lectura por cuenta cada ese número de minutos.
- Avisa si el fan no estaba en la lectura anterior y no se le avisó en las últimas 4 horas. La primera lectura de cada creadora es línea base y no avisa.
- El gasto es el que da la lectura «En línea»; si falta, el último guardado en la ficha. Sin gasto no se avisa.
- Tablas: `of_online_read`, `of_online_seen`, `of_whale_alert` (migración 0075). Cada persona recibe solo sus creadoras y necesita el permiso `mensajes`.

### {nombre} en guiones

Al elegir un guion en el chat (panel Guiones o `/palabra`) se rellenan `{nombre}`, `{nombrecompleto}` y `{usuario}` con los datos de ese fan. Si falta el dato, la etiqueta se queda en el texto y el chat avisa; no se puede enviar con una etiqueta sin rellenar.

### Notificaciones del sistema (service worker)

Con «Notificación del navegador» activada, los avisos salen por el service worker (`public/sw.js`): se ven aunque la pestaña esté en segundo plano y al pulsarlos se abre el chat. Hace falta tener la app abierta en algún navegador; no es un push con la app cerrada.

### Pendiente para avisos

- Push con la app cerrada (Web Push con claves VAPID y suscripciones guardadas en servidor).
- Canal WhatsApp o Telegram (el envío de WhatsApp ya existe en `server/of-sessions/notify`).
